"use client";

import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { LoaderCircle, Pause, RotateCcw } from "lucide-react";

import { Settings } from "@/components/liquids/Settings";
import type { MainValveId, NudgeDirection } from "@/components/liquids/MainValveTrim";
import type { DaqValveState } from "@/hooks/SSE/sseLiquids";
import { ReadingStatus } from "@/components/liquids/pid/readingStatus";
import { Toggle } from "@/components/liquids/ThemeToggle";
import { Alert, AlertPriority } from "@/utils/liquids/alert";
import { daqApi, describeDaqError, type DaqSequenceOption } from "@/utils/liquids/daqApi";
import type { DaqFireState } from "@/hooks/SSE/sseLiquids";
import { mockLiquidSequence, mockSequenceInitialTimeCentiseconds } from "@/hooks/liquids/useMockEngine";
import {
  daqSecondsToGuiCentiseconds,
  describeSequenceActions,
  formatSequenceTime,
  getSequenceReferenceSeconds,
  guiCentisecondsToDaqSeconds,
  isSequenceInPostRecord,
  type DaqSequenceDefinition,
  type DaqSequenceStep,
} from "@/utils/liquids/sequence";

import { Step } from "./Step";

interface SequenceProps {
  abortControl: ReactNode;
  daqUrl?: string;
  mockDataEnabled: boolean;
  daqSequence: DaqSequenceDefinition | null;
  activeSequenceFilename?: string | null;
  daqFireState: DaqFireState;
  daqSequenceReceivedAtMs: number;
  daqSequenceTimeSeconds: number | null;
  isDaqConnected: boolean;
  isDaqSequenceRunning: boolean;
  /** True for valves that are open with power off (energising closes them). */
  isActuatorNormallyOpen?: (actuatorId: string) => boolean;
  onMockDataSourceChange: (enabled: boolean) => void;
  onMockSensorStatusChange: (status: ReadingStatus) => void;
  onDaqUrlChange?: (url: string) => void;
  onTare?: () => Promise<void>;
  mainValveTrimEnabled?: boolean;
  mainValveTrimValves?: Record<string, DaqValveState>;
  onMainValveNudge?: (name: MainValveId, direction: NudgeDirection, steps: number) => void;
  onDaqFire: () => Promise<void>;
  onDaqSequenceSelect: (filename: string) => Promise<void>;
  onDaqSequenceToggle: () => Promise<void>;
  onDaqSequenceStop?: () => Promise<void>;
  onDaqSequenceSeekTime: (seconds: number) => Promise<void>;
  onDaqSequenceSeekStep: (name: string) => Promise<void>;
  onSequenceJump: (timeCentiseconds: number) => void;
  onSequenceStateChange: (timeCentiseconds: number, isRunning: boolean) => void;
  stopSignal: number;
}

const initialTimerCentiseconds = mockSequenceInitialTimeCentiseconds;
const noopDaqUrlChange = () => undefined;

/** Parses the sequence timer format and returns centiseconds when valid.
 * @param value Timer text entered by the user.
 * @returns Parsed centiseconds, or null when the text is invalid.
 */
const parseTimer = (value: string) => {
  const match = /^T([+-])(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\.(\d{2})$/.exec(value.trim());

  if (!match) {
    return null;
  }

  const [, direction, hours = "0", minutes, seconds, centiseconds] = match;
  const parsedMinutes = Number(minutes);
  const parsedSeconds = Number(seconds);

  if (parsedMinutes > 59 || parsedSeconds > 59) {
    return null;
  }

  const absoluteCentiseconds = (((Number(hours) * 60 + parsedMinutes) * 60 + parsedSeconds) * 100) + Number(centiseconds);

  return direction === "-" ? -absoluteCentiseconds : absoluteCentiseconds;
};

/** Provides sequence playback, timer editing, step navigation, and abort controls.
 * @param props Sequence controller properties.
 * @returns The rendered sequence controller.
 */
export function Sequence({
  abortControl,
  isActuatorNormallyOpen,
  daqUrl = "http://localhost:8000",
  daqSequence,
  activeSequenceFilename = null,
  daqFireState,
  daqSequenceReceivedAtMs,
  daqSequenceTimeSeconds,
  isDaqConnected,
  isDaqSequenceRunning,
  mockDataEnabled,
  onDaqFire,
  onDaqSequenceSelect,
  onDaqSequenceToggle,
  onDaqSequenceStop,
  onDaqSequenceSeekTime,
  onDaqSequenceSeekStep,
  onMockDataSourceChange,
  onMockSensorStatusChange,
  onSequenceJump,
  onSequenceStateChange,
  onDaqUrlChange = noopDaqUrlChange,
  onTare = () => Promise.resolve(),
  mainValveTrimEnabled = false,
  mainValveTrimValves = {},
  onMainValveNudge = () => {},
  stopSignal,
}: SequenceProps) {
  const [isRunning, setIsRunning] = useState(false);
  const [isDaqCommandPending, setIsDaqCommandPending] = useState(false);
  const [timerCentiseconds, setTimerCentiseconds] = useState(initialTimerCentiseconds);
  const [timerInput, setTimerInput] = useState(formatSequenceTime(initialTimerCentiseconds));
  const [daqClockNowMs, setDaqClockNowMs] = useState(0);
  const [isTimerInputDirty, setIsTimerInputDirty] = useState(false);
  const [isAutoFollowEnabled, setIsAutoFollowEnabled] = useState(true);
  const [isFireEnabled, setIsFireEnabled] = useState(false);
  const [isSequenceSelectorOpen, setIsSequenceSelectorOpen] = useState(false);
  const [isSequenceListLoading, setIsSequenceListLoading] = useState(false);
  const [sequenceList, setSequenceList] = useState<DaqSequenceOption[]>([]);
  const [sequenceListError, setSequenceListError] = useState<string | null>(null);
  const [selectedSequence, setSelectedSequence] = useState<string | null>(null);
  const [activeSequenceNameLoadedFor, setActiveSequenceNameLoadedFor] = useState<string | null>(null);
  const [activeSequenceNameErrorFor, setActiveSequenceNameErrorFor] = useState<string | null>(null);
  const sequenceListRequestIdRef = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const stepRefs = useRef<(HTMLElement | null)[]>([]);
  const autoScrollTargetRef = useRef<number | null>(null);
  const [startedStopSignal] = useState(stopSignal);
  const sequence = isDaqConnected ? daqSequence : mockDataEnabled ? mockLiquidSequence : null;
  const activeSequenceOption = sequenceList.find(({ filename }) => filename === activeSequenceFilename);
  const activeSequenceDisplayName = !activeSequenceFilename
    ? "Unknown sequence"
    : activeSequenceOption
      ? activeSequenceOption.name?.trim() || "Unnamed sequence"
      : activeSequenceNameLoadedFor !== activeSequenceFilename
        && activeSequenceNameErrorFor !== activeSequenceFilename
        ? "Loading sequence name…"
        : "Sequence name unavailable";
  const sequenceReferenceSeconds = sequence ? getSequenceReferenceSeconds(sequence) : null;
  const sequenceReferenceCentiseconds = sequenceReferenceSeconds === null
    ? 0
    : Math.round(sequenceReferenceSeconds * 100);
  const sequenceSteps = sequence?.steps ?? [];
  const daqFireRunning = daqFireState === "running";
  const daqElapsedSeconds = daqSequenceTimeSeconds !== null
    && daqFireRunning
    ? daqSequenceTimeSeconds + Math.max(0, daqClockNowMs - daqSequenceReceivedAtMs) / 1_000
    : daqSequenceTimeSeconds;
  const streamTimerCentiseconds = isDaqConnected && daqElapsedSeconds !== null
    ? Math.round(daqElapsedSeconds * 100)
    : null;
  const activeTimerCentiseconds = streamTimerCentiseconds ?? timerCentiseconds;
  const sequenceIsRunning = !isDaqConnected && mockDataEnabled && isRunning && startedStopSignal === stopSignal;
  const isFireSequenceRunning = sequenceIsRunning || (isDaqConnected && isDaqSequenceRunning && daqFireRunning);
  const showPauseIcon = isFireSequenceRunning && !isSequenceInPostRecord(sequence, activeTimerCentiseconds / 100);

  useEffect(() => {
    onSequenceStateChange(activeTimerCentiseconds, sequenceIsRunning);
  }, [activeTimerCentiseconds, onSequenceStateChange, sequenceIsRunning]);

  const hasDaqSequenceTime = daqSequenceTimeSeconds !== null;
  useEffect(() => {
    if (!isDaqConnected || !daqFireRunning || !hasDaqSequenceTime) {
      return;
    }

    const interval = window.setInterval(() => {
      setDaqClockNowMs(performance.now());
    }, 16);

    return () => window.clearInterval(interval);
  }, [daqFireRunning, hasDaqSequenceTime, isDaqConnected]);

  useEffect(() => {
    if (!sequenceIsRunning) {
      return;
    }

    const interval = window.setInterval(() => {
      setTimerCentiseconds((current) => current + 1);
    }, 10);

    return () => window.clearInterval(interval);
  }, [sequenceIsRunning]);

  useEffect(() => {
    if (!activeSequenceFilename) {
      return;
    }

    let isCurrent = true;
    void daqApi.getSequenceList(daqUrl)
      .then((response) => {
        if (isCurrent) {
          setSequenceList(response.data.sequences);
          setActiveSequenceNameLoadedFor(activeSequenceFilename);
          setActiveSequenceNameErrorFor(null);
        }
      })
      .catch(() => {
        if (isCurrent) {
          setActiveSequenceNameErrorFor(activeSequenceFilename);
        }
      });

    return () => {
      isCurrent = false;
    };
  }, [activeSequenceFilename, daqUrl]);

  const timerValue = isDaqConnected && streamTimerCentiseconds === null
    ? "T+--:--.--"
    : formatSequenceTime(activeTimerCentiseconds - sequenceReferenceCentiseconds);
  const displayedTimer = isTimerInputDirty ? timerInput : timerValue;
  const activeStepIndex = sequenceSteps.reduce(
    (activeIndex, step, index) => (
      step.start_s * 100 <= activeTimerCentiseconds ? index : activeIndex
    ),
    -1,
  );

  useEffect(() => {
    if (!isAutoFollowEnabled) {
      return;
    }

    const list = listRef.current;
    const activeStep = stepRefs.current[activeStepIndex];

    if (!list || !activeStep) {
      return;
    }

    const targetScrollTop = Math.max(0, activeStep.offsetTop - activeStep.offsetHeight);
    autoScrollTargetRef.current = targetScrollTop;
    list.scrollTo({
      top: targetScrollTop,
      behavior: "smooth",
    });
  }, [activeStepIndex, isAutoFollowEnabled]);

  const commitTimerInput = () => {
    if (sequenceIsRunning || (isDaqConnected && (isDaqSequenceRunning || isDaqCommandPending))) {
      return;
    }

    const parsedTimer = parseTimer(timerInput);

    if (parsedTimer === null) {
      setTimerInput(timerValue);
      setIsTimerInputDirty(false);
      return;
    }

    const nextTimerCentiseconds = Math.round(
      guiCentisecondsToDaqSeconds(parsedTimer, sequenceReferenceCentiseconds / 100) * 100,
    );
    if (isDaqConnected) {
      setIsDaqCommandPending(true);
      setIsTimerInputDirty(false);
      void onDaqSequenceSeekTime(nextTimerCentiseconds / 100)
        .finally(() => setIsDaqCommandPending(false));
      return;
    }

    setTimerCentiseconds(nextTimerCentiseconds);
    setTimerInput(formatSequenceTime(parsedTimer));
    setIsTimerInputDirty(false);
  };

  const stopCountdown = () => {
    if (isDaqConnected) {
      if (isDaqCommandPending) {
        return;
      }

      setIsDaqCommandPending(true);
      void (onDaqSequenceStop ?? onDaqSequenceToggle)().finally(() => setIsDaqCommandPending(false));
      return;
    }

    if (sequenceIsRunning) {
      setTimerInput(timerValue);
      setIsTimerInputDirty(false);
      setIsRunning(false);
    }
  };

  const fire = () => {
    if (!isFireEnabled || isDaqCommandPending) {
      return;
    }

    setIsDaqCommandPending(true);
    void onDaqFire().finally(() => setIsDaqCommandPending(false));
  };

  const jumpToStep = (step: DaqSequenceStep) => {
    if (isDaqConnected) {
      if (isDaqCommandPending) {
        return;
      }

      setIsDaqCommandPending(true);
      void onDaqSequenceSeekStep(step.name).finally(() => setIsDaqCommandPending(false));
      return;
    }

    const startTimeCentiseconds = Math.round(step.start_s * 100);
    setTimerCentiseconds(startTimeCentiseconds);
    setTimerInput(formatSequenceTime(startTimeCentiseconds - sequenceReferenceCentiseconds));
    setIsTimerInputDirty(false);
    onSequenceJump(startTimeCentiseconds);
  };

  const disableAutoFollowOnManualScroll = () => {
    const list = listRef.current;
    const autoScrollTarget = autoScrollTargetRef.current;

    if (!list || autoScrollTarget === null) {
      setIsAutoFollowEnabled(false);
      return;
    }

    if (Math.abs(list.scrollTop - autoScrollTarget) < 1) {
      autoScrollTargetRef.current = null;
    }
  };

  const disableAutoFollow = () => {
    autoScrollTargetRef.current = null;
    setIsAutoFollowEnabled(false);
  };

  const openSequenceSelector = async () => {
    setIsSequenceSelectorOpen(true);
    setIsSequenceListLoading(true);
    setSequenceList([]);
    setSequenceListError(null);
    setSelectedSequence(null);
    const requestId = ++sequenceListRequestIdRef.current;

    try {
      const response = await daqApi.getSequenceList(daqUrl);
      if (requestId === sequenceListRequestIdRef.current) {
        setSequenceList(response.data.sequences);
      }
    } catch (error: unknown) {
      if (requestId === sequenceListRequestIdRef.current) {
        setSequenceListError(error instanceof Error ? error.message : "Unable to load sequences.");
      }
    } finally {
      if (requestId === sequenceListRequestIdRef.current) {
        setIsSequenceListLoading(false);
      }
    }
  };

  const toggleSequenceSelector = () => {
    if (isSequenceSelectorOpen) {
      sequenceListRequestIdRef.current += 1;
      setIsSequenceSelectorOpen(false);
      setIsSequenceListLoading(false);
      return;
    }

    void openSequenceSelector();
  };

  const confirmSequenceSelection = async () => {
    if (!selectedSequence || isDaqCommandPending) {
      return;
    }

    setIsSequenceSelectorOpen(false);
    sequenceListRequestIdRef.current += 1;
    setIsDaqCommandPending(true);
    try {
      await onDaqSequenceSelect(selectedSequence);
    } catch (error: unknown) {
      const { message } = describeDaqError(error);
      new Alert("Sequence selection failed", message, AlertPriority.CAUTION);
    } finally {
      setIsDaqCommandPending(false);
    }
  };

  return (
    <section
      className="relative flex h-full min-h-0 flex-col overflow-hidden border border-base-300 bg-base-100 shadow-lg"
      aria-label="Sequence controller"
    >
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-base-300 p-4">
        <div className="flex min-w-0 items-center gap-5">
          <Settings daqUrl={daqUrl} mainValveTrimEnabled={mainValveTrimEnabled} mainValveTrimValves={mainValveTrimValves} onDaqUrlChange={onDaqUrlChange} onMainValveNudge={onMainValveNudge} onMockDataSourceChange={onMockDataSourceChange} onMockSensorStatusChange={onMockSensorStatusChange} onTare={onTare} />
          <input
            className="h-13 w-60 border border-base-400 bg-base px-2 py-0 font-mono text-4xl leading-none font-bold tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current read-only:cursor-default"
            type="text"
            aria-label="Sequence timer"
            readOnly={sequenceIsRunning || (isDaqConnected && (isDaqSequenceRunning || !daqSequence || isDaqCommandPending))}
            value={displayedTimer}
            onChange={(event) => {
              setTimerInput(event.target.value);
              setIsTimerInputDirty(true);
            }}
            onBlur={commitTimerInput}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.currentTarget.blur();
              }
            }}
          />
        </div>
        <div className="flex items-center gap-2">
          <button
            className="flex size-12 items-center justify-center border border-base-400 transition-colors hover:bg-base-200 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
            type="button"
            aria-label={showPauseIcon ? "PAUSE" : "STOP"}
            title={showPauseIcon ? "Pause the sequence timer" : "Stop the sequence timer"}
            disabled={isDaqCommandPending}
            onClick={stopCountdown}
          >
            {showPauseIcon
              ? <Pause className="size-6" data-testid="pause-icon" aria-hidden="true" />
              : <RotateCcw className="size-6" data-testid="reset-icon" aria-hidden="true" />}
          </button>
          <button
            className={`flex size-12 items-center justify-center border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current ${
              isSequenceSelectorOpen
                ? "border-base-400 bg-cyan-400/20 dark:bg-cyan-300/15"
                : "border-base-400 hover:bg-base-200"
            }`}
            type="button"
            aria-label={isSequenceSelectorOpen ? "Close sequence selector" : "Open sequence selector"}
            aria-controls="sequence-selector"
            aria-expanded={isSequenceSelectorOpen}
            title={isSequenceSelectorOpen ? "Close sequence selector" : "Select a fire sequence"}
            disabled={!isDaqConnected || isDaqCommandPending}
            onClick={toggleSequenceSelector}
          >
              <span className="flex flex-col gap-1.5" aria-hidden="true">
              <span className="h-0.5 w-5 bg-current" />
              <span className="h-0.5 w-5 bg-current" />
              <span className="h-0.5 w-5 bg-current" />
            </span>
          </button>
        </div>
      </header>

      {isSequenceSelectorOpen ? (
        <div id="sequence-selector" className="flex min-h-0 flex-1 flex-col" role="region" aria-label="Select fire sequence">
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-base-300 px-4 py-3">
            <p className="min-w-0 truncate text-lg font-semibold" aria-live="polite">
              Selected sequence:{" "}
              {selectedSequence
                ? sequenceList.find(({ filename }) => filename === selectedSequence)?.name || selectedSequence
                : "None"}
            </p>
              <button
              className="min-h-12 shrink-0 border border-base-400 px-4 py-2 text-lg font-semibold transition-colors hover:bg-base-200 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
              type="button"
              disabled={!selectedSequence || isSequenceListLoading || isDaqCommandPending}
              onClick={() => void confirmSequenceSelection()}
            >
              Confirm sequence
            </button>
          </div>
          <div className="themed-scrollbar min-h-0 flex-1 overflow-y-auto p-2" aria-live="polite">
            {isSequenceListLoading && (
              <div className="flex items-center justify-center gap-2 p-6 text-lg text-base-500" role="status">
                <LoaderCircle className="size-5 animate-spin" aria-hidden="true" />
                Loading sequences…
              </div>
            )}
            {sequenceListError && (
              <p className="p-4 text-lg text-red-700 dark:text-red-300" role="alert">
                Unable to load sequences: {sequenceListError}
              </p>
            )}
            {!isSequenceListLoading && !sequenceListError && sequenceList.length === 0 && (
              <p className="p-4 text-lg text-base-500">No sequences available.</p>
            )}
            {!isSequenceListLoading && sequenceList.map((sequenceOption) => (
              <button
                key={sequenceOption.filename}
                className={`mb-1 flex min-h-12 w-full flex-col border px-3 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-current ${
                  selectedSequence === sequenceOption.filename
                    ? "border-base-300 bg-cyan-400/20 dark:bg-cyan-300/15"
                    : "border-base-300 hover:bg-base-200"
                }`}
                type="button"
                aria-pressed={selectedSequence === sequenceOption.filename}
                aria-label={sequenceOption.name && sequenceOption.name !== sequenceOption.filename
                  ? `${sequenceOption.name} ${sequenceOption.filename}`
                  : sequenceOption.filename}
                onClick={() => setSelectedSequence(sequenceOption.filename)}
              >
                <span className="text-lg font-semibold">{sequenceOption.name || sequenceOption.filename}</span>
                {sequenceOption.name && sequenceOption.name !== sequenceOption.filename && (
                  <span className="text-[1rem] text-base-500">{sequenceOption.filename}</span>
                )}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {isDaqConnected && (
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-base-300 px-4 py-2">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <span
                  className="max-w-48 min-w-0 truncate text-[1rem] font-semibold"
                  title={activeSequenceDisplayName}
                >
                  {activeSequenceDisplayName}
                </span>
                <span className="h-5 w-px shrink-0 bg-base-300" aria-hidden="true" />
                <label className="flex shrink-0 items-center gap-2 text-[1rem] font-semibold">
                  Enable FIRE
                  <Toggle checked={isFireEnabled} label="Enable FIRE" onChange={setIsFireEnabled} />
                </label>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  className={`min-h-12 border-2 px-3 py-1.5 text-lg font-black tracking-wide text-white transition-colors disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current ${
                    daqFireRunning
                      ? "border-emerald-700 bg-emerald-600 hover:bg-emerald-700"
                      : "border-red-700 bg-red-700 hover:bg-red-800"
                  }`}
                  type="button"
                  title="Start or restart the fire sequence from T=0"
                  disabled={!isFireEnabled || daqFireRunning || !daqSequence || isDaqCommandPending}
                  onClick={fire}
                >
                  FIRE
                </button>
              </div>
            </div>
          )}
          <label className="flex shrink-0 items-center justify-between border-b border-base-300 px-4 py-2 text-[1rem] font-semibold">
            Follow active step
            <Toggle
              checked={isAutoFollowEnabled}
              label="Follow active step"
              onChange={setIsAutoFollowEnabled}
            />
          </label>
          <div
            ref={listRef}
            className="themed-scrollbar relative min-h-0 flex-1 overflow-y-auto"
            tabIndex={0}
            onScroll={disableAutoFollowOnManualScroll}
            onWheel={disableAutoFollow}
            onTouchMove={disableAutoFollow}
            onPointerDown={(event) => {
              if (event.target === event.currentTarget) {
                disableAutoFollow();
              }
            }}
            onKeyDown={(event) => {
              if (["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End", " "].includes(event.key)) {
                disableAutoFollow();
              }
            }}
          >
            {isDaqConnected && !daqSequence && (
              <p className="p-4 text-lg text-base-500" role="status">Loading DAQ sequence…</p>
            )}
            {sequenceSteps.map((step, index) => (
              <Step
                key={`${step.name}-${step.start_s}`}
                action={describeSequenceActions(step.actions, sequenceReferenceSeconds ?? 0, isActuatorNormallyOpen)}
                active={index === activeStepIndex}
                disabled={isDaqConnected && isDaqCommandPending}
                elementRef={(element) => {
                  stepRefs.current[index] = element;
                }}
                name={step.name}
                startTime={formatSequenceTime(daqSecondsToGuiCentiseconds(
                  step.start_s,
                  sequenceReferenceSeconds ?? 0,
                ))}
                onJump={() => jumpToStep(step)}
              />
            ))}
          </div>
        </div>
      )}

      <footer className="shrink-0 border-t border-base-300 p-4">{abortControl}</footer>
    </section>
  );
}