"use client";

import { cn } from "@/lib/utils";

const DAYS = [
  { d: 1, short: "M", name: "Monday" },
  { d: 2, short: "T", name: "Tuesday" },
  { d: 3, short: "W", name: "Wednesday" },
  { d: 4, short: "T", name: "Thursday" },
  { d: 5, short: "F", name: "Friday" },
  { d: 6, short: "S", name: "Saturday" },
  { d: 0, short: "S", name: "Sunday" },
];

/**
 * Weekday picker: seven toggle chips, Monday first. `value` holds JS day numbers (0 = Sunday … 6 = Saturday).
 * Each chip is a real button with aria-pressed, so it works from a keyboard and a screen reader.
 */
export function DayChips({
  value,
  onChange,
  disabled,
  className,
  "aria-label": ariaLabel = "Days",
}: {
  value: number[];
  onChange: (days: number[]) => void;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
}) {
  return (
    <div role="group" aria-label={ariaLabel} className={cn("flex gap-1.5", className)}>
      {DAYS.map(({ d, short, name }) => {
        const on = value.includes(d);
        return (
          <button
            key={d}
            type="button"
            aria-pressed={on}
            aria-label={name}
            title={name}
            disabled={disabled}
            onClick={() => onChange(on ? value.filter((x) => x !== d) : [...value, d].sort())}
            className={cn(
              "inline-flex h-8 w-8 items-center justify-center rounded-md border text-[12.5px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
              on
                ? "border-primary/60 bg-primary/15 text-foreground"
                : "border-border text-muted-foreground hover:bg-white/[0.06] hover:text-foreground",
            )}
          >
            {short}
          </button>
        );
      })}
    </div>
  );
}
