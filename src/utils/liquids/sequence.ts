export type DaqSequenceAction = [timeSeconds: number, actuatorId: string, state: 0 | 1];

export interface DaqSequenceStep {
  name: string;
  start_s: number;
  actions: DaqSequenceAction[];
}

export interface DaqSequenceDefinition {
  steps: DaqSequenceStep[];
  post_record_seconds?: number;
}

const actuatorDisplayNames: Record<string, string> = {
  tank_depress: "Tank Vent",
  fuel_vent: "Fuel Vent",
  lox_press: "LOx Pressurization Valve",
  fuel_press: "Fuel Pressurization Valve",
  lox_purge: "LOx Purge",
  fuel_purge: "Fuel Purge",
  lox_main: "LOx Main Valve",
  fuel_main: "Fuel Main Valve",
  ignition_arm: "Igniter",
  ignition_fire: "Ignition",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parses a sequence payload and derives each step's start from its earliest action. */
export function parseDaqSequenceDefinition(value: unknown): DaqSequenceDefinition {
  if (!isRecord(value) || !Array.isArray(value.steps)) {
    throw new Error("The DAQ sequence response must contain a steps array.");
  }

  const postRecordSeconds = value.post_record_seconds;
  if (postRecordSeconds !== undefined && (typeof postRecordSeconds !== "number" || !Number.isFinite(postRecordSeconds) || postRecordSeconds < 0)) {
    throw new Error("The DAQ sequence post_record_seconds must be a non-negative number.");
  }

  const steps = value.steps.map((step, stepIndex): DaqSequenceStep => {
    if (!isRecord(step) || typeof step.name !== "string" || !Array.isArray(step.actions)) {
      throw new Error(`DAQ sequence step ${stepIndex + 1} is malformed.`);
    }

    const actions = step.actions.map((action, actionIndex): DaqSequenceAction => {
      if (
        !Array.isArray(action)
        || action.length !== 3
        || typeof action[0] !== "number"
        || !Number.isFinite(action[0])
        || typeof action[1] !== "string"
        || (action[2] !== 0 && action[2] !== 1)
      ) {
        throw new Error(`Action ${actionIndex + 1} in DAQ sequence step "${step.name}" is malformed.`);
      }

      return [action[0], action[1], action[2]];
    });

    if (actions.length === 0) {
      throw new Error(`DAQ sequence step "${step.name}" has no actions.`);
    }

    return {
      name: step.name,
      start_s: Math.min(...actions.map(([timeSeconds]) => timeSeconds)),
      actions,
    };
  });

  if (steps.length === 0) {
    throw new Error("The DAQ sequence contains no steps.");
  }

  return {
    steps,
    ...(typeof postRecordSeconds === "number" ? { post_record_seconds: postRecordSeconds } : {}),
  };
}

/** Returns whether the sequence clock is within its configured post-record interval. */
export function isSequenceInPostRecord(sequence: DaqSequenceDefinition | null, timeSeconds: number): boolean {
  if (!sequence || !sequence.post_record_seconds) {
    return false;
  }

  const lastInstructionSeconds = Math.max(...sequence.steps.flatMap((step) => step.actions.map(([time]) => time)));
  const postRecordEndsAtSeconds = lastInstructionSeconds + sequence.post_record_seconds;

  return timeSeconds >= lastInstructionSeconds && timeSeconds < postRecordEndsAtSeconds;
}

/** Finds T+0 at the second main valve opening, when both valves later close. */
export function getSequenceReferenceSeconds(sequence: DaqSequenceDefinition): number | null {
  const mainValves = ["lox_main", "fuel_main"] as const;
  const actions = sequence.steps
    .flatMap((step) => step.actions)
    .filter(([, actuatorId]) => actuatorId === "lox_main" || actuatorId === "fuel_main")
    .sort(([firstTime], [secondTime]) => firstTime - secondTime);
  const valveIsOpen: Record<typeof mainValves[number], boolean> = {
    lox_main: false,
    fuel_main: false,
  };
  const valvesClosedAfterOpening = new Set<typeof mainValves[number]>();
  let referenceSeconds: number | null = null;

  for (let index = 0; index < actions.length;) {
    const timeSeconds = actions[index][0];
    let endIndex = index;
    while (endIndex < actions.length && actions[endIndex][0] === timeSeconds) {
      const [, actuatorId, state] = actions[endIndex];
      if (actuatorId === "lox_main" || actuatorId === "fuel_main") {
        valveIsOpen[actuatorId] = state === 1;
        if (referenceSeconds !== null && timeSeconds > referenceSeconds && state === 0) {
          valvesClosedAfterOpening.add(actuatorId);
        }
      }
      endIndex += 1;
    }

    if (
      referenceSeconds === null
      && mainValves.every((valve) => valveIsOpen[valve])
    ) {
      referenceSeconds = timeSeconds;
    }

    if (referenceSeconds !== null && valvesClosedAfterOpening.size === mainValves.length) {
      return referenceSeconds;
    }

    index = endIndex;
  }

  return sequence.steps[0]?.start_s ?? null;
}

/** Converts DAQ sequence seconds to GUI centiseconds relative to the sequence reference. */
export function daqSecondsToGuiCentiseconds(daqSeconds: number, referenceSeconds: number): number {
  return Math.round((daqSeconds - referenceSeconds) * 100);
}

/** Converts GUI centiseconds relative to the sequence reference back to DAQ sequence seconds. */
export function guiCentisecondsToDaqSeconds(guiCentiseconds: number, referenceSeconds: number): number {
  return guiCentiseconds / 100 + referenceSeconds;
}

/** Formats GUI-relative sequence time stored in centiseconds. */
export function formatSequenceTime(timerCentiseconds: number): string {
  const absoluteCentiseconds = Math.abs(timerCentiseconds);
  const totalSeconds = Math.floor(absoluteCentiseconds / 100);
  const hours = Math.floor(totalSeconds / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  const centiseconds = absoluteCentiseconds % 100;
  const time = [minutes, seconds]
    .map((value) => value.toString().padStart(2, "0"))
    .join(":");

  return `T${timerCentiseconds < 0 ? "-" : "+"}${hours ? `${hours.toString().padStart(2, "0")}:` : ""}${time}.${centiseconds
    .toString()
    .padStart(2, "0")}`;
}

/** Resolves a DAQ actuator identifier to the label used by the dashboard. */
export function actuatorNameToDisplayName(actuatorId: string): string {
  return actuatorDisplayNames[actuatorId] ?? actuatorId;
}

/** Formats actions with GUI-relative timestamps and dashboard actuator labels. */
export function describeSequenceActions(
  actions: DaqSequenceAction[],
  referenceSeconds: number,
  isNormallyOpen: (actuatorId: string) => boolean = () => false,
): string {
  return [...actions]
    .sort(([firstTime], [secondTime]) => firstTime - secondTime)
    .map(([timeSeconds, actuatorId, state]) => {
      const actionTime = formatSequenceTime(daqSecondsToGuiCentiseconds(timeSeconds, referenceSeconds));
      let description: string;

    if (actuatorId === "ignition_arm") {
        description = state === 1 ? "ARM Igniter" : "DISARM Igniter";
      } else if (actuatorId === "ignition_fire") {
        description = state === 1 ? "IGNITE" : "IGNITION OFF";
      } else {
        // A normally-open valve closes when energised.
        description = `${(state === 1) !== isNormallyOpen(actuatorId) ? "OPEN" : "CLOSE"} ${actuatorNameToDisplayName(actuatorId)}`;
      }

      return `${actionTime} ${description}`;
    })
    .join("\n");
}
