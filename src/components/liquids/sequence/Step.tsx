interface StepProps {
  action: string;
  active: boolean;
  disabled?: boolean;
  name: string;
  startTime: string;
  onJump: () => void;
  elementRef: (element: HTMLElement | null) => void;
}

/** Displays one sequence event and allows the timer to jump to its start time.
 * @param props Sequence event details and navigation callbacks.
 * @returns The rendered sequence event.
 */
export function Step({ action, active, disabled = false, name, startTime, onJump, elementRef }: StepProps) {
  return (
    <article
      ref={elementRef}
      className={`grid w-full grid-cols-[auto_1fr_auto] items-center gap-3 border-b border-base-300 px-4 py-3 transition-colors duration-300 ease-out last:border-b-0 ${
        active ? "bg-cyan-400/20 dark:bg-cyan-300/15" : ""
      }`}
    >
      <time className="font-mono text-lg font-bold tabular-nums text-base-600">{startTime}</time>
      <div className="min-w-0">
        <h3 className="truncate text-lg font-bold">{name}</h3>
        <p className="mt-0.5 whitespace-pre-line font-mono text-[1.125rem] text-base-500">{action}</p>
      </div>
      <button
        className="h-12 border border-base-400 px-4 text-[1.125rem] font-semibold transition-colors hover:bg-base-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
        type="button"
        disabled={disabled}
        onClick={onJump}
      >
        Jump
      </button>
    </article>
  );
}