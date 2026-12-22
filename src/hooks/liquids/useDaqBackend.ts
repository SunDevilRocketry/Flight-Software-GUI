"use client";

import { useEffect, useRef, useState } from "react";

import { Alert, AlertPriority, clearAlerts } from "@/utils/liquids/alert";
import { daqApi, describeDaqError, type DaqLoggerStatus, type DaqSequenceStatus, type DaqStatus } from "@/utils/liquids/daqApi";
import { parseDaqSequenceDefinition, type DaqSequenceDefinition } from "@/utils/liquids/sequence";
import { formatSignificantFigures } from "@/utils/units/significantFigures";

import { createInitialDaqState, subscribeToLiquidsSse, type DaqState, type DaqValveState } from "../SSE/sseLiquids";
import { ValveId } from "./useMockEngine";

const DEFAULT_DAQ_URL = "http://localhost:8000";
const STATUS_POLL_INTERVAL_MS = 1_000;

const actuatorNames: Record<ValveId, string> = {
  [ValveId.LoxPressurization]: "lox_press",
  [ValveId.TankVent]: "tank_depress",
  [ValveId.KerosenePressurization]: "fuel_press",
  [ValveId.KeroseneVent]: "fuel_vent",
  [ValveId.LoxPurge]: "lox_purge",
  [ValveId.KerosenePurge]: "fuel_purge",
  [ValveId.KeroseneMain]: "fuel_main",
  [ValveId.LoxMain]: "lox_main",
  [ValveId.IgnitionArm]: "ignition_arm",
  [ValveId.IgnitionFire]: "ignition_fire",
};

/** State and commands exposed by the DAQ backend connection hook. */
export interface UseDaqBackendResult {
  abort: () => Promise<void>;
  safe: () => Promise<void>;
  tare: () => Promise<void>;
  fire: () => Promise<{ ok: boolean; sequence: string }>;
  sequenceStart: (onMismatch?: "keep" | "converge") => Promise<DaqSequenceStatus>;
  sequenceStop: () => Promise<DaqSequenceStatus>;
  sequenceSeekTime: (seconds: number) => Promise<DaqSequenceStatus>;
  sequenceSeekStep: (name: string) => Promise<DaqSequenceStatus>;
  selectSequence: (filename: string) => Promise<void>;
  sequenceDefinition: DaqSequenceDefinition | null;
  activeSequenceFilename: string | null;
  actuateValve: (id: ValveId, open: boolean) => Promise<boolean>;
  isValveMoving: (id: ValveId) => boolean;
  isValveNormallyOpen: (id: ValveId) => boolean;
  valvePosition: (id: ValveId) => DaqValveState["position"];
  isValveUnwired: (id: ValveId) => boolean;
  logger: DaqLoggerStatus | null;
  nudgeMain: (name: string, direction: "open" | "close", steps: number) => Promise<void>;
  startRecording: () => Promise<void>;
  stopRecording: () => Promise<void>;
  baseUrl: string;
  connect: (baseUrl: string) => void;
  connectionFailed: boolean;
  disconnect: () => void;
  daqState: DaqState;
  daqStateReady: boolean;
  dataSourceVersion: number;
  isConnected: boolean;
  status: DaqStatus | null;
}

/** Manages DAQ connection state and periodic status polling. */
export function useDaqBackend(): UseDaqBackendResult {
  const [baseUrl, setBaseUrl] = useState(DEFAULT_DAQ_URL);
  const [isConnected, setIsConnected] = useState(false);
  const [connectionFailed, setConnectionFailed] = useState(false);
  const [status, setStatus] = useState<DaqStatus | null>(null);
  const [logger, setLogger] = useState<DaqLoggerStatus | null>(null);
  const [daqState, setDaqState] = useState(createInitialDaqState);
  const [daqStateReady, setDaqStateReady] = useState(false);
  const [sequenceDefinition, setSequenceDefinition] = useState<DaqSequenceDefinition | null>(null);
  const [activeSequenceFilename, setActiveSequenceFilename] = useState<string | null>(null);
  const [dataSourceVersion, setDataSourceVersion] = useState(0);
  const backendWarningRef = useRef<Alert | null>(null);
  const staleWarningRef = useRef<Alert | null>(null);
  const sequenceWarningRef = useRef<Alert | null>(null);
  const loxBoilingWarningRef = useRef<Alert | null>(null);
  const hasEstablishedConnectionRef = useRef(false);
  const isPollingRef = useRef(false);
  const sequenceDefinitionRequestIdRef = useRef(0);

  const actuateValve = async (id: ValveId, open: boolean): Promise<boolean> => {
    try {
      const response = await daqApi.postActuator(baseUrl, {
        name: actuatorNames[id],
        // Energise to open, except a normally-open valve, which energising closes.
        state: open !== (daqState.valves[actuatorNames[id]]?.normallyOpen ?? false) ? 1 : 0,
      });

      if (response.status !== 200) {
        new Alert(
          "Actuator command rejected",
          `${actuatorNames[id]} returned HTTP ${response.status}.`,
          AlertPriority.WARNING,
        );
        return false;
      }

      return true;
    } catch (error: unknown) {
      const { message, priority } = describeDaqError(error);
      new Alert("Actuator command failed", message, priority);
      return false;
    }
  };

  const isValveMoving = (id: ValveId): boolean => daqState.valves[actuatorNames[id]]?.moving ?? false;
  const isValveNormallyOpen = (id: ValveId): boolean => daqState.valves[actuatorNames[id]]?.normallyOpen ?? false;
  const valvePosition = (id: ValveId) => daqState.valves[actuatorNames[id]]?.position ?? null;
  const isValveUnwired = (id: ValveId) => status?.unwired_actuators?.includes(actuatorNames[id]) ?? false;

  useEffect(() => {
    if (!isConnected) {
      return;
    }

    let isCurrent = true;
    hasEstablishedConnectionRef.current = false;
    const loadSequenceDefinition = () => {
      const requestId = ++sequenceDefinitionRequestIdRef.current;
      void daqApi.getSequence(baseUrl)
        .then((response) => {
          if (!isCurrent || requestId !== sequenceDefinitionRequestIdRef.current) {
            return;
          }

          setSequenceDefinition(parseDaqSequenceDefinition(response.data));
          sequenceWarningRef.current?.stop();
          sequenceWarningRef.current = null;
        })
        .catch((error: unknown) => {
          if (!isCurrent || requestId !== sequenceDefinitionRequestIdRef.current) {
            return;
          }

          setSequenceDefinition(null);
          const detail = error instanceof Error ? error.message : "Unable to retrieve the DAQ sequence.";
          sequenceWarningRef.current?.stop();
          sequenceWarningRef.current = new Alert(
            "DAQ sequence unavailable",
            detail,
            AlertPriority.CAUTION,
          );
        });
    };
    const unsubscribe = subscribeToLiquidsSse(baseUrl, {
      onSystemState: (nextState) => {
        if (isCurrent) {
          setDaqState(nextState);
          setDaqStateReady(true);
          if (nextState.derived.lox_boiling_advisory === true) {
            if (!loxBoilingWarningRef.current) {
              loxBoilingWarningRef.current = new Alert(
                "LOX boiling advisory",
                "LOX is boiling.",
                AlertPriority.CAUTION,
              );
            }
          } else {
            loxBoilingWarningRef.current?.stop();
            loxBoilingWarningRef.current = null;
          }
        }
      },
      onSequenceChanged: (filename) => {
        if (isCurrent) {
          setActiveSequenceFilename(filename);
          setSequenceDefinition(null);
          loadSequenceDefinition();
        }
      },
    });

    const resolveWarning = (warningRef: React.MutableRefObject<Alert | null>) => {
      warningRef.current?.stop();
      warningRef.current = null;
    };

    const pollStatus = async () => {
      if (isPollingRef.current) {
        return;
      }

      isPollingRef.current = true;

      try {
        const response = await daqApi.getStatus(baseUrl);

        if (!isCurrent) {
          return;
        }

        const nextStatus = response.data;
        setStatus(nextStatus);
        // Recording state is display only, so a failed read just blanks it.
        void daqApi.getLogger(baseUrl)
          .then((loggerResponse) => isCurrent && setLogger(loggerResponse.data))
          .catch(() => isCurrent && setLogger(null));
        setConnectionFailed(!nextStatus.ok);

        if (nextStatus.ok) {
          hasEstablishedConnectionRef.current = true;
          resolveWarning(backendWarningRef);
        } else if (!backendWarningRef.current) {
          const priority = hasEstablishedConnectionRef.current
            ? AlertPriority.WARNING
            : AlertPriority.CAUTION;
          backendWarningRef.current = new Alert(
            "DAQ backend unavailable",
            "The DAQ server reports that streaming is unavailable.",
            priority,
          );
        }

        if (nextStatus.stale) {
          const age = `${formatSignificantFigures(nextStatus.data_age_s)} s`;
          if (staleWarningRef.current) {
            staleWarningRef.current.bottomLine = `Latest telemetry is ${age} old.`;
          } else {
            staleWarningRef.current = new Alert(
              "DAQ telemetry stale",
              `Latest telemetry is ${age} old.`,
              AlertPriority.WARNING,
            );
          }
        } else {
          resolveWarning(staleWarningRef);
        }
      } catch (error: unknown) {
        if (!isCurrent) {
          return;
        }

        const responseStatus = error && typeof error === "object" && "response" in error
          ? (error.response as { status?: number } | undefined)
          : undefined;
        setStatus(null);
        setConnectionFailed(true);
        if (!backendWarningRef.current) {
          const priority = hasEstablishedConnectionRef.current
            ? AlertPriority.WARNING
            : AlertPriority.CAUTION;
          const failureRecommendation = responseStatus?.status === 500
            ? "ABORT the system via hardware failsafe if control cannot be reestablished."
            : "";
          backendWarningRef.current = new Alert(
            "DAQ backend unavailable",
            `Unable to reach the DAQ status endpoint.${failureRecommendation}`,
            priority,
          );
        }
        resolveWarning(staleWarningRef);
      } finally {
        isPollingRef.current = false;
      }
    };

    void pollStatus();
    const interval = window.setInterval(() => void pollStatus(), STATUS_POLL_INTERVAL_MS);

    return () => {
      isCurrent = false;
      unsubscribe();
      window.clearInterval(interval);
      resolveWarning(backendWarningRef);
      resolveWarning(staleWarningRef);
      sequenceWarningRef.current?.stop();
      sequenceWarningRef.current = null;
      loxBoilingWarningRef.current?.stop();
      loxBoilingWarningRef.current = null;
    };
  }, [baseUrl, isConnected]);

  return {
    abort: () => daqApi.abort(baseUrl).then(() => undefined),
    safe: () => daqApi.safe(baseUrl).then(() => undefined),
    tare: () => daqApi.tare(baseUrl).then(() => undefined),
    fire: () => daqApi.fire(baseUrl).then((response) => response.data),
    sequenceStart: (onMismatch) => daqApi.sequenceStart(baseUrl, onMismatch).then((response) => response.data),
    sequenceStop: () => daqApi.sequenceStop(baseUrl).then((response) => response.data),
    sequenceSeekTime: (seconds) => daqApi.sequenceTime(baseUrl, seconds).then((response) => response.data),
    sequenceSeekStep: (name) => daqApi.sequenceStep(baseUrl, name).then((response) => response.data),
    selectSequence: async (filename) => {
      const previousSequence = sequenceDefinition;
      const previousFilename = activeSequenceFilename;
      const requestId = ++sequenceDefinitionRequestIdRef.current;
      setSequenceDefinition(null);
      try {
        await daqApi.selectSequence(baseUrl, filename);
      } catch (error: unknown) {
        if (requestId === sequenceDefinitionRequestIdRef.current) {
          setSequenceDefinition(previousSequence);
          setActiveSequenceFilename(previousFilename);
        }
        throw error;
      }
    },
    sequenceDefinition,
    activeSequenceFilename,
    actuateValve,
    isValveMoving,
    isValveNormallyOpen,
    valvePosition,
    isValveUnwired,
    logger,
    nudgeMain: (name, direction, steps) => daqApi.nudge(baseUrl, name, direction, steps).then(() => undefined),
    // Refresh the logger right away so the button doesn't wait for the next status poll.
    startRecording: () => daqApi.logStart(baseUrl, "manual").then(() => daqApi.getLogger(baseUrl)).then((response) => setLogger(response.data)),
    stopRecording: () => daqApi.logStop(baseUrl).then(() => daqApi.getLogger(baseUrl)).then((response) => setLogger(response.data)),
    baseUrl,
    connect: (nextBaseUrl) => {
      clearAlerts();
      setDataSourceVersion((version) => version + 1);
      setBaseUrl(nextBaseUrl.replace(/\/$/, ""));
      setConnectionFailed(false);
      setStatus(null);
      setSequenceDefinition(null);
      setActiveSequenceFilename(null);
      setConnectionFailed(false);
      setDaqState(createInitialDaqState());
      setDaqStateReady(false);
      setIsConnected(true);
    },
    disconnect: () => {
      clearAlerts();
      setDataSourceVersion((version) => version + 1);
      setStatus(null);
      setSequenceDefinition(null);
      setActiveSequenceFilename(null);
      setDaqState(createInitialDaqState());
      setDaqStateReady(false);
      setIsConnected(false);
    },
    isConnected,
    connectionFailed,
    status,
    daqState,
    daqStateReady,
    dataSourceVersion,
  };
}