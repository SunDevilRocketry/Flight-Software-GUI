import type { SSEMessage } from "./sseCommon";

export const LQD_DAQ_ORIGIN = "LQD-DAQ";
export const LQD_DAQ_VERSION = "1.0";

export type DaqSensorType = "pressure" | "temperature" | "force" | "position" | "voltage" | string;

/**
 * Fire lifecycle (`engine.FIRE_*`). Clarifies inactive states: idle,
 * paused (resumes via `/sequence/start`), completed, or aborted
 * (restart via `/fire`). Does not describe `abort.yaml`.
 */
export type DaqFireState = "idle" | "running" | "paused" | "completed" | "aborted" | null;

export interface DaqSequenceState {
  active: boolean;
  name: string | null;
  elapsed_s: number | null;
  state: DaqFireState;
  /** Fire clock: freezes on pause or abort, runs on after completion. */
  time_ms?: number | null;
}

export interface DaqSensorState {
  readout: number | null;
  type: DaqSensorType;
  status: string;
  /** config.yaml `labels` band, e.g. the igniter-sense state. */
  label?: string | null;
}

export interface DaqValveState {
  status: string;
  moving: boolean;
  /** Mains only: photogate-based position; null without a photogate. */
  position: "closed" | "opening" | "open" | "closing" | null;
  /** Open with power off (actuators.yaml normal: open), so energising closes it. */
  normallyOpen?: boolean;
}

/** Physically open: energised, unless the valve is normally open (then energising closes it). */
export function isValveOpen(valve: DaqValveState | undefined): boolean {
  return (valve?.status.toLowerCase() === "open") !== (valve?.normallyOpen ?? false);
}

export interface DaqState {
  timestamp: number;
  receivedAtMs: number;
  streaming: boolean;
  isStale: boolean;
  /** Scans the host hasn't read yet. */
  backlog?: { device: number; ljm: number } | null;
  sequence: DaqSequenceState;
  sensors: Record<string, DaqSensorState>;
  valves: Record<string, DaqValveState>;
  derived: Record<string, unknown>;
}

export interface LiquidsSseListener {
  onSystemState?: (state: DaqState) => void;
  onSequenceChanged?: (filename: string) => void;
}

const listeners = new Map<string, Set<LiquidsSseListener>>();
const eventSources = new Map<string, EventSource>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseBoolean(value: unknown, fallback = false): boolean {
  if (typeof value === "boolean") {
    return value;
  }

  if (typeof value === "string") {
    if (value.toLowerCase() === "true") return true;
    if (value.toLowerCase() === "false") return false;
  }

  return fallback;
}

const DAQ_FIRE_STATES: readonly DaqFireState[] = ["idle", "running", "paused", "completed", "aborted"];

function parseFireState(value: unknown): DaqFireState {
  return (DAQ_FIRE_STATES as readonly unknown[]).includes(value) ? (value as DaqFireState) : null;
}

function parseSequence(value: unknown): DaqSequenceState {
  if (!isRecord(value)) {
    return { active: false, name: null, elapsed_s: null, state: null };
  }

  return {
    active: parseBoolean(value.active),
    name: typeof value.name === "string" || value.name === null ? value.name : null,
    elapsed_s: parseNullableNumber(value.elapsed_s),
    state: parseFireState(value.state),
    time_ms: parseNullableNumber(value.time_ms),
  };
}

function parseSensors(value: unknown): Record<string, DaqSensorState> {
  if (!isRecord(value)) return {};

  return Object.fromEntries(
    Object.entries(value)
      .filter(([, sensor]) => isRecord(sensor))
      .map(([id, sensorValue]) => {
        const sensor = sensorValue as Record<string, unknown>;
        return [id, {
        readout: parseNullableNumber(sensor.readout),
        type: typeof sensor.type === "string" ? sensor.type : "unknown",
        status: typeof sensor.status === "string" ? sensor.status : "UNKNOWN",
        label: typeof sensor.label === "string" ? sensor.label : null,
        }];
      }),
  );
}

const VALVE_POSITIONS = ["closed", "opening", "open", "closing"] as const;

function parseValves(value: unknown): Record<string, DaqValveState> {
  if (!isRecord(value)) return {};

  return Object.fromEntries(
    Object.entries(value)
      .filter(([, valve]) => isRecord(valve))
      .map(([id, valveValue]) => {
        const valve = valveValue as Record<string, unknown>;
        return [id, {
        status: typeof valve.status === "string" ? valve.status : "unknown",
        moving: parseBoolean(valve.moving),
        normallyOpen: valve.normal === "open",
        position: (VALVE_POSITIONS as readonly unknown[]).includes(valve.position)
          ? valve.position as DaqValveState["position"]
          : null,
        }];
      }),
  );
}

export function createInitialDaqState(): DaqState {
  return {
    timestamp: 0,
    receivedAtMs: 0,
    streaming: false,
    isStale: false,
    sequence: { active: false, name: null, elapsed_s: null, state: null },
    sensors: {},
    valves: {},
    derived: {},
  };
}

export function parseSystemStateMessage(message: SSEMessage): DaqState | null {
  if (
    message.origin !== LQD_DAQ_ORIGIN
    || message.version !== LQD_DAQ_VERSION
    || message.messageType !== "system-state"
    || !isRecord(message.payload)
  ) {
    return null;
  }

  const payload = message.payload;
  return {
    timestamp: typeof message.timestamp === "number" ? message.timestamp : 0,
    receivedAtMs: 0,
    streaming: parseBoolean(payload.streaming),
    isStale: parseBoolean(payload.is_stale),
    backlog: isRecord(payload.backlog)
      ? { device: Number(payload.backlog.device) || 0, ljm: Number(payload.backlog.ljm) || 0 }
      : null,
    sequence: parseSequence(payload.sequence),
    sensors: parseSensors(payload.sensors),
    valves: parseValves(payload.valves),
    derived: isRecord(payload.derived) ? { ...payload.derived } : {},
  };
}

function parseSseMessage(rawMessage: unknown): SSEMessage | null {
  if (typeof rawMessage === "string") {
    const json = rawMessage.trim().replace(/^data:\s*/, "");
    try {
      return parseSseMessage(JSON.parse(json));
    } catch {
      return null;
    }
  }

  if (!isRecord(rawMessage)) return null;

  if ("data" in rawMessage && typeof rawMessage.data === "string") {
    return parseSseMessage(rawMessage.data);
  }

  if (
    typeof rawMessage.origin !== "string"
    || typeof rawMessage.version !== "string"
    || typeof rawMessage.messageType !== "string"
  ) {
    return null;
  }

  return {
    origin: rawMessage.origin,
    version: rawMessage.version,
    timestamp: typeof rawMessage.timestamp === "number" ? rawMessage.timestamp : 0,
    messageType: rawMessage.messageType,
    payload: rawMessage.payload,
  };
}

export function parseSequenceChangedMessage(rawMessage: unknown): string | null {
  const message = parseSseMessage(rawMessage);
  if (
    !message
    || message.origin !== LQD_DAQ_ORIGIN
    || message.version !== LQD_DAQ_VERSION
    || message.messageType !== "sequence-changed"
    || !isRecord(message.payload)
    || typeof message.payload.filename !== "string"
    || !message.payload.filename
  ) {
    return null;
  }

  return message.payload.filename;
}

export function handleLiquidsSseMessage(rawMessage: unknown): DaqState | null {
  const message = parseSseMessage(rawMessage);
  return message ? parseSystemStateMessage(message) : null;
}

function startConnection(baseUrl: string): void {
  if (typeof window === "undefined" || eventSources.has(baseUrl)) return;

  const eventSource = new EventSource(`${baseUrl.replace(/\/$/, "")}/stream`);
  eventSources.set(baseUrl, eventSource);
  const handleEvent = (event: MessageEvent<string>) => {
    try {
      const message = parseSseMessage(event.data);
      if (!message) return;
      const sequenceFilename = parseSequenceChangedMessage(message);
      if (sequenceFilename) {
        listeners.get(baseUrl)?.forEach((listener) => listener.onSequenceChanged?.(sequenceFilename));
        return;
      }

      const state = parseSystemStateMessage(message);
      if (!state) return;
      const receivedState = { ...state, receivedAtMs: performance.now() };
      listeners.get(baseUrl)?.forEach((listener) => listener.onSystemState?.(receivedState));
    } catch (error) {
      console.error("Failed to parse LQD-DAQ SSE event:", error);
    }
  };
  eventSource.onmessage = handleEvent;
  eventSource.addEventListener("system-state", handleEvent as EventListener);
  eventSource.addEventListener("sequence-changed", handleEvent as EventListener);
  // EventSource retries on its own and the error event carries no detail; /status polling raises the alert.
  eventSource.onerror = () => {
    console.warn(`LQD-DAQ SSE stream to ${baseUrl} dropped; retrying.`);
  };
}

export function subscribeToLiquidsSse(baseUrl: string, listener: LiquidsSseListener): () => void {
  const normalizedUrl = baseUrl.replace(/\/$/, "");
  const urlListeners = listeners.get(normalizedUrl) ?? new Set<LiquidsSseListener>();
  urlListeners.add(listener);
  listeners.set(normalizedUrl, urlListeners);
  startConnection(normalizedUrl);

  return () => {
    const currentListeners = listeners.get(normalizedUrl);
    currentListeners?.delete(listener);
    if (currentListeners?.size) return;

    listeners.delete(normalizedUrl);
    eventSources.get(normalizedUrl)?.close();
    eventSources.delete(normalizedUrl);
  };
}
