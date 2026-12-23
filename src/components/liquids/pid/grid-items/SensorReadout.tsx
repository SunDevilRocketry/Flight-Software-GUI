import { ReadingStatus, readingStatusTextClasses } from "@/components/liquids/pid/readingStatus";

interface SensorReadoutProps {
  label: string;
  readings: Array<{ label: string; value: string; status: ReadingStatus }>;
  compact?: boolean;
  muted?: boolean;
}

/** Displays a labeled group of sensor values and their health states.
 * @param props Sensor group label, readings, and display options.
 * @returns The rendered sensor readout.
 */
export function SensorReadout({ label, readings, compact = false, muted = false }: SensorReadoutProps) {
  return (
    <section
      className={`border border-base-400 bg-base-100 text-base-700 shadow-lg dark:text-highlight ${
        compact ? "p-3" : "p-4"
      }`}
      style={{ width: compact ? "7rem" : "8rem" }}
      aria-label={`${label} sensor readings`}
    >
      <h2 className="border-b border-base-400 pb-1 text-center text-lg font-bold whitespace-pre-line text-base-700 dark:text-highlight">{label}</h2>
      <dl className="mt-1 space-y-0.5 text-center" style={{ fontSize: "1rem" }}>
        {readings.map((reading) => (
          <div key={reading.label}>
            <dt className="sr-only">{reading.label}</dt>
            <dd>
              <span className="text-base-500">{reading.label} </span>
              <span className={`font-semibold ${muted ? "text-base-500" : readingStatusTextClasses[reading.status]}`}>
                {reading.value}
              </span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}