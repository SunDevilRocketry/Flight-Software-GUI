import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Sequence } from "@/components/liquids/sequence/Sequence";
import { AlertPriority, alertQueue, clearAlerts } from "@/utils/liquids/alert";
import { daqApi } from "@/utils/liquids/daqApi";
import {
  actuatorNameToDisplayName,
  daqSecondsToGuiCentiseconds,
  describeSequenceActions,
  getSequenceReferenceSeconds,
  guiCentisecondsToDaqSeconds,
  isSequenceInPostRecord,
  parseDaqSequenceDefinition,
} from "@/utils/liquids/sequence";

const scrollToDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTo");

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  if (scrollToDescriptor) {
    Object.defineProperty(HTMLElement.prototype, "scrollTo", scrollToDescriptor);
  } else {
    delete (HTMLElement.prototype as Partial<HTMLElement>).scrollTo;
  }
});

describe("DAQ sequence utilities", () => {
  it("derives step starts and places T+0 at the second main valve opening", () => {
    const sequence = parseDaqSequenceDefinition({
      steps: [
        { name: "Ignition", start_s: 99, actions: [[25, "ignition_fire", 1]] },
        {
          name: "Open main",
          start_s: 99,
          actions: [
            [26.2, "fuel_main", 1],
            [26, "lox_main", 1],
            [30, "lox_main", 0],
            [31, "fuel_main", 0],
          ],
        },
      ],
    });

    expect(sequence.steps.map(({ start_s }) => start_s)).toEqual([25, 26]);
    expect(getSequenceReferenceSeconds(sequence)).toBe(26.2);
    expect(daqSecondsToGuiCentiseconds(27, 26.2)).toBe(80);
  });

  it("uses the first step as T+0 when the two-main-valve cycle is incomplete", () => {
    const sequence = parseDaqSequenceDefinition({
      steps: [
        { name: "LOx main", actions: [[5, "lox_main", 1]] },
        { name: "Ignition", actions: [[10, "ignition_fire", 1]] },
      ],
    });
    const mainValvesNeverClose = parseDaqSequenceDefinition({
      steps: [
        { name: "LOx main", actions: [[5, "lox_main", 1]] },
        { name: "Fuel main", actions: [[6, "fuel_main", 1]] },
      ],
    });

    expect(getSequenceReferenceSeconds(sequence)).toBe(5);
    expect(getSequenceReferenceSeconds(mainValvesNeverClose)).toBe(5);
  });

  it("converts GUI time back to DAQ time", () => {
    expect(guiCentisecondsToDaqSeconds(125, 25)).toBe(26.25);
  });

  it("preserves and measures post-record time after the last instruction", () => {
    const sequence = parseDaqSequenceDefinition({
      post_record_seconds: 3,
      steps: [
        { name: "Ignition", actions: [[1, "ignition_fire", 1]] },
        { name: "Final instruction", actions: [[10, "lox_purge", 0]] },
      ],
    });

    expect(sequence.post_record_seconds).toBe(3);
    expect(isSequenceInPostRecord(sequence, 9.99)).toBe(false);
    expect(isSequenceInPostRecord(sequence, 10)).toBe(true);
    expect(isSequenceInPostRecord(sequence, 12.99)).toBe(true);
    expect(isSequenceInPostRecord(sequence, 13)).toBe(false);
  });

  it("uses dashboard names when describing DAQ actions", () => {
    expect(actuatorNameToDisplayName("tank_depress")).toBe("Tank Vent");
    expect(describeSequenceActions([
      [0, "tank_depress", 1],
      [1, "ignition_arm", 1],
      [2, "ignition_fire", 0],
    ], 0)).toBe("T+00:00.00 OPEN Tank Vent\nT+00:01.00 ARM Igniter\nT+00:02.00 IGNITION OFF");
  });

  it("labels normally-open valves by how they move", () => {
    const normallyOpen = (id: string) => id === "tank_depress";
    expect(describeSequenceActions([
      [0, "tank_depress", 1],
      [1, "tank_depress", 0],
      [2, "lox_press", 1],
    ], 0, normallyOpen)).toBe("T+00:00.00 CLOSE Tank Vent\nT+00:01.00 OPEN Tank Vent\nT+00:02.00 OPEN LOx Pressurization Valve");
  });

  it("rejects malformed sequences", () => {
    expect(() => parseDaqSequenceDefinition({ steps: [] })).toThrow("contains no steps");
  });
});

describe("live sequence display", () => {
  it("loads and selects a fire sequence from the selector panel", async () => {
    const sequences = [
      { filename: "fire-v2", name: "Fire Test V2" },
      { filename: "fire-default", name: null },
    ];
    vi.spyOn(daqApi, "getSequenceList").mockResolvedValue({
      data: { sequences },
    } as Awaited<ReturnType<typeof daqApi.getSequenceList>>);
    const onDaqSequenceSelect = vi.fn(() => Promise.resolve());
    const props = {
      abortControl: <button type="button">ABORT</button>,
      daqSequence: null,
      daqFireState: "idle" as const,
      onDaqFire: () => Promise.resolve(),
      daqSequenceReceivedAtMs: 0,
      daqSequenceTimeSeconds: null,
      isDaqConnected: true,
      isDaqSequenceRunning: false,
      mockDataEnabled: false,
      onDaqSequenceSelect,
      onDaqSequenceToggle: () => Promise.resolve(),
      onDaqSequenceSeekTime: () => Promise.resolve(),
      onDaqSequenceSeekStep: () => Promise.resolve(),
      onMockDataSourceChange: () => undefined,
      onMockSensorStatusChange: () => undefined,
      onSequenceJump: () => undefined,
      onSequenceStateChange: () => undefined,
      stopSignal: 0,
    };

    render(<Sequence {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Open sequence selector" }));

    expect(screen.getByRole("button", { name: "Close sequence selector" }))
      .toHaveClass("bg-cyan-400/20");
    expect(screen.getByRole("button", { name: "Confirm sequence" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "FIRE" })).not.toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "Enable FIRE" })).not.toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "Follow active step" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "STOP" })).toBeVisible();
    expect(screen.getByRole("button", { name: "ABORT" })).toBeVisible();
    expect(await screen.findByRole("button", { name: "Fire Test V2 fire-v2" })).toBeVisible();
    expect(screen.getByRole("button", { name: "fire-default" })).toBeVisible();
    const selectedOption = screen.getByRole("button", { name: "Fire Test V2 fire-v2" });
    fireEvent.click(selectedOption);
    expect(selectedOption).toHaveAttribute("aria-pressed", "true");
    expect(selectedOption).toHaveClass("bg-cyan-400/20");
    expect(screen.getByRole("button", { name: "Confirm sequence" })).toBeEnabled();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirm sequence" }));
      await Promise.resolve();
    });

    expect(onDaqSequenceSelect).toHaveBeenCalledWith("fire-v2");
    expect(screen.queryByRole("region", { name: "Select fire sequence" })).not.toBeInTheDocument();
  });

  it("can close the selector from its menu button while the sequence list is loading", () => {
    vi.spyOn(daqApi, "getSequenceList").mockReturnValue(new Promise(() => {}));
    const props = {
      abortControl: <button type="button">ABORT</button>,
      daqSequence: null,
      daqFireState: "idle" as const,
      onDaqFire: () => Promise.resolve(),
      daqSequenceReceivedAtMs: 0,
      daqSequenceTimeSeconds: null,
      isDaqConnected: true,
      isDaqSequenceRunning: false,
      mockDataEnabled: false,
      onDaqSequenceSelect: () => Promise.resolve(),
      onDaqSequenceToggle: () => Promise.resolve(),
      onDaqSequenceSeekTime: () => Promise.resolve(),
      onDaqSequenceSeekStep: () => Promise.resolve(),
      onMockDataSourceChange: () => undefined,
      onMockSensorStatusChange: () => undefined,
      onSequenceJump: () => undefined,
      onSequenceStateChange: () => undefined,
      stopSignal: 0,
    };

    render(<Sequence {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Open sequence selector" }));
    expect(screen.getByRole("status")).toHaveTextContent("Loading sequences");

    fireEvent.click(screen.getByRole("button", { name: "Close sequence selector" }));
    expect(screen.queryByRole("region", { name: "Select fire sequence" })).not.toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Follow active step" })).toBeVisible();
  });

  it("raises a caution alert when the selected sequence change fails", async () => {
    clearAlerts();
    vi.spyOn(daqApi, "getSequenceList").mockResolvedValue({
      data: { sequences: [{ filename: "short_fire", name: "Short Fire" }] },
    } as Awaited<ReturnType<typeof daqApi.getSequenceList>>);
    const props = {
      abortControl: <button type="button">ABORT</button>,
      daqSequence: null,
      daqFireState: "idle" as const,
      onDaqFire: () => Promise.resolve(),
      daqSequenceReceivedAtMs: 0,
      daqSequenceTimeSeconds: null,
      isDaqConnected: true,
      isDaqSequenceRunning: false,
      mockDataEnabled: false,
      onDaqSequenceSelect: () => Promise.reject(new Error("Sequence change refused")),
      onDaqSequenceToggle: () => Promise.resolve(),
      onDaqSequenceSeekTime: () => Promise.resolve(),
      onDaqSequenceSeekStep: () => Promise.resolve(),
      onMockDataSourceChange: () => undefined,
      onMockSensorStatusChange: () => undefined,
      onSequenceJump: () => undefined,
      onSequenceStateChange: () => undefined,
      stopSignal: 0,
    };

    render(<Sequence {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Open sequence selector" }));
    fireEvent.click(await screen.findByRole("button", { name: "Short Fire short_fire" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirm sequence" }));
      await Promise.resolve();
    });

    expect(alertQueue.toArray().at(-1)?.priority).toBe(AlertPriority.CAUTION);
    clearAlerts();
  });

  it("shows sequence-relative step times and follows the DAQ stream timer", async () => {
    const sequence = parseDaqSequenceDefinition({
      steps: [
        { name: "Ignition", actions: [[25, "ignition_fire", 1]] },
        { name: "Open main valves", actions: [[26.2, "fuel_main", 1], [26, "lox_main", 1]] },
      ],
    });
    const onDaqSequenceSeekStep = vi.fn(() => Promise.resolve());

    const { rerender } = render(
      <Sequence
        abortControl={<button type="button">ABORT</button>}
        daqSequence={sequence}
        daqFireState="paused"
        onDaqFire={() => Promise.resolve()}
        daqSequenceReceivedAtMs={0}
        daqSequenceTimeSeconds={26.25}
        isDaqConnected
        isDaqSequenceRunning={false}
        mockDataEnabled={false}
        onDaqSequenceSelect={() => Promise.resolve()}
        onDaqSequenceToggle={() => Promise.resolve()}
        onDaqSequenceSeekTime={() => Promise.resolve()}
        onDaqSequenceSeekStep={onDaqSequenceSeekStep}
        onMockDataSourceChange={() => undefined}
        onMockSensorStatusChange={() => undefined}
        onSequenceJump={() => undefined}
        onSequenceStateChange={() => undefined}
        stopSignal={0}
      />,
    );

    expect(screen.getByRole("textbox", { name: "Sequence timer" })).toHaveValue("T+00:01.25");
    expect(screen.getByText((_, element) => (
      element?.textContent === "T+00:01.00 OPEN LOx Main Valve\nT+00:01.20 OPEN Fuel Main Valve"
    ))).toBeVisible();
    expect(screen.getAllByRole("button", { name: "Jump" })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "Jump" })[1]).toBeEnabled();
    await act(async () => {
      fireEvent.click(screen.getAllByRole("button", { name: "Jump" })[1]);
      await Promise.resolve();
    });
    expect(onDaqSequenceSeekStep).toHaveBeenCalledWith("Open main valves");
    expect(screen.getAllByText("T+00:01.00")).toHaveLength(1);

    rerender(
      <Sequence
        abortControl={<button type="button">ABORT</button>}
        daqSequence={sequence}
        daqFireState="paused"
        onDaqFire={() => Promise.resolve()}
        daqSequenceReceivedAtMs={0}
        daqSequenceTimeSeconds={27}
        isDaqConnected
        isDaqSequenceRunning={false}
        mockDataEnabled={false}
        onDaqSequenceSelect={() => Promise.resolve()}
        onDaqSequenceToggle={() => Promise.resolve()}
        onDaqSequenceSeekTime={() => Promise.resolve()}
        onDaqSequenceSeekStep={() => Promise.resolve()}
        onMockDataSourceChange={() => undefined}
        onMockSensorStatusChange={() => undefined}
        onSequenceJump={() => undefined}
        onSequenceStateChange={() => undefined}
        stopSignal={0}
      />,
    );

    expect(screen.getByRole("textbox", { name: "Sequence timer" })).toHaveValue("T+00:02.00");
  });

  it("keeps FIRE and STOP as separate actions", async () => {
    const onDaqSequenceToggle = vi.fn(() => Promise.resolve());
    const onDaqSequenceStop = vi.fn(() => Promise.resolve());
    const onDaqFire = vi.fn(() => Promise.resolve());
    const activeSequenceFilename = "really_long_sequence_name_for_truncation";
    const activeSequenceDisplayName = "Fire sequence display name that should truncate";
    vi.spyOn(daqApi, "getSequenceList").mockResolvedValue({
      data: { sequences: [{ filename: activeSequenceFilename, name: activeSequenceDisplayName }] },
    } as Awaited<ReturnType<typeof daqApi.getSequenceList>>);
    const props = {
      abortControl: <button type="button">ABORT</button>,
      daqSequence: parseDaqSequenceDefinition({ steps: [{ name: "Ignition", actions: [[1, "ignition_fire", 1]] }] }),
      activeSequenceFilename,
      daqSequenceReceivedAtMs: 0,
      daqSequenceTimeSeconds: null,
      isDaqConnected: true,
      isDaqSequenceRunning: false,
      mockDataEnabled: false,
      onDaqFire,
      onDaqSequenceSelect: () => Promise.resolve(),
      onDaqSequenceToggle,
      onDaqSequenceStop,
      onDaqSequenceSeekTime: () => Promise.resolve(),
      onDaqSequenceSeekStep: () => Promise.resolve(),
      onMockDataSourceChange: () => undefined,
      onMockSensorStatusChange: () => undefined,
      onSequenceJump: () => undefined,
      onSequenceStateChange: () => undefined,
      stopSignal: 0,
    };
    const { rerender } = render(<Sequence {...props} daqFireState="paused" />);

    expect(screen.getByRole("button", { name: "STOP" })).toBeEnabled();
    const fireToggle = screen.getByRole("switch", { name: "Enable FIRE" });
    expect(fireToggle).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("button", { name: "FIRE" })).toBeDisabled();
    fireEvent.click(fireToggle);
    expect(screen.getByRole("button", { name: "FIRE" })).toBeEnabled();
    const sequenceName = await screen.findByText(activeSequenceDisplayName);
    expect(sequenceName).toHaveClass("truncate");
    expect(sequenceName).toHaveAttribute("title", activeSequenceDisplayName);
    expect(onDaqSequenceToggle).not.toHaveBeenCalled();

    rerender(<Sequence {...props} daqFireState="running" isDaqSequenceRunning />);
    expect(screen.getByRole("button", { name: "FIRE" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "PAUSE" })).toBeEnabled();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "PAUSE" }));
      await Promise.resolve();
    });
    expect(onDaqSequenceStop).toHaveBeenCalledOnce();

    rerender(<Sequence {...props} daqFireState="running" isDaqSequenceRunning={false} />);
    expect(screen.getByRole("button", { name: "FIRE" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "STOP" })).toBeEnabled();

    rerender(<Sequence {...props} daqFireState="aborted" isDaqSequenceRunning />);
    expect(screen.getByRole("button", { name: "STOP" })).toBeEnabled();

    fireEvent.click(fireToggle);
    rerender(<Sequence {...props} daqFireState="idle" />);
    expect(screen.getByRole("button", { name: "STOP" })).toBeEnabled();
    const fireButton = screen.getByRole("button", { name: "FIRE" });
    expect(fireToggle).toHaveAttribute("aria-checked", "false");
    expect(fireButton).toBeDisabled();
    fireEvent.click(fireButton);
    expect(onDaqFire).not.toHaveBeenCalled();
    fireEvent.click(fireToggle);
    expect(fireToggle).toHaveAttribute("aria-checked", "true");
    expect(fireButton).toBeEnabled();
    await act(async () => {
      fireEvent.click(fireButton);
      await Promise.resolve();
    });
    expect(onDaqFire).toHaveBeenCalledOnce();
  });

  it("keeps the stop icon during the configured post-record interval", () => {
    const props = {
      abortControl: <button type="button">ABORT</button>,
      daqSequence: parseDaqSequenceDefinition({
        post_record_seconds: 3,
        steps: [{ name: "Final instruction", actions: [[10, "lox_purge", 0]] }],
      }),
      daqFireState: "running" as const,
      daqSequenceReceivedAtMs: 0,
      daqSequenceTimeSeconds: 9.99,
      isDaqConnected: true,
      isDaqSequenceRunning: true,
      mockDataEnabled: false,
      onDaqFire: () => Promise.resolve(),
      onDaqSequenceSelect: () => Promise.resolve(),
      onDaqSequenceToggle: () => Promise.resolve(),
      onDaqSequenceSeekTime: () => Promise.resolve(),
      onDaqSequenceSeekStep: () => Promise.resolve(),
      onMockDataSourceChange: () => undefined,
      onMockSensorStatusChange: () => undefined,
      onSequenceJump: () => undefined,
      onSequenceStateChange: () => undefined,
      stopSignal: 0,
    };
    const { rerender } = render(<Sequence {...props} />);

    expect(screen.getByRole("button", { name: "PAUSE" })).toBeInTheDocument();
    expect(screen.getByTestId("pause-icon")).toBeInTheDocument();
    rerender(<Sequence {...props} daqSequenceTimeSeconds={10} />);
    expect(screen.getByRole("button", { name: "STOP" })).toBeInTheDocument();
    expect(screen.getByTestId("reset-icon")).toBeInTheDocument();
    rerender(<Sequence {...props} daqSequenceTimeSeconds={12.99} />);
    expect(screen.getByRole("button", { name: "STOP" })).toBeInTheDocument();
    expect(screen.getByTestId("reset-icon")).toBeInTheDocument();
  });

  it("interpolates the live timer between SSE time samples", () => {
    vi.useFakeTimers();
    const props = {
      abortControl: <button type="button">ABORT</button>,
      daqSequence: null,
      daqFireState: "running" as const,
      onDaqFire: () => Promise.resolve(),
      daqSequenceReceivedAtMs: 0,
      daqSequenceTimeSeconds: 26.25,
      isDaqConnected: true,
      isDaqSequenceRunning: true,
      mockDataEnabled: false,
      onDaqSequenceToggle: () => Promise.resolve(),
      onDaqSequenceSelect: () => Promise.resolve(),
      onDaqSequenceSeekTime: () => Promise.resolve(),
      onDaqSequenceSeekStep: () => Promise.resolve(),
      onMockDataSourceChange: () => undefined,
      onMockSensorStatusChange: () => undefined,
      onSequenceJump: () => undefined,
      onSequenceStateChange: () => undefined,
      stopSignal: 0,
    };
    const { rerender } = render(<Sequence {...props} />);

    expect(screen.getByRole("textbox", { name: "Sequence timer" })).toHaveValue("T+00:26.25");
    act(() => vi.advanceTimersByTime(500));
    expect(screen.getByRole("textbox", { name: "Sequence timer" })).toHaveValue("T+00:26.75");

    rerender(<Sequence {...props} daqSequenceReceivedAtMs={500} daqSequenceTimeSeconds={26.75} />);
    expect(screen.getByRole("textbox", { name: "Sequence timer" })).toHaveValue("T+00:26.75");
    act(() => vi.advanceTimersByTime(250));
    expect(screen.getByRole("textbox", { name: "Sequence timer" })).toHaveValue("T+00:26.99");
  });

  it("posts timer edits in the DAQ timebase only while the DAQ timer is paused", async () => {
    const sequence = parseDaqSequenceDefinition({
      steps: [
        { name: "Ignition", actions: [[25, "ignition_fire", 1]] },
        { name: "Open main valves", actions: [[26, "lox_main", 1]] },
      ],
    });
    const onDaqSequenceSeekTime = vi.fn(() => Promise.resolve());
    const props = {
      abortControl: <button type="button">ABORT</button>,
      daqSequence: sequence,
      daqFireState: "paused" as const,
      onDaqFire: () => Promise.resolve(),
      daqSequenceReceivedAtMs: 0,
      daqSequenceTimeSeconds: 26,
      isDaqConnected: true,
      isDaqSequenceRunning: false,
      mockDataEnabled: false,
      onDaqSequenceToggle: () => Promise.resolve(),
      onDaqSequenceSelect: () => Promise.resolve(),
      onDaqSequenceSeekTime,
      onDaqSequenceSeekStep: () => Promise.resolve(),
      onMockDataSourceChange: () => undefined,
      onMockSensorStatusChange: () => undefined,
      onSequenceJump: () => undefined,
      onSequenceStateChange: () => undefined,
      stopSignal: 0,
    };
    const { rerender } = render(<Sequence {...props} />);
    const timer = screen.getByRole("textbox", { name: "Sequence timer" });

    expect(timer).not.toHaveAttribute("readonly");
    fireEvent.change(timer, { target: { value: "T+00:05.00" } });
    await act(async () => {
      fireEvent.blur(timer);
      await Promise.resolve();
    });
    expect(onDaqSequenceSeekTime).toHaveBeenCalledWith(30);

    rerender(<Sequence {...props} isDaqSequenceRunning />);
    expect(timer).toHaveAttribute("readonly");
  });
});
