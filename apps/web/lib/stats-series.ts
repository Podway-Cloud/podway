import type { MetricSample } from "@podway/shared/metrics-types";

/** Network in and out as two series, plus a shared y-max so both lines sit on one scale. */
export function netSeries(series: MetricSample[]): {
  rx: number[];
  tx: number[];
  max: number;
  lastRx: number;
  lastTx: number;
} {
  const rx = series.map((s) => s.netRxKbps);
  const tx = series.map((s) => s.netTxKbps);
  const last = series[series.length - 1];
  return {
    rx,
    tx,
    // A 100 kb/s floor keeps an idle pod's chart flat instead of magnifying noise to full height.
    max: Math.max(100, ...rx, ...tx),
    lastRx: last?.netRxKbps ?? 0,
    lastTx: last?.netTxKbps ?? 0,
  };
}

/**
 * Per-core CPU, transposed to one series per core. Null when the window holds no per-core data — a
 * pod-agent from before per-core sampling, or a cgroup-limited pod — and the UI hides the view.
 * Samples without cores (from before an agent update, inside the same window) read as 0 for every
 * core, so each core series stays aligned with the time axis.
 */
export function coreSeries(series: MetricSample[]): { cores: number[][]; last: number[] } | null {
  const n = Math.max(0, ...series.map((s) => s.cpuCores?.length ?? 0));
  if (n === 0) return null;
  const cores = Array.from({ length: n }, (_, c) => series.map((s) => s.cpuCores?.[c] ?? 0));
  const newest = [...series].reverse().find((s) => s.cpuCores?.length);
  return { cores, last: Array.from({ length: n }, (_, c) => newest?.cpuCores?.[c] ?? 0) };
}

/** Fold a series into at most `max` columns, keeping each column's PEAK (like the pod's rollup). */
export function binMax(values: number[], max: number): number[] {
  if (values.length <= max) return values;
  const size = values.length / max;
  return Array.from({ length: max }, (_, i) =>
    Math.max(...values.slice(Math.floor(i * size), Math.max(Math.floor(i * size) + 1, Math.floor((i + 1) * size)))),
  );
}

/** Which cores to list: all when there are `limit` or fewer (or the list is expanded), else the
 * `limit` busiest right now. Always returned in core-number order, so rows never reshuffle by load. */
export function visibleCores(last: number[], limit = 8, expanded = false): number[] {
  const all = last.map((_, i) => i);
  if (expanded || last.length <= limit) return all;
  return [...all]
    .sort((a, b) => last[b] - last[a] || a - b)
    .slice(0, limit)
    .sort((a, b) => a - b);
}
