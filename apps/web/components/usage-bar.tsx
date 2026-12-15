/** A small used-of-total bar for the admin pod list and pod page. Amber from 80%, red from 90% — the
 * same thresholds the "Heavy" and "Needs attention" views use. `pct` null = not reported → "—". */
export function UsageBar({ pct, label, name }: { pct: number | null; label?: string; name: string }) {
  if (pct == null) return <span className="text-muted-foreground">—</span>;
  const tone = pct >= 90 ? "bg-destructive" : pct >= 80 ? "bg-warning" : "bg-success";
  return (
    <span className="inline-flex items-center gap-1.5">
      <span
        role="meter"
        aria-label={name}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="h-1.5 w-10 shrink-0 overflow-hidden rounded-full bg-muted"
      >
        <span className={`block h-full rounded-full ${tone}`} style={{ width: `${Math.max(2, pct)}%` }} />
      </span>
      <span className="tabular-nums text-[12px] text-muted-foreground">{label ?? `${pct}%`}</span>
    </span>
  );
}
