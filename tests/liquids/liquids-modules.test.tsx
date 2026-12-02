import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { createInitialDaqState } from "@/hooks/SSE/sseLiquids";
import { DaqBackendStatus } from "@/components/liquids/DaqBackendStatus";
import { MainValveTrim } from "@/components/liquids/MainValveTrim";
import { Readings } from "@/components/liquids/Readings";
import { ValveControl } from "@/components/liquids/pid/grid-items/ValveControl";
import { RollingChart } from "@/components/widgets/RollingChart";
import { ReadingStatus } from "@/components/liquids/pid/readingStatus";
import { MassFlowUnits, massFlowHandler } from "@/utils/units/units";
import { formatSignificantFigures } from "@/utils/units/significantFigures";

const status = {
  ok: true,
  sequence_active: false,
  sequence_name: null,
  sequence_step: null,
  sequence_state: null,
  server_time: 0,
  stale: false,
  stream_hz: 20,
  using_mock: false,
  data_age_s: 0.1,
};

describe("Liquids Dashboard modules", () => {
  it("formats readings with precision based on their displayed magnitude", () => {
    expect(formatSignificantFigures(3.456)).toBe("3.46");
    expect(formatSignificantFigures(12.345)).toBe("12.3");
    expect(formatSignificantFigures(123.45)).toBe("123");
  });

  it("RQ.NLFS.00012, RQ.NLFS.00040, RQ.NLFS.00013: manages and reports the LQD-DAQ connection", () => {
    const onConnect = vi.fn();
    const onDisconnect = vi.fn();
    let draftUrl = "http://daq.local";
    const onDraftUrlChange = vi.fn((url: string) => { draftUrl = url; });
    const { rerender } = render(
      <DaqBackendStatus
        baseUrl="http://daq.local"
        connectionFailed={false}
        draftUrl={draftUrl}
        isConnected={false}
        onDraftUrlChange={onDraftUrlChange}
        onConnect={onConnect}
        onDisconnect={onDisconnect}
        status={null}
        daqState={null}
        logger={null}
      />,
    );

    expect(screen.getByRole("region", { name: "DAQ API connection" })).toBeVisible();
    expect(screen.getByText("Disconnected")).toBeVisible();
    fireEvent.change(screen.getByLabelText("DAQ URL"), { target: { value: " http://daq.example/ " } });
    rerender(
      <DaqBackendStatus
        baseUrl="http://daq.local"
        connectionFailed={false}
        draftUrl={draftUrl}
        isConnected={false}
        onDraftUrlChange={onDraftUrlChange}
        onConnect={onConnect}
        onDisconnect={onDisconnect}
        status={null}
        daqState={null}
        logger={null}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    expect(onConnect).toHaveBeenCalledWith("http://daq.example/");

    render(
      <DaqBackendStatus
        baseUrl="http://daq.example"
        connectionFailed={false}
        draftUrl="http://daq.example"
        isConnected
        onDraftUrlChange={onDraftUrlChange}
        onConnect={onConnect}
        onDisconnect={onDisconnect}
        status={status}
        daqState={{
          ...createInitialDaqState(),
          backlog: { device: 3, ljm: 0 },
          sensors: { ign_sense: { readout: 0.4, type: "voltage", status: "NOMINAL", label: "safe_with_ematch" } },
          derived: { total_impulse_lbf_s: 10, lox_boiling_advisory: true },
        }}
        logger={{ recording: true, path: "data/hotfire_1.csv", rows_written: 5, rows_dropped: 2, buffer_depth: 0, error: null }}
      />,
    );
    expect(screen.getByText("Connected")).toBeVisible();
    expect(screen.getByText("20.0 Hz")).toBeVisible();
    expect(screen.getByText("Live")).toBeVisible();
    expect(screen.getByText("3 / 0")).toBeVisible();
    expect(screen.getByText("0.40 V (safe_with_ematch)")).toBeVisible();
    expect(screen.getByText("44.5 N·s")).toBeVisible();
    expect(screen.queryByText("LOX boiling")).toBeNull();
    expect(screen.getByText("hotfire_1.csv (2 rows dropped)")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(onDisconnect).toHaveBeenCalledOnce();
  });

  it("nudges a main toward open or closed and shows its photogate", () => {
    const onNudge = vi.fn();
    const valves = {
      lox_main: { status: "closed", moving: false, position: "closed" as const },
      fuel_main: { status: "closed", moving: false, position: "open" as const },
    };
    const { rerender } = render(<MainValveTrim enabled valves={valves} onNudge={onNudge} />);

    expect(screen.getByText("● on flag")).toBeVisible();
    expect(screen.getByText("○ off flag")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Trim Fuel toward closed" }));
    expect(onNudge).toHaveBeenCalledWith("fuel_main", "close", 5);

    fireEvent.change(screen.getByLabelText("Steps"), { target: { value: "20" } });
    fireEvent.click(screen.getByRole("button", { name: "Trim LOx toward open" }));
    expect(onNudge).toHaveBeenLastCalledWith("lox_main", "open", 20);

    fireEvent.change(screen.getByLabelText("Steps"), { target: { value: "99" } });
    expect(screen.getByRole("button", { name: "Trim LOx toward open" })).toBeDisabled();

    rerender(<MainValveTrim enabled={false} valves={valves} onNudge={onNudge} />);
    expect(screen.getByRole("button", { name: "Trim Fuel toward closed" })).toBeDisabled();
  });

  it("starts and stops a CSV recording from the DAQ panel", () => {
    const onToggleRecording = vi.fn();
    const logger = { recording: false, path: null, rows_written: 0, rows_dropped: 0, buffer_depth: 0, error: null };
    const panel = (recording: boolean) => (
      <DaqBackendStatus
        baseUrl="http://daq.example"
        connectionFailed={false}
        isConnected
        onConnect={vi.fn()}
        onDisconnect={vi.fn()}
        onToggleRecording={onToggleRecording}
        status={status}
        daqState={createInitialDaqState()}
        logger={{ ...logger, recording, path: recording ? "data/manual_1.csv" : null }}
      />
    );

    const { rerender } = render(panel(false));
    fireEvent.click(screen.getByRole("button", { name: "Start recording" }));
    rerender(panel(true));
    fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
    expect(onToggleRecording).toHaveBeenCalledTimes(2);
  });

  it("RQ.NLFS.00004, RQ.NLFS.00005, RQ.NLFS.00006: exposes valve output state and status-colored readings", () => {
    const onToggle = vi.fn();
    render(<ValveControl label="LOx Main" open={false} onToggle={onToggle} />);
    const valve = screen.getByRole("button", { name: /LOx Main/i });
    expect(valve).toHaveAttribute("aria-pressed", "false");
    expect(valve).toHaveAttribute("title", "LOx Main: closed");
    fireEvent.click(valve);
    expect(onToggle).toHaveBeenCalledOnce();

    const { rerender: rerenderValve } = render(<ValveControl label="Fuel Main" open={true} offFlag onToggle={vi.fn()} />);
    const offFlagValve = screen.getByRole("button", { name: /Fuel Main/i });
    expect(offFlagValve).toHaveClass("ring-orange-500");
    expect(offFlagValve).toHaveAttribute("title", "Fuel Main: open (off its photogate: trim it closed)");
    rerenderValve(<ValveControl label="Fuel Main" open={false} onToggle={vi.fn()} />);
    expect(screen.getByRole("button", { name: /Fuel Main/i })).not.toHaveClass("ring-orange-500");

    massFlowHandler.systemUnits = MassFlowUnits.KILOGRAMS_PER_SECOND;
    const { rerender } = render(
      <Readings
        chamberPressurePa={1000}
        chamberPressureStatus={ReadingStatus.WARNING}
        fuelPressurePa={2000}
        fuelPressureStatus={ReadingStatus.NOMINAL}
        inletTemperatureC={-20}
        inletTemperatureStatus={ReadingStatus.CAUTION}
        loxPressurePa={3000}
        loxPressureStatus={ReadingStatus.NOMINAL}
        loxMassFlowRateGramsPerSecond={300}
        loxMassFlowRateStatus={ReadingStatus.NOMINAL}
        fuelMassFlowRateGramsPerSecond={500}
        fuelMassFlowRateStatus={ReadingStatus.NOMINAL}
        mixtureRatio={0.6}
        mixtureRatioStatus={ReadingStatus.NOMINAL}
        thrustNewtons={1234}
        thrustStatus={ReadingStatus.NOMINAL}
      />,
    );
    expect(screen.getByRole("region", { name: "Primary sensor readings" })).toBeVisible();
    expect(screen.getByLabelText("Inlet T reading")).toHaveTextContent("-20.0 C");
    expect(screen.getByLabelText("LOx P reading")).toHaveTextContent("0.44 psi");
    expect(screen.getByLabelText("Fuel P reading")).toHaveTextContent("0.29 psi");
    expect(screen.getByLabelText("Chamber P reading")).toHaveTextContent("0.15 psi");
    expect(screen.getByLabelText("Thrust reading")).toHaveTextContent("1234 N");
    expect(screen.getByLabelText("MFR LOx reading")).toHaveTextContent("0.30 kg/s");
    expect(screen.getByLabelText("MFR Fuel reading")).toHaveTextContent("0.50 kg/s");
    expect(screen.getByLabelText("Mixture Ratio reading")).toHaveTextContent("0.60 O/F");
    expect(screen.getByRole("region", { name: "Primary sensor readings" })).not.toHaveTextContent(/NOMINAL|WARNING|CAUTION/);
    expect(screen.getByLabelText("Chamber P reading").querySelector("dd")).toHaveClass("text-red-600");
    expect(screen.getByLabelText("Inlet T reading").querySelector("dd")).toHaveClass("text-orange-600");

    rerender(
      <Readings
        chamberPressurePa={1000}
        chamberPressureStatus={ReadingStatus.WARNING}
        fuelPressurePa={2000}
        fuelPressureStatus={ReadingStatus.NOMINAL}
        inletTemperatureC={-20}
        inletTemperatureStatus={ReadingStatus.CAUTION}
        loxPressurePa={3000}
        loxPressureStatus={ReadingStatus.NOMINAL}
        loxMassFlowRateGramsPerSecond={12_300}
        loxMassFlowRateStatus={ReadingStatus.NOMINAL}
        fuelMassFlowRateGramsPerSecond={123_000}
        fuelMassFlowRateStatus={ReadingStatus.NOMINAL}
        mixtureRatio={0.6}
        mixtureRatioStatus={ReadingStatus.NOMINAL}
        thrustNewtons={1234}
        thrustStatus={ReadingStatus.NOMINAL}
      />,
    );
    expect(screen.getByLabelText("MFR LOx reading")).toHaveTextContent("12.3 kg/s");
    expect(screen.getByLabelText("MFR Fuel reading")).toHaveTextContent("123 kg/s");
  });

  it("RQ.NLFS.00014, RQ.NLFS.00042, RQ.NLFS.00043, RQ.NLFS.00044: renders the three required rolling charts", () => {
    render(
      <>
        <RollingChart value={1} active title="Chamber Pressure" ariaLabel="Rolling chamber pressure chart" formatValue={String} />
        <RollingChart value={2} active title="Thrust" ariaLabel="Rolling thrust chart" formatValue={String} />
        <RollingChart value={3} active title="LOx Tank Pressure" ariaLabel="Rolling LOx tank pressure chart" formatValue={String} />
      </>,
    );

    expect(screen.getByRole("region", { name: "Rolling chamber pressure chart" })).toBeVisible();
    expect(screen.getByRole("region", { name: "Rolling thrust chart" })).toBeVisible();
    expect(screen.getByRole("region", { name: "Rolling LOx tank pressure chart" })).toBeVisible();
  });

  it("RQ.NLFS.00010 and RQ.NLFS.00011: gives immediate moving feedback and disables a moving valve", () => {
    const onToggle = vi.fn();
    render(<ValveControl label="LOx Purge" moving open onToggle={onToggle} />);
    const valve = screen.getByRole("button", { name: /LOx Purge/i });
    expect(valve).toBeDisabled();
    expect(valve).toHaveAttribute("title", "LOx Purge: moving");
    expect(valve).toHaveAttribute("aria-pressed", "true");
  });

  it("animates connected main-valve opening and closing directions", () => {
    const onToggle = vi.fn();
    const { rerender } = render(
      <ValveControl label="LOx Main" moving open movementDirection="opening" onToggle={onToggle} />,
    );
    const valve = screen.getByRole("button", { name: /LOx Main/i });

    expect(valve).toBeDisabled();
    expect(valve).toHaveClass("border-yellow-400");
    expect(valve).not.toHaveClass("transition");
    expect(valve.querySelector('[aria-hidden="true"]')).toHaveClass("valve-opening-fill", "text-zinc-950");

    rerender(
      <ValveControl label="LOx Main" moving={false} open={false} movementDirection="closing" onToggle={onToggle} />,
    );
    expect(valve).toHaveClass("border-yellow-400");
    expect(valve.querySelector('[aria-hidden="true"]')).toHaveClass("valve-closing-fill", "text-white");
  });
});
