"use client";

import { useState } from "react";

import type { DaqValveState } from "@/hooks/SSE/sseLiquids";

export type MainValveId = "lox_main" | "fuel_main";
export type NudgeDirection = "open" | "close";

const MAINS: { id: MainValveId; label: string; short: string }[] = [
  { id: "lox_main", label: "LOx Main", short: "LOx" },
  { id: "fuel_main", label: "Fuel Main", short: "Fuel" },
];
const MIN_STEPS = 1;
const MAX_STEPS = 50;

interface MainValveTrimProps {
  /** False while disconnected, stale, or a sequence is running. */
  enabled: boolean;
  valves: Record<string, DaqValveState>;
  onNudge: (name: MainValveId, direction: NudgeDirection, steps: number) => void;
}

const buttonClasses =
  "h-12 border border-base-400 px-3 text-[1rem] font-semibold transition-colors hover:bg-base-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current disabled:cursor-not-allowed disabled:opacity-50";

/** Nudges each main a few steps toward open or closed to re-zero it on its photogate. */
export function MainValveTrim({ enabled, valves, onNudge }: MainValveTrimProps) {
  const [steps, setSteps] = useState(5);
  const validSteps = Number.isInteger(steps) && steps >= MIN_STEPS && steps <= MAX_STEPS;

  return (
    <section className="flex w-full flex-col border border-base-300 bg-base-100 p-4 shadow-lg" aria-label="Main valve trim">
      <div className="flex items-baseline justify-between border-b border-base-300 pb-3">
        <h2 className="text-xl font-bold">Main valve trim</h2>
        <label className="flex items-center gap-2 text-[1rem] font-semibold">
          Steps
          <input
            className="h-10 w-20 border border-base-400 bg-base px-2 font-mono text-lg font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
            type="number"
            min={MIN_STEPS}
            max={MAX_STEPS}
            value={Number.isNaN(steps) ? "" : steps}
            onChange={(event) => setSteps(event.target.valueAsNumber)}
          />
        </label>
      </div>
      <ul className="mt-3 flex flex-col gap-2 text-[1rem]">
        {MAINS.map(({ id, label, short }) => {
          const valve = valves[id];
          // The photogate reports "closed" only while its flag is in the gate.
          const onFlag = valve?.position === "closed";
          const disabled = !enabled || !validSteps || Boolean(valve?.moving);
          return (
            <li key={id} className="flex items-center gap-2">
              <span className="w-20 font-semibold">{label}</span>
              <button className={buttonClasses} type="button" disabled={disabled} aria-label={`Trim ${short} toward open`} onClick={() => onNudge(id, "open", steps)}>
                ◀ open
              </button>
              <button className={buttonClasses} type="button" disabled={disabled} aria-label={`Trim ${short} toward closed`} onClick={() => onNudge(id, "close", steps)}>
                close ▶
              </button>
              <span className={`ml-auto font-semibold ${onFlag ? "text-emerald-500" : "text-base-500"}`}>
                {!valve ? "--" : valve.moving ? "moving" : onFlag ? "● on flag" : "○ off flag"}
              </span>
            </li>
          );
        })}
      </ul>
      {!validSteps && <p className="mt-2 text-[1rem] text-orange-500">Steps must be {MIN_STEPS}–{MAX_STEPS}.</p>}
    </section>
  );
}
