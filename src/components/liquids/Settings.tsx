"use client";

import { useEffect, useRef, useState } from "react";
import { Settings as SettingsIcon, X } from "lucide-react";

import { ThemeToggle, Toggle } from "@/components/liquids/ThemeToggle";
import { MainValveTrim, type MainValveId, type NudgeDirection } from "@/components/liquids/MainValveTrim";
import { ReadingStatus } from "@/components/liquids/pid/readingStatus";
import type { DaqValveState } from "@/hooks/SSE/sseLiquids";
import { Alert, AlertPriority, areAlertAuralsMuted, setAlertAuralsMuted } from "@/utils/liquids/alert";
import {
  AltitudeUnits,
  ForceUnits,
  MassFlowUnits,
  PressureUnits,
  TemperatureUnits,
  altitudeHandler,
  forceHandler,
  massFlowHandler,
  pressureHandler,
  temperatureHandler,
} from "@/utils/units/units";

type SettingsCategory = "general" | "daq" | "units" | "mock";

interface StoredSettings {
  alertsMuted?: boolean;
  altitudeUnits?: AltitudeUnits;
  daqUrl?: string;
  darkMode?: boolean;
  forceUnits?: ForceUnits;
  massFlowUnits?: MassFlowUnits;
  mockSensorStatus?: ReadingStatus;
  mockDataEnabled?: boolean;
  pressureUnits?: PressureUnits;
  temperatureUnits?: TemperatureUnits;
}

const SETTINGS_STORAGE_KEY = "sdr-dashboard-settings-v1";
const noopDaqUrlChange = () => undefined;

const categories: { id: SettingsCategory; label: string }[] = [
  { id: "general", label: "General" },
  { id: "daq", label: "DAQ" },
  { id: "units", label: "Units" },
  { id: "mock", label: "Mock" },
];

interface SettingsProps {
  daqUrl?: string;
  onMockDataSourceChange: (enabled: boolean) => void;
  onMockSensorStatusChange: (status: ReadingStatus) => void;
  onDaqUrlChange?: (url: string) => void;
  onTare?: () => Promise<void>;
  mainValveTrimEnabled?: boolean;
  mainValveTrimValves?: Record<string, DaqValveState>;
  onMainValveNudge?: (name: MainValveId, direction: NudgeDirection, steps: number) => void;
}

interface UnitSelectProps {
  label: string;
  onChange: (value: number) => void;
  options: { label: string; value: number }[];
  value: number;
}

function UnitSelect({ label, onChange, options, value }: UnitSelectProps) {
  return (
    <label className="grid grid-cols-[1fr_10rem] items-center gap-4 border-b border-base-300 py-3 text-lg font-semibold last:border-b-0">
      {label}
      <select
        className="h-11 border border-base-400 bg-base px-2 text-lg font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    </label>
  );
}

/** Provides dashboard preferences, display-unit selection, and mock sensor controls.
 * @param props Settings properties and mock-status callback.
 * @returns The rendered settings control and dialog.
 */
export function Settings({ daqUrl = "http://localhost:8000", mainValveTrimEnabled = false, mainValveTrimValves = {}, onDaqUrlChange = noopDaqUrlChange, onMainValveNudge = () => {}, onMockDataSourceChange, onMockSensorStatusChange, onTare = () => Promise.resolve() }: SettingsProps) {
  const [isOptionsOpen, setIsOptionsOpen] = useState(false);
  const [activeCategory, setActiveCategory] = useState<SettingsCategory>("general");
  const [isAlertsMuted, setIsAlertsMuted] = useState(areAlertAuralsMuted);
  const [mockSensorStatus, setMockSensorStatus] = useState(ReadingStatus.NOMINAL);
  const [mockDataEnabled, setMockDataEnabled] = useState(false);
  const [unitSettingsVersion, setUnitSettingsVersion] = useState(0);
  const [darkMode, setDarkMode] = useState(false);
  const hasSavedThemePreferenceRef = useRef(false);

  useEffect(() => {
    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const applyTheme = (isDark: boolean) => {
      document.documentElement.classList.toggle("dark", isDark);
    };
    let savedSettings: StoredSettings = {};
    try {
      savedSettings = JSON.parse(window.localStorage.getItem(SETTINGS_STORAGE_KEY) ?? "{}") ?? {};
    } catch {
      // Corrupt saved entry -> default
    }
    const initialDarkMode = savedSettings.darkMode ?? mediaQuery.matches;

    hasSavedThemePreferenceRef.current = savedSettings.darkMode !== undefined;
    const savedMockSensorStatus = Object.values(ReadingStatus).includes(savedSettings.mockSensorStatus as ReadingStatus)
      ? savedSettings.mockSensorStatus as ReadingStatus
      : ReadingStatus.NOMINAL;
    pressureHandler.systemUnits = savedSettings.pressureUnits ?? pressureHandler.systemUnits;
    temperatureHandler.systemUnits = savedSettings.temperatureUnits ?? temperatureHandler.systemUnits;
    altitudeHandler.systemUnits = savedSettings.altitudeUnits ?? altitudeHandler.systemUnits;
    forceHandler.systemUnits = savedSettings.forceUnits ?? forceHandler.systemUnits;
    massFlowHandler.systemUnits = savedSettings.massFlowUnits ?? massFlowHandler.systemUnits;
    applyTheme(initialDarkMode);

    const settingsUpdate = window.setTimeout(() => {
      setDarkMode(initialDarkMode);
      setAlertAuralsMuted(savedSettings.alertsMuted ?? false);
      setIsAlertsMuted(savedSettings.alertsMuted ?? false);
      setMockSensorStatus(savedMockSensorStatus);
      setMockDataEnabled(savedSettings.mockDataEnabled ?? false);
      if (savedSettings.daqUrl) {
        onDaqUrlChange(savedSettings.daqUrl);
      }
      onMockDataSourceChange(savedSettings.mockDataEnabled ?? false);
      onMockSensorStatusChange(savedMockSensorStatus);
      setUnitSettingsVersion((current) => current + 1);
    }, 0);

    const handleChange = (event: MediaQueryListEvent) => {
      if (!hasSavedThemePreferenceRef.current) {
        setDarkMode(event.matches);
        applyTheme(event.matches);
      }
    };

    mediaQuery.addEventListener("change", handleChange);

    return () => {
      mediaQuery.removeEventListener("change", handleChange);
      window.clearTimeout(settingsUpdate);
    };
  }, [onDaqUrlChange, onMockDataSourceChange, onMockSensorStatusChange]);

  const saveSettings = (overrides: Partial<StoredSettings> = {}) => {
    const settings: StoredSettings = {
      darkMode,
      alertsMuted: isAlertsMuted,
      daqUrl,
      pressureUnits: pressureHandler.systemUnits,
      temperatureUnits: temperatureHandler.systemUnits,
      altitudeUnits: altitudeHandler.systemUnits,
      forceUnits: forceHandler.systemUnits,
      massFlowUnits: massFlowHandler.systemUnits,
      mockSensorStatus,
      mockDataEnabled,
      ...overrides,
    };

    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  };

  const updateDarkMode = (nextDarkMode: boolean) => {
    hasSavedThemePreferenceRef.current = true;
    document.documentElement.classList.toggle("dark", nextDarkMode);
    setDarkMode(nextDarkMode);
    saveSettings({ darkMode: nextDarkMode });
  };

  const updateUnitSetting = (update: () => void) => {
    update();
    setUnitSettingsVersion((current) => current + 1);
    saveSettings();
  };

  return (
    <>
      <button
        className="flex size-12 shrink-0 items-center justify-center border border-base-400 transition-colors hover:bg-base-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
        type="button"
        aria-label="Open dashboard options"
        title="Dashboard options"
        onClick={() => setIsOptionsOpen(true)}
      >
        <SettingsIcon size={24} aria-hidden="true" />
      </button>

      {isOptionsOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-6"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setIsOptionsOpen(false);
            }
          }}
        >
          <section
            className="flex h-[min(42rem,calc(100%-2rem))] w-full max-w-5xl overflow-hidden border border-base-300 bg-base-100 shadow-2xl"
            role="dialog"
            aria-modal="true"
            aria-labelledby="dashboard-options-title"
          >
            <nav className="flex w-40 shrink-0 flex-col border-r border-base-300 bg-base-200 p-3" aria-label="Settings categories">
              {categories.map((category) => (
                <button
                  key={category.id}
                  className={`min-h-12 px-2 py-2 text-left text-lg font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-current ${
                    activeCategory === category.id ? "bg-base-400 text-base-100" : "hover:bg-base-300"
                  }`}
                  type="button"
                  onClick={() => setActiveCategory(category.id)}
                >
                  {category.label}
                </button>
              ))}
            </nav>
            <div className="flex min-w-0 flex-1 flex-col p-6">
              <div className="flex items-center justify-between pb-6">
                <h3 className="text-2xl font-bold">{activeCategory === "general" ? "General" : activeCategory === "daq" ? "DAQ" : activeCategory === "units" ? "Units" : "Mock"}</h3>
                <button
                  className="flex size-12 items-center justify-center border border-base-400 transition-colors hover:bg-base-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
                  type="button"
                  aria-label="Close dashboard options"
                  title="Close"
                  onClick={() => setIsOptionsOpen(false)}
                >
                  <X size={24} aria-hidden="true" />
                </button>
              </div>
              {activeCategory === "general" ? (
                <div>
                  <div className="flex items-center justify-between border-b border-base-300 py-3">
                    <span className="text-lg font-semibold">Dark Mode</span>
                    <ThemeToggle darkMode={darkMode} onDarkModeChange={updateDarkMode} />
                  </div>
                  <label className="flex items-center justify-between border-b border-base-300 py-3 text-lg font-semibold">
                    Mute all alerts
                    <Toggle
                      checked={isAlertsMuted}
                      label="Mute all alerts"
                      onChange={(muted) => {
                        setAlertAuralsMuted(muted);
                        setIsAlertsMuted(muted);
                        saveSettings({ alertsMuted: muted });
                      }}
                    />
                  </label>
                </div>
              ) : activeCategory === "daq" ? (
                <div>
                  <label className="flex items-center justify-between gap-4 border-b border-base-300 py-3 text-lg font-semibold">
                    DAQ URL
                    <input
                      className="h-11 min-w-0 flex-1 border border-base-400 bg-base px-2 font-mono text-lg font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
                      type="url"
                      value={daqUrl}
                      onChange={(event) => {
                        const nextUrl = event.target.value;
                        onDaqUrlChange(nextUrl);
                        saveSettings({ daqUrl: nextUrl });
                      }}
                    />
                  </label>
                  <div className="flex items-center justify-between gap-4 border-b border-base-300 py-3">
                    <span className="text-base-700 text-lg font-semibold dark:text-highlight">Load cells</span>
                    <button
                      className="min-h-12 border border-base-400 px-3 py-2 text-lg font-semibold transition-colors hover:bg-base-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
                      type="button"
                      onClick={() => void onTare()}
                    >
                      Tare load cells
                    </button>
                  </div>
                  <div className="pt-4">
                    <MainValveTrim enabled={mainValveTrimEnabled} valves={mainValveTrimValves} onNudge={onMainValveNudge} />
                  </div>
                </div>
              ) : activeCategory === "units" ? (
                <div key={unitSettingsVersion}>
                  <UnitSelect
                    label="Pressure units"
                    value={pressureHandler.systemUnits}
                    options={[{ label: "psi", value: PressureUnits.POUNDS_PER_SQUARE_INCH }, { label: "Pa", value: PressureUnits.PASCALS }, { label: "inHg", value: PressureUnits.INCHES_OF_MERCURY }, { label: "kPa", value: PressureUnits.KILOPASCALS }, { label: "atm", value: PressureUnits.ATMOSPHERES }]}
                    onChange={(value) => updateUnitSetting(() => { pressureHandler.systemUnits = value as PressureUnits; })}
                  />
                  <UnitSelect
                    label="Temperature units"
                    value={temperatureHandler.systemUnits}
                    options={[{ label: "Celsius", value: TemperatureUnits.CELSIUS }, { label: "Fahrenheit", value: TemperatureUnits.FAHRENHEIT }, { label: "Kelvin", value: TemperatureUnits.KELVIN }]}
                    onChange={(value) => updateUnitSetting(() => { temperatureHandler.systemUnits = value as TemperatureUnits; })}
                  />
                  <UnitSelect
                    label="Altitude units"
                    value={altitudeHandler.systemUnits}
                    options={[{ label: "Feet", value: AltitudeUnits.FEET }, { label: "Meters", value: AltitudeUnits.METERS }]}
                    onChange={(value) => updateUnitSetting(() => { altitudeHandler.systemUnits = value as AltitudeUnits; })}
                  />
                  <UnitSelect
                    label="Force units"
                    value={forceHandler.systemUnits}
                    options={[{ label: "Newtons", value: ForceUnits.NEWTONS }, { label: "Pounds-force", value: ForceUnits.POUNDS_FORCE }]}
                    onChange={(value) => updateUnitSetting(() => { forceHandler.systemUnits = value as ForceUnits; })}
                  />
                  <UnitSelect
                    label="Mass flow units"
                    value={massFlowHandler.systemUnits}
                    options={[{ label: "g/s", value: MassFlowUnits.GRAMS_PER_SECOND }, { label: "kg/h", value: MassFlowUnits.KILOGRAMS_PER_HOUR }, { label: "lb/h", value: MassFlowUnits.POUNDS_PER_HOUR }, { label: "kg/s", value: MassFlowUnits.KILOGRAMS_PER_SECOND }]}
                    onChange={(value) => updateUnitSetting(() => { massFlowHandler.systemUnits = value as MassFlowUnits; })}
                  />
                </div>
              ) : (
                <div className="flex flex-col gap-6">
                  <label className="flex items-center justify-between gap-4 border-b border-base-300 py-3 text-lg font-semibold">
                    This page is not certified by Avionics SQA. It exists only for UI testing purposes.
                  </label>
                  <label className="flex items-center justify-between gap-4 border-b border-base-300 py-3 text-base-700 text-lg font-semibold dark:text-highlight">
                    Use mock data source
                    <Toggle
                      checked={mockDataEnabled}
                      label="Use mock data source"
                      onChange={(enabled) => {
                        setMockDataEnabled(enabled);
                        onMockDataSourceChange(enabled);
                        saveSettings({ mockDataEnabled: enabled });
                      }}
                    />
                  </label>
                  <label className="flex items-center justify-between gap-4 border-b border-base-300 py-3 text-lg font-semibold">
                    Sensor status
                    <select
                      className="h-11 border border-base-400 bg-base px-2 text-lg font-normal"
                      value={mockSensorStatus}
                      onChange={(event) => {
                        const status = event.target.value as ReadingStatus;
                        setMockSensorStatus(status);
                        onMockSensorStatusChange(status);
                        saveSettings({ mockSensorStatus: status });
                      }}
                    >
                      <option value={ReadingStatus.NOMINAL}>Nominal</option>
                      <option value={ReadingStatus.CAUTION}>Caution</option>
                      <option value={ReadingStatus.WARNING}>Warning</option>
                    </select>
                  </label>
                  <div className="flex flex-col gap-2">
                    <h4 className="text-lg font-semibold">CAS alert tests</h4>
                    <div className="flex flex-wrap gap-2">
                      <button
                        className="min-h-12 border border-base-400 px-3 py-2 text-base-700 text-lg font-semibold dark:text-highlight"
                        type="button"
                        onClick={() => new Alert("TEST INFO", "Created from mock settings", AlertPriority.INFO)}
                      >
                        Test info
                      </button>
                      <button
                        className="min-h-12 border border-orange-500 px-3 py-2 text-lg font-semibold text-orange-800 dark:text-orange-200"
                        type="button"
                        onClick={() => new Alert("TEST CAUTION", "Created from mock settings", AlertPriority.CAUTION)}
                      >
                        Test caution
                      </button>
                      <button
                        className="min-h-12 border border-accent-red px-3 py-2 text-lg font-semibold text-red-700 dark:text-red-300"
                        type="button"
                        onClick={() => new Alert("TEST WARNING", "Created from mock settings", AlertPriority.WARNING)}
                      >
                        Test warning
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </section>
        </div>
      )}
    </>
  );
}