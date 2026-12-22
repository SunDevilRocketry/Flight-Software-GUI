import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CasPane } from "@/components/liquids/CasPane";
import { DaqBackendStatus } from "@/components/liquids/DaqBackendStatus";
import { useDaqBackend } from "@/hooks/liquids/useDaqBackend";
import { ValveId } from "@/hooks/liquids/useMockEngine";
import { alertQueue, clearAlerts } from "@/utils/liquids/alert";
import type { DaqStatus } from "@/utils/liquids/daqApi";

const { getSequence, getStatus, postActuator, postSequenceSelect, abort, subscribeToLiquidsSse } = vi.hoisted(() => ({
  getSequence: vi.fn(),
  getStatus: vi.fn(),
  postActuator: vi.fn(),
  postSequenceSelect: vi.fn(),
  abort: vi.fn(() => Promise.resolve()),
  subscribeToLiquidsSse: vi.fn((
    _baseUrl: string,
    listener: { onSequenceChanged?: (filename: string) => void },
  ) => {
    listener.onSequenceChanged?.("default_sequence");
    return vi.fn();
  }),
}));

vi.mock("@/utils/liquids/daqApi", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/utils/liquids/daqApi")>(),
  daqApi: {
    abort,
    getLogger: vi.fn(() => Promise.resolve({ data: null })),
    getSequence,
    selectSequence: postSequenceSelect,
    getStatus,
    postActuator,
  },
}));

vi.mock("@/hooks/SSE/sseLiquids", () => ({
  createInitialDaqState: () => ({
    timestamp: 0,
    receivedAtMs: 0,
    streaming: false,
    isStale: false,
    sequence: { active: false, name: null, elapsed_s: null, state: null },
    sensors: {},
    valves: {},
    derived: {},
  }),
  subscribeToLiquidsSse,
}));

const healthyStatus: DaqStatus = {
  data_age_s: 0.1,
  ok: true,
  sequence_active: false,
  sequence_name: null,
  sequence_step: null,
  sequence_state: null,
  server_time: 0,
  stale: false,
  stream_hz: 20,
  using_mock: false,
};

const staleStatus: DaqStatus = {
  ...healthyStatus,
  data_age_s: 5.2,
  stale: true,
};

beforeEach(() => {
  clearAlerts();
  getStatus.mockReset();
  getSequence.mockReset().mockResolvedValue({
    data: { steps: [{ name: "Ignition", actions: [[0, "ignition_fire", 1]] }] },
  });
  postSequenceSelect.mockReset().mockResolvedValue({
    data: { ok: true, filename: "short_fire" },
  });
  postActuator.mockReset();
  abort.mockClear();
  subscribeToLiquidsSse.mockClear();
});

describe("Liquids Dashboard hazard mitigation", () => {
  it("FC.NLFS.LD.2, FC.NLFS.LQDDAQ.2: indicates when telemetry exceeds its allowed age", async () => {
    getStatus.mockResolvedValue({ data: staleStatus });
    render(<CasPane />);
    const { result } = renderHook(() => useDaqBackend());

    act(() => result.current.connect("http://daq.local"));

    await waitFor(() => expect(screen.getByText("DAQ telemetry stale")).toBeVisible());
    await waitFor(() => expect(result.current.sequenceDefinition?.steps[0].start_s).toBe(0));
    expect(getSequence).toHaveBeenCalledWith("http://daq.local");
    expect(screen.getByText("Latest telemetry is 5.20 s old.")).toBeVisible();
    expect(alertQueue.isEmpty()).toBe(true);
  });

  it("FC.NLFS.LD.2, FC.NLFS.LQDDAQ.1: shows an abort recommendation after an HTTP 500 data failure", async () => {
    getStatus.mockRejectedValue({ response: { status: 500 } });
    render(<CasPane />);
    const { result } = renderHook(() => useDaqBackend());

    act(() => result.current.connect("http://daq.local"));

    await waitFor(() => expect(screen.getByText("DAQ backend unavailable")).toBeVisible());
    expect(screen.getByText(/ABORT/i)).toBeVisible();
  });

  it("FC.NLFS.LD.2, FC.NLFS.LQDDAQ.2: displays the API as disconnected after connection loss", () => {
    render(
      <DaqBackendStatus
        baseUrl="http://daq.local"
        connectionFailed
        isConnected={false}
        onConnect={vi.fn()}
        onDisconnect={vi.fn()}
        status={null}
        daqState={null}
        logger={null}
      />,
    );

    expect(screen.getByText("Disconnected")).toBeVisible();
  });

  it("FC.NLFS.LD.3: recommends a manual abort when a LabJack control command fails", async () => {
    getStatus.mockResolvedValue({ data: healthyStatus });
    postActuator.mockRejectedValue({ response: { status: 500 } });
    render(<CasPane />);
    const { result } = renderHook(() => useDaqBackend());

    act(() => result.current.connect("http://daq.local"));
    await act(async () => {
      await result.current.actuateValve(ValveId.LoxMain, true);
    });

    await waitFor(() => expect(screen.getByText("Actuator command failed")).toBeVisible());
    expect(screen.getByText(/ABORT/i)).toBeVisible();
  });

  it("reloads the active sequence when the DAQ announces a sequence change", async () => {
    getStatus.mockResolvedValue({ data: healthyStatus });
    getSequence
      .mockResolvedValueOnce({
        data: { steps: [{ name: "Old ignition", actions: [[0, "ignition_fire", 1]] }] },
      })
      .mockResolvedValueOnce({
        data: { steps: [{ name: "Short ignition", actions: [[0, "ignition_fire", 1]] }] },
      });
    const { result } = renderHook(() => useDaqBackend());

    act(() => result.current.connect("http://daq.local"));
    await waitFor(() => expect(result.current.sequenceDefinition?.steps[0].name).toBe("Old ignition"));

    await act(async () => {
      await result.current.selectSequence("short_fire");
    });
    expect(postSequenceSelect).toHaveBeenCalledWith("http://daq.local", "short_fire");
    expect(getSequence).toHaveBeenCalledOnce();
    expect(result.current.activeSequenceFilename).toBe("default_sequence");

    const listener = subscribeToLiquidsSse.mock.calls[0]?.[1];
    act(() => listener?.onSequenceChanged?.("short_fire"));

    await waitFor(() => expect(result.current.sequenceDefinition?.steps[0].name).toBe("Short ignition"));
    expect(result.current.activeSequenceFilename).toBe("short_fire");
    expect(getSequence).toHaveBeenCalledTimes(2);
  });
});
