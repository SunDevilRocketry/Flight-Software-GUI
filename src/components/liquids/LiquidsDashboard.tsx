"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { CasPane } from "@/components/liquids/CasPane";
import { DaqBackendStatus } from "@/components/liquids/DaqBackendStatus";
import { Readings } from "@/components/liquids/Readings";
import { Sequence } from "@/components/liquids/sequence/Sequence";
import { ReadingStatus, readingStatusTextClasses } from "@/components/liquids/pid/readingStatus";
import { SensorReadout } from "@/components/liquids/pid/grid-items/SensorReadout";
import { ValveControl } from "@/components/liquids/pid/grid-items/ValveControl";
import { RollingChart } from "@/components/widgets/RollingChart";
import { Alert, AlertPriority, alertState, clearAlerts, silenceAlertAurals } from "@/utils/liquids/alert";
import { forceHandler, pressureHandler, temperatureHandler } from "@/utils/units/units";
import { useDaqBackend } from "@/hooks/liquids/useDaqBackend";
import { daqApi, daqErrorResponse, describeDaqError, type DaqResumeDifference } from "@/utils/liquids/daqApi";
import { useEngineState } from "@/hooks/liquids/useEngineState";
import { mockEngineState, mockSequenceInitialTimeCentiseconds, noDataSourceEngineState, setMockSensorStatus as applyMockSensorStatus, type EngineState, ValveId } from "@/hooks/liquids/useMockEngine";

const Pipe = ({ active, className = "" }: { active: boolean; className?: string }) => (
  <div
    className={`absolute bg-base-400 transition-colors duration-100 ${
      active ? "bg-slate-500 shadow-[0_0_10px_rgba(100,116,139,0.7)]" : ""
    } ${className}`}
    aria-hidden="true"
  />
);

const PressureGauge = ({
  label,
  value,
  status,
}: {
  label: string;
  value: string;
  status: ReadingStatus;
}) => (
  <div className="flex size-16 items-center justify-center rounded-full border-2 border-base-400 bg-base-100 text-center text-xs font-semibold text-base-700 dark:text-highlight">
    <span>
      <span className={readingStatusTextClasses[status]}>{value}</span>
      <br />
      <span className="text-[10px] text-base-500">{label}</span>
    </span>
  </div>
);

const formatPressureReading = (value: number) => Number.isFinite(value)
  ? pressureHandler.getDisplayString(value)
  : "--";

/** Renders the liquid-engine P&ID, telemetry, sequence, and alert surfaces.
 * @returns The rendered liquid-engine dashboard.
 */
export function LiquidsDashboard() {
  const sequenceStateRef = useRef({
    isRunning: false,
    timeCentiseconds: mockSequenceInitialTimeCentiseconds,
  });
  const [manualValveActuationVersion, setManualValveActuationVersion] = useState(0);
  const [mainValveMovementDirections, setMainValveMovementDirections] = useState<Partial<Record<ValveId, "opening" | "closing">>>({});
  const [mainValveTargetStates, setMainValveTargetStates] = useState<Partial<Record<ValveId, boolean>>>({});
  const [abortIssued, setAbortIssued] = useState(false);
  const [daqUrl, setDaqUrl] = useState("http://localhost:8000");
  const [resumeDifferences, setResumeDifferences] = useState<DaqResumeDifference[] | null>(null);
  const [mockDataEnabled, setMockDataEnabled] = useState(false);
  const mockSensorStatusRef = useRef(ReadingStatus.NOMINAL);
  const mockStateAtDaqConnectRef = useRef<EngineState | null>(null);
  const mainValveAnimationTimersRef = useRef<Partial<Record<ValveId, number>>>({});
  const { abort: abortDaq, actuateValve, activeSequenceFilename, baseUrl, connect, connectionFailed, dataSourceVersion, daqState, daqStateReady, disconnect, fire, isConnected: isDaqConnected, isValveMoving, isValveUnwired, logger, nudgeMain, selectSequence, tare, valvePosition, sequenceDefinition, sequenceSeekStep, sequenceSeekTime, sequenceStart, sequenceStop, status: daqStatus } = useDaqBackend();
  const handleDaqUrlChange = (nextUrl: string) => {
    setDaqUrl(nextUrl);
    const savedSettings = JSON.parse(window.localStorage.getItem("sdr-dashboard-settings-v1") ?? "{}");
    window.localStorage.setItem("sdr-dashboard-settings-v1", JSON.stringify({ ...savedSettings, daqUrl: nextUrl }));
  };
  const liveSourceReady = isDaqConnected && daqStateReady;
  // Don't send valve commands while the displayed state is old.
  const valveControlsBlocked = liveSourceReady && (!daqState.streaming || daqState.isStale || !daqStatus?.ok || daqStatus.stale);
  const valveDisabled = (id: ValveId) => valveControlsBlocked || (liveSourceReady && isValveUnwired(id));
  const dataSourceReady = liveSourceReady || mockDataEnabled;
  const preserveEngineState = dataSourceVersion > 0 && !isDaqConnected && !mockDataEnabled;
  const { state: engineState, setState: setEngineState, toggleValve, reset: resetEngineState } = useEngineState(
    noDataSourceEngineState(),
    isDaqConnected && daqStateReady ? daqState : null,
    dataSourceReady,
    preserveEngineState,
  );
  const { sensors, actuators } = engineState;
  const { derived } = engineState;
  const valveState = actuators.valves;
  const hasWarning = useSyncExternalStore(
    alertState.subscribe,
    alertState.hasWarning,
    () => false,
  );
  const getMainValvePresentation = (id: ValveId) => {
    if (liveSourceReady) {
      const position = valvePosition(id);
      const moving = isValveMoving(id);
      const commandedOpen = valveState[id];
      return {
        open: position ? position === "open" : commandedOpen,
        // Commanded closed and settled, but the photogate is clear: it has lost its zero.
        offFlag: !commandedOpen && !moving && position === "open",
        moving,
        movementDirection: position === "opening" || position === "closing"
          ? position
          : position === null && moving ? (commandedOpen ? "opening" as const : "closing" as const) : undefined,
        showStateWhileMoving: true,
      };
    }

    const targetOpen = mainValveTargetStates[id];
    const moving = isValveMoving(id);
    const movementDirection = mainValveMovementDirections[id];

    return {
      open: targetOpen ?? valveState[id],
      moving: moving || movementDirection !== undefined,
      movementDirection,
      showStateWhileMoving: true,
    };
  };
  const loxMainPresentation = getMainValvePresentation(ValveId.LoxMain);
  const keroseneMainPresentation = getMainValvePresentation(ValveId.KeroseneMain);
  const loxMainOffFlag = Boolean(loxMainPresentation.offFlag);
  const fuelMainOffFlag = Boolean(keroseneMainPresentation.offFlag);
  const offFlagAlertsRef = useRef<Partial<Record<"LOx Main" | "Fuel Main", Alert>>>({});
  const offFlagAlertTimersRef = useRef<Partial<Record<"LOx Main" | "Fuel Main", number>>>({});

  useEffect(() => {
    const update = (label: "LOx Main" | "Fuel Main", offFlag: boolean) => {
      const current = offFlagAlertsRef.current[label];
      const pendingTimer = offFlagAlertTimersRef.current[label];
      if (offFlag && !current) {
        if (pendingTimer === undefined) {
          offFlagAlertTimersRef.current[label] = window.setTimeout(() => {
            delete offFlagAlertTimersRef.current[label];
            offFlagAlertsRef.current[label] = new Alert(
              `${label} off its photogate`,
              "Commanded closed but the photogate reads clear. Trim it closed in Main valve trim.",
              AlertPriority.WARNING,
            );
          }, 400);
        }
      } else if (!offFlag && current) {
        current.stop();
        delete offFlagAlertsRef.current[label];
      }
      if (!offFlag && pendingTimer !== undefined) {
        window.clearTimeout(pendingTimer);
        delete offFlagAlertTimersRef.current[label];
      }
    };
    update("LOx Main", loxMainOffFlag);
    update("Fuel Main", fuelMainOffFlag);
  }, [loxMainOffFlag, fuelMainOffFlag]);

  useEffect(() => () => {
    Object.values(mainValveAnimationTimersRef.current).forEach((timer) => {
      if (timer !== undefined) {
        window.clearTimeout(timer);
      }
    });
    Object.values(offFlagAlertTimersRef.current).forEach((timer) => {
      if (timer !== undefined) {
        window.clearTimeout(timer);
      }
    });
  }, []);

  useEffect(() => {
    if (!mockDataEnabled || isDaqConnected) {
      return;
    }

    const interval = window.setInterval(() => {
      setEngineState((current) => {
        const mockState = mockEngineState(
          mockSensorStatusRef.current,
          sequenceStateRef.current.isRunning
            ? sequenceStateRef.current.timeCentiseconds
            : undefined,
          current.actuators,
        );

        return {
          ...mockState,
        };
      });
    }, 50);

    return () => window.clearInterval(interval);
  }, [daqStateReady, isDaqConnected, mockDataEnabled, setEngineState]);

  const handleSequenceStateChange = useCallback((timeCentiseconds: number, isRunning: boolean) => {
    sequenceStateRef.current = { timeCentiseconds, isRunning };
  }, []);

  const handleSequenceJump = useCallback((timeCentiseconds: number) => {
    sequenceStateRef.current = { timeCentiseconds, isRunning: false };
    setEngineState((current) => mockEngineState(
      mockSensorStatusRef.current,
      timeCentiseconds,
      current.actuators,
    ));
  }, [setEngineState]);

  const clearAllMainValveAnimations = useCallback(() => {
    Object.values(mainValveAnimationTimersRef.current).forEach((timer) => {
      if (timer !== undefined) {
        window.clearTimeout(timer);
      }
    });
    mainValveAnimationTimersRef.current = {};
    setMainValveMovementDirections({});
    setMainValveTargetStates({});
  }, []);

  const startMainValveAnimation = useCallback((
    id: ValveId,
    direction: "opening" | "closing",
    targetOpen: boolean,
    onComplete?: () => void,
  ) => {
    const existingTimer = mainValveAnimationTimersRef.current[id];
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
    }
    setMainValveMovementDirections((current) => ({ ...current, [id]: direction }));
    setMainValveTargetStates((current) => ({ ...current, [id]: targetOpen }));
    mainValveAnimationTimersRef.current[id] = window.setTimeout(() => {
      delete mainValveAnimationTimersRef.current[id];
      onComplete?.();
      setMainValveMovementDirections((current) => ({ ...current, [id]: undefined }));
      setMainValveTargetStates((current) => ({ ...current, [id]: undefined }));
    }, 1_500);
  }, []);

  const handleManualValveToggle = useCallback((id: ValveId) => {
    if (valveControlsBlocked || (liveSourceReady && isValveUnwired(id))) {
      return;
    }
    setManualValveActuationVersion((current) => current + 1);
    const nextOpen = !valveState[id];

    if (!liveSourceReady) {
      if (id === ValveId.LoxMain || id === ValveId.KeroseneMain) {
        startMainValveAnimation(id, nextOpen ? "opening" : "closing", nextOpen, () => toggleValve(id));
      } else {
        toggleValve(id);
      }
      return;
    }

    // Mains show the backend's moving/position.
    void actuateValve(id, nextOpen).then((accepted) => {
      if (!accepted || id === ValveId.LoxMain || id === ValveId.KeroseneMain) {
        return;
      }

      setEngineState((current) => ({
        ...current,
        actuators: {
          ...current.actuators,
          valves: { ...current.actuators.valves, [id]: nextOpen },
        },
      }));
    });
  }, [actuateValve, isValveUnwired, liveSourceReady, setEngineState, startMainValveAnimation, toggleValve, valveControlsBlocked, valveState]);

  const abort = () => {
    clearAllMainValveAnimations();
    // Stops the mock countdown (prevent reapply valve states).
    setManualValveActuationVersion((current) => current + 1);
    if (abortIssued) {
      setAbortIssued(false);
      clearAlerts();
      return;
    }

    resetEngineState();
    setAbortIssued(true);
    silenceAlertAurals();
    // Mock-only mode has no DAQ; otherwise try even if the GUI lost its connection.
    if (isDaqConnected || !mockDataEnabled) {
      void abortDaq().catch(() => {
        new Alert("Abort command failed", `No LQD-DAQ reachable at ${baseUrl}.`, AlertPriority.WARNING);
      });
    }
    new Alert("Abort command sent", "The system is returning to its predetermined safe state. Ensure readings have stabilized before declaring the system safe.", AlertPriority.CAUTION);
  };

  const alertSequenceFailure = (title: string, error: unknown) => {
    const { message, priority } = describeDaqError(error);
    new Alert(title, message, priority);
  };

  const resumeFire = async (onMismatch?: "keep" | "converge") => {
    setResumeDifferences(null);
    try {
      await sequenceStart(onMismatch);
    } catch (error: unknown) {
      const { status, differences } = daqErrorResponse(error);
      if (status === 409 && differences?.length) {
        setResumeDifferences(differences);
        return;
      }
      alertSequenceFailure("Resume failed", error);
    }
  };

  // Writes the paused fire's valve states and stays paused; igniter lines stay off until resume.
  const restoreSequenceState = async (differences: DaqResumeDifference[]) => {
    const igniterRows = differences.filter(({ actuator }) => actuator.startsWith("ignition_"));
    if (igniterRows.length === differences.length) {
      await resumeFire("converge");
      return;
    }
    try {
      for (const { actuator, expected } of differences) {
        if (!actuator.startsWith("ignition_")) {
          await daqApi.postActuator(baseUrl, { name: actuator, state: expected ? 1 : 0 });
        }
      }
      setResumeDifferences(igniterRows.length ? igniterRows : null);
    } catch (error: unknown) {
      alertSequenceFailure("Restore failed", error);
    }
  };

  const handleDaqSequenceToggle = async () => {
    if (!liveSourceReady || !daqStatus?.ok) {
      return;
    }

    if (daqState.sequence.state !== "running") {
      await resumeFire();
      return;
    }

    try {
      const pausedAt = (await sequenceStop()).sequence_time_ms / 1000;
      const igniterActions = sequenceDefinition?.steps.flatMap((step) => step.actions).filter(([, id]) => id.startsWith("ignition_")) ?? [];
      const igniterOn = Math.min(...igniterActions.filter(([, , state]) => state === 1).map(([time]) => time));
      const igniterOff = Math.max(...igniterActions.filter(([, , state]) => state === 0).map(([time]) => time));
      if (pausedAt >= igniterOn && pausedAt < igniterOff) {
        new Alert("Paused during ignition", "ABORT, then start a new FIRE. Resuming re-energises or skips the igniter.", AlertPriority.WARNING);
      }
    } catch (error: unknown) {
      alertSequenceFailure("Pause failed", error);
    }
  };

  const handleDaqSequenceStop = async () => {
    if (!liveSourceReady || !daqStatus?.ok) {
      return;
    }

    try {
      await sequenceStop();
    } catch (error: unknown) {
      alertSequenceFailure("Stop failed", error);
    }
  };

  const handleDaqFire = async () => {
    if (!liveSourceReady) {
      return;
    }

    setResumeDifferences(null);
    try {
      await fire();
    } catch (error: unknown) {
      alertSequenceFailure("Fire refused", error);
    }
  };

  const handleDaqTare = async () => {
    try {
      await tare();
    } catch (error: unknown) {
      alertSequenceFailure("Tare refused", error);
    }
  };

  const handleDaqSequenceSeekTime = async (seconds: number) => {
    if (!liveSourceReady) {
      return;
    }

    try {
      await sequenceSeekTime(seconds);
    } catch (error: unknown) {
      alertSequenceFailure("Sequence time change failed", error);
    }
  };

  const handleDaqSequenceSeekStep = async (name: string) => {
    if (!liveSourceReady) {
      return;
    }

    try {
      await sequenceSeekStep(name);
    } catch (error: unknown) {
      alertSequenceFailure(`Jump to "${name}" failed`, error);
    }
  };

  const gn2SupplyFlow = true;
  const loxPressurizationFlow = gn2SupplyFlow && valveState[ValveId.LoxPressurization];
  const kerosenePressurizationFlow = gn2SupplyFlow && valveState[ValveId.KerosenePressurization];
  const loxMainFlow = loxPressurizationFlow && valveState[ValveId.LoxMain];
  const fuelMainFlow = kerosenePressurizationFlow && valveState[ValveId.KeroseneMain];
  const loxPurgeFlow = gn2SupplyFlow && valveState[ValveId.LoxPurge];
  const fuelPurgeFlow = gn2SupplyFlow && valveState[ValveId.KerosenePurge];
  const chamberManifoldFlow =
    loxMainFlow || fuelMainFlow || loxPurgeFlow || fuelPurgeFlow;
  const engineFlow = valveState[ValveId.LoxMain] && valveState[ValveId.KeroseneMain];
  const chamberPressurePa = sensors.chamberPressurePa.value;
  const thrustNewtons = sensors.thrustNewtons.value;
  const handleMockSensorStatusChange = useCallback((status: ReadingStatus) => {
    mockSensorStatusRef.current = status;
    setEngineState((current) => applyMockSensorStatus(current, status));
  }, [setEngineState]);
  const isSystemSafe = Object.entries(valveState).every(([id, open]) => (
    open === (
      Number(id) === ValveId.TankVent
      || Number(id) === ValveId.KeroseneVent
      || Number(id) === ValveId.LoxPurge
      || Number(id) === ValveId.KerosenePurge
    )
  ));
  const abortClassName = abortIssued
    ? "border-emerald-700 bg-emerald-600 text-white hover:bg-emerald-700"
    : hasWarning
    ? "border-orange-600 bg-orange-500 text-white hover:bg-orange-600"
    : isSystemSafe
      ? "border-base-400 bg-base-200 text-base-600 hover:bg-base-300"
      : "border-yellow-500 bg-yellow-400 text-yellow-950 hover:bg-yellow-500";

  return (
    <main className="h-screen overflow-hidden bg-base text-base-700 transition-colors duration-300 dark:text-highlight">
      <div className="grid h-full min-w-[1720px] grid-cols-[minmax(430px,0.75fr)_minmax(860px,1180px)_minmax(430px,0.75fr)] grid-rows-[minmax(0,770px)_minmax(0,1fr)]">
        <section
          className="relative col-start-2 h-[770px] border border-base-300 bg-base-100 shadow-2xl"
          aria-label="Liquid engine propellant process and instrumentation diagram"
        >
          {!dataSourceReady && (
            <div className="absolute inset-0 z-30 flex items-center justify-center bg-base/75 p-6">
              <div className="border-2 border-orange-500 bg-base-100 px-8 py-6 text-center text-xl font-black text-orange-700 shadow-xl dark:text-orange-300">
                No data source connected
              </div>
            </div>
          )}
          {/* GN2 supply manifold */}
          <Pipe active={gn2SupplyFlow} className="left-1/2 top-20 h-[534px] w-3 -translate-x-1/2" />
          <Pipe active={gn2SupplyFlow} className="left-[14%] right-[14%] top-32 h-3" />

          {/* LOx process branch */}
          <Pipe active={loxPressurizationFlow} className="left-[12.5%] top-40 h-[164px] w-3" />
          <Pipe active={loxPressurizationFlow} className="left-[12.5%] top-[53%] h-[6%] w-3" />
          <Pipe active={loxPressurizationFlow} className="left-[12.5%] top-[69%] h-[14.5%] w-3" />
          <Pipe active={loxPressurizationFlow} className="left-[3%] top-[75%] h-3 w-[9.5%]" />
          <Pipe active={loxPressurizationFlow} className="left-[1.5%] top-[37%] h-3 w-[11%]" />
          <Pipe active={chamberManifoldFlow} className="bottom-[102px] left-[12.5%] h-[26px] w-3" />
          <Pipe active={chamberManifoldFlow} className="bottom-[102px] left-[39%] h-[26px] w-3" />

          {/* Kerosene process branch */}
          <Pipe active={kerosenePressurizationFlow} className="right-[12.5%] top-40 h-[164px] w-3" />
          <Pipe active={kerosenePressurizationFlow} className="right-[12.5%] top-[53%] h-[10%] w-3" />
          <Pipe active={kerosenePressurizationFlow} className="right-[12.5%] top-[73%] h-[10.5%] w-3" />
          <Pipe active={kerosenePressurizationFlow} className="right-[3%] top-[58%] h-3 w-[9.5%]" />
          <Pipe active={kerosenePressurizationFlow} className="left-[79%] top-[37%] h-3 right-[3%]" />
          <Pipe active={chamberManifoldFlow} className="bottom-[102px] right-[12.5%] h-[26px] w-3" />
          <Pipe active={chamberManifoldFlow} className="bottom-[102px] right-[39%] h-[26px] w-3" />

          {/* The GN2 center line supplies valves 5 and 6 only. */}
          <Pipe active={gn2SupplyFlow} className="bottom-[144px] left-[39%] right-[39%] h-3" />

          {/* All four lower valves collect independently into the chamber manifold. */}
          <Pipe
            active={chamberManifoldFlow}
            className="bottom-24 left-[12.5%] right-[12.5%] h-3"
          />
          <Pipe active={chamberManifoldFlow} className="bottom-[89px] left-1/2 h-[7px] w-3 -translate-x-1/2" />

          <div
            className="absolute bottom-[108px] left-[calc(24%+1.65rem)] h-3 w-1 bg-base-400"
            aria-hidden="true"
          />
          <div className="absolute bottom-[118px] left-[23.7%]">
            <PressureGauge
              label="LOx T"
              value={temperatureHandler.getDisplayString(sensors.inletTemperatureC.value)}
              status={sensors.inletTemperatureC.status}
            />
          </div>

          <div className="absolute left-1/2 top-4 -translate-x-1/2">
            <SensorReadout
              label="GN2"
              muted
              readings={[
                { label: "P", value: "--", status: sensors.gn2PressurePa.status },
                { label: "T", value: "--", status: sensors.gn2TemperatureC.status },
              ]}
            />
          </div>

          <div className="absolute left-[11%] top-28">
            <ValveControl disabled={valveDisabled(ValveId.LoxPressurization)} label="LOx Press" moving={isValveMoving(ValveId.LoxPressurization)} open={valveState[ValveId.LoxPressurization]} onToggle={() => handleManualValveToggle(ValveId.LoxPressurization)} />
          </div>
          <div className="absolute right-[11%] top-28">
            <ValveControl disabled={valveDisabled(ValveId.KerosenePressurization)} label="Fuel Press" moving={isValveMoving(ValveId.KerosenePressurization)} open={valveState[ValveId.KerosenePressurization]} onToggle={() => handleManualValveToggle(ValveId.KerosenePressurization)} />
          </div>

          <div className="absolute left-[2%] top-48 flex items-center gap-3">
            <div className="translate-x-4">
              <PressureGauge label="LOx P" value={pressureHandler.getDisplayString(sensors.loxTankPressurePa.value)} status={sensors.loxTankPressurePa.status} />
            </div>
            <div className={`h-3 w-14 ${loxPressurizationFlow ? "bg-slate-500 shadow-[0_0_10px_rgba(100,116,139,0.7)]" : "bg-base-400"}`} />
          </div>
          <div className="absolute right-[2%] top-48 flex flex-row-reverse items-center gap-3">
            <div className="-translate-x-5">
              <PressureGauge label="Fuel P" value={pressureHandler.getDisplayString(sensors.keroseneTankPressurePa.value)} status={sensors.keroseneTankPressurePa.status} />
            </div>
            <div className={`h-3 w-14 ${kerosenePressurizationFlow ? "bg-slate-500 shadow-[0_0_10px_rgba(100,116,139,0.7)]" : "bg-base-400"}`} />
          </div>

          <div className="absolute left-[1.5%] top-[35%]">
            <ValveControl disabled={valveDisabled(ValveId.TankVent)} label="Tank Vent" moving={isValveMoving(ValveId.TankVent)} open={valveState[ValveId.TankVent]} onToggle={() => handleManualValveToggle(ValveId.TankVent)} />
          </div>
          <div className="absolute right-[17%] top-[35%]">
            <ValveControl disabled={valveDisabled(ValveId.KeroseneVent)} label="Fuel Vent" moving={isValveMoving(ValveId.KeroseneVent)} open={valveState[ValveId.KeroseneVent]} onToggle={() => handleManualValveToggle(ValveId.KeroseneVent)} />
          </div>
          <p className="absolute right-[1%] top-[calc(35%-2px)] z-10 bg-base px-1 text-xs font-semibold">Fuel Fill</p>

          <div className="absolute left-[9%] top-[40%] translate-y-2">
            <SensorReadout
              label="LOx"
              readings={[
                { label: "P", value: pressureHandler.getDisplayString(sensors.loxTankPressurePa.value), status: sensors.loxTankPressurePa.status },
                { label: "Level", value: "--", status: sensors.loxTankLevel.status },
                { label: "T", value: "--", status: sensors.loxTankTemperatureC.status },
              ]}
            />
          </div>
          <div className="absolute right-[9%] top-[40%] translate-y-4">
            <SensorReadout
              label="Fuel"
              readings={[
                { label: "P", value: pressureHandler.getDisplayString(sensors.keroseneTankPressurePa.value), status: sensors.keroseneTankPressurePa.status },
                { label: "Level", value: "--", status: sensors.keroseneTankLevel.status },
                { label: "T", value: "--", status: sensors.keroseneTankTemperatureC.status },
              ]}
            />
          </div>

          <div className="absolute left-[9.5%] top-[59%]">
            <SensorReadout
              label={"LOx\nOrifice"}
              compact
              readings={[
                { label: "", value: formatPressureReading(sensors.loxOrificeDifferentialPressurePa.value), status: sensors.loxOrificeDifferentialPressurePa.status },
              ]}
            />
          </div>
          <p className="absolute left-[1%] top-[72%] z-10 bg-base px-1 text-xs font-semibold">LOx Fill / Drain</p>
          <div className="absolute right-[9.7%] top-[63%]">
            <SensorReadout
              label={"Fuel\nOrifice"}
              compact
              readings={[
                { label: "", value: formatPressureReading(sensors.keroseneOrificeDifferentialPressurePa.value), status: sensors.keroseneOrificeDifferentialPressurePa.status },
              ]}
            />
          </div>
          <p className="absolute right-[1%] top-[54%] z-10 bg-base px-1 text-xs font-semibold">Fuel Drain</p>

          <div className="absolute bottom-30 left-[10.9%]">
            <ValveControl disabled={valveDisabled(ValveId.LoxMain)} label="LOx Main" {...loxMainPresentation} onToggle={() => handleManualValveToggle(ValveId.LoxMain)} />
          </div>
          <div className="absolute bottom-32 left-[37.5%]">
            <ValveControl disabled={valveDisabled(ValveId.LoxPurge)} label="LOx Purge" moving={isValveMoving(ValveId.LoxPurge)} open={valveState[ValveId.LoxPurge]} onToggle={() => handleManualValveToggle(ValveId.LoxPurge)} />
          </div>
          <div className="absolute bottom-32 right-[37.5%]">
            <ValveControl disabled={valveDisabled(ValveId.KerosenePurge)} label="Fuel Purge" moving={isValveMoving(ValveId.KerosenePurge)} open={valveState[ValveId.KerosenePurge]} onToggle={() => handleManualValveToggle(ValveId.KerosenePurge)} />
          </div>
          <div className="absolute bottom-32 right-[10.9%]">
            <ValveControl disabled={valveDisabled(ValveId.KeroseneMain)} label="Fuel Main" {...keroseneMainPresentation} onToggle={() => handleManualValveToggle(ValveId.KeroseneMain)} />
          </div>

          <div className="absolute bottom-1 left-1/2 flex -translate-x-1/2 -translate-y-5 flex-col items-center">
            <PressureGauge
              label="chamber"
              value={pressureHandler.getDisplayString(chamberPressurePa)}
              status={sensors.chamberPressurePa.status}
            />
          </div>
        </section>

        <div className="col-start-2 grid min-h-0 grid-cols-3">
          <RollingChart
            value={chamberPressurePa}
            active={engineFlow}
            title="Chamber Pressure"
            ariaLabel="Rolling chamber pressure chart"
            formatValue={(value) => pressureHandler.getDisplayString(value)}
            dataSourceVersion={dataSourceVersion}
            dataSourceReady={dataSourceReady}
            lookbackSeconds={20}
            fillContainer
          />
          <RollingChart
            value={thrustNewtons}
            active={engineFlow}
            title="Thrust"
            ariaLabel="Rolling thrust chart"
            formatValue={(value) => forceHandler.getDisplayString(value)}
            dataSourceVersion={dataSourceVersion}
            dataSourceReady={dataSourceReady}
            lookbackSeconds={20}
            fillContainer
          />
          <RollingChart
            value={sensors.loxTankPressurePa.value}
            active
            title="LOx Tank Pressure"
            ariaLabel="Rolling LOx tank pressure chart"
            formatValue={(value) => pressureHandler.getDisplayString(value)}
            dataSourceVersion={dataSourceVersion}
            dataSourceReady={dataSourceReady}
            lookbackSeconds={20}
            fillContainer
          />
        </div>
        <div className="col-start-1 row-start-1 row-span-2 grid min-h-0 overflow-hidden grid-rows-2">
          <Sequence
            isActuatorNormallyOpen={(actuatorId) => daqState.valves[actuatorId]?.normallyOpen ?? false}
            daqSequence={sequenceDefinition}
            activeSequenceFilename={activeSequenceFilename}
            daqUrl={daqUrl}
            daqFireState={daqState.sequence.state}
            daqSequenceName={daqState.sequence.name}
            daqSequenceReceivedAtMs={daqState.receivedAtMs}
            daqSequenceTimeSeconds={daqState.sequence.time_ms == null ? null : daqState.sequence.time_ms / 1000}
            isDaqConnected={isDaqConnected}
            isDaqSequenceRunning={daqState.sequence.active}
            mockDataEnabled={mockDataEnabled}
            onMockDataSourceChange={setMockDataEnabled}
            onMockSensorStatusChange={handleMockSensorStatusChange}
            onDaqUrlChange={handleDaqUrlChange}
            onTare={handleDaqTare}
            mainValveTrimEnabled={isDaqConnected && daqStateReady && !daqState.isStale && !daqState.sequence.active}
            mainValveTrimValves={daqState.valves}
            onMainValveNudge={(name, direction, steps) => {
              void nudgeMain(name, direction, steps).catch((error: unknown) => {
                const { message, priority } = describeDaqError(error);
                new Alert("Nudge failed", message, priority);
              });
            }}
            onDaqFire={handleDaqFire}
            onDaqSequenceSelect={selectSequence}
            onDaqSequenceToggle={handleDaqSequenceToggle}
            onDaqSequenceStop={handleDaqSequenceStop}
            onDaqSequenceSeekTime={handleDaqSequenceSeekTime}
            onDaqSequenceSeekStep={handleDaqSequenceSeekStep}
            onSequenceJump={handleSequenceJump}
            onSequenceStateChange={handleSequenceStateChange}
            stopSignal={manualValveActuationVersion}
            abortControl={
            <>
            {resumeDifferences && (
              <div role="alertdialog" aria-label="Resume mismatch" className="mb-3 border-2 border-yellow-500 p-3 text-sm">
                <p className="font-bold">Changed since the fire paused:</p>
                <ul className="my-2">
                  {resumeDifferences.map(({ actuator, expected, actual }) => (
                    <li key={actuator} className="font-mono text-xs">
                      {actuator}: sequence {expected ? "on" : "off"}, now {actual ? "on" : "off"}
                    </li>
                  ))}
                </ul>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="border border-base-400 px-2 py-1 font-semibold hover:bg-base-200" onClick={() => void restoreSequenceState(resumeDifferences)}>
                    {resumeDifferences.every(({ actuator }) => actuator.startsWith("ignition_")) ? "Restore and resume" : "Restore sequence state"}
                  </button>
                  <button type="button" className="border border-base-400 px-2 py-1 font-semibold hover:bg-base-200" onClick={() => void resumeFire("keep")}>Resume with manual state</button>
                  <button type="button" className="border border-base-400 px-2 py-1 hover:bg-base-200" onClick={() => setResumeDifferences(null)}>Cancel</button>
                </div>
              </div>
            )}
            <button
              className={`w-full border-2 px-6 py-5 text-2xl font-black tracking-wide transition-colors duration-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current ${abortClassName}`}
              type="button"
              onClick={abort}
            >
              {abortIssued ? (
                <span className="flex flex-col items-center">
                  <span>System Aborted</span>
                  <span className="mt-1 text-xs font-semibold tracking-normal">
                    press again to reset the system
                  </span>
                </span>
              ) : (
                "ABORT"
              )}
            </button>
            </>
            }
          />
          <div className="min-h-0">
            <CasPane />
          </div>
        </div>
        <div className="col-start-3 row-start-1 row-span-2 flex min-h-0 flex-col">
          <Readings
            chamberPressurePa={chamberPressurePa}
            chamberPressureStatus={sensors.chamberPressurePa.status}
            fuelPressurePa={sensors.keroseneTankPressurePa.value}
            fuelPressureStatus={sensors.keroseneTankPressurePa.status}
            inletTemperatureC={sensors.inletTemperatureC.value}
            inletTemperatureStatus={sensors.inletTemperatureC.status}
            loxPressurePa={sensors.loxTankPressurePa.value}
            loxPressureStatus={sensors.loxTankPressurePa.status}
            loxMassFlowRateGramsPerSecond={derived.loxMassFlowRateGramsPerSecond.value}
            loxMassFlowRateStatus={derived.loxMassFlowRateGramsPerSecond.status}
            fuelMassFlowRateGramsPerSecond={derived.fuelMassFlowRateGramsPerSecond.value}
            fuelMassFlowRateStatus={derived.fuelMassFlowRateGramsPerSecond.status}
            mixtureRatio={derived.mixtureRatio.value}
            mixtureRatioStatus={derived.mixtureRatio.status}
            thrustNewtons={thrustNewtons}
            thrustStatus={sensors.thrustNewtons.status}
          />
          <section className="flex shrink-0 flex-col gap-4 p-4">
            <DaqBackendStatus
              baseUrl={baseUrl}
              connectionFailed={connectionFailed}
              draftUrl={daqUrl}
              isConnected={isDaqConnected}
              onConnect={(nextBaseUrl) => {
                clearAllMainValveAnimations();
                mockStateAtDaqConnectRef.current = mockDataEnabled ? engineState : null;
                connect(nextBaseUrl);
              }}
              onDisconnect={() => {
                clearAllMainValveAnimations();
                const mockStateAtDisconnect = mockStateAtDaqConnectRef.current;
                mockStateAtDaqConnectRef.current = null;
                disconnect();
                if (mockDataEnabled && mockStateAtDisconnect) {
                  setEngineState(mockStateAtDisconnect);
                }
              }}
              onDraftUrlChange={handleDaqUrlChange}
              status={daqStatus}
              daqState={liveSourceReady ? daqState : null}
              logger={logger}
            />
          </section>
        </div>
      </div>
    </main>
  );
}