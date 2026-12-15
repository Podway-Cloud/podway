import { describe, expect, it } from "vitest";
import type { MetricSample } from "@podway/shared/metrics-types";
import { netSeries, coreSeries, binMax, visibleCores } from "../lib/stats-series";

const s = (t: number, o: Partial<MetricSample> = {}): MetricSample => ({
  t,
  cpuPct: 0,
  memUsedMb: 1,
  memTotalMb: 2,
  diskUsedMb: 1,
  diskTotalMb: 2,
  netRxKbps: 0,
  netTxKbps: 0,
  agentStatus: null,
  ...o,
});

describe("network chart data: in and out stay separate", () => {
  it("splits rx and tx into two series (never summed) on one shared scale", () => {
    const n = netSeries([s(0, { netRxKbps: 900, netTxKbps: 50 }), s(1, { netRxKbps: 300, netTxKbps: 1200 })]);
    expect(n.rx).toEqual([900, 300]);
    expect(n.tx).toEqual([50, 1200]);
    expect(n.max).toBe(1200);
    expect([n.lastRx, n.lastTx]).toEqual([300, 1200]);
  });

  it("an idle pod keeps a 100 kb/s floor so noise isn't drawn full height", () => {
    expect(netSeries([s(0, { netRxKbps: 2, netTxKbps: 1 })]).max).toBe(100);
  });
});

describe("per-core chart data", () => {
  it("is null for a pod that reports no per-core data (older pod-agent) — the view hides", () => {
    expect(coreSeries([s(0), s(1)])).toBeNull();
  });

  it("transposes to one series per core; pre-upgrade samples read 0 so the axis stays aligned", () => {
    const c = coreSeries([s(0), s(1, { cpuCores: [90, 10] }), s(2, { cpuCores: [70, 30] })]);
    expect(c).toEqual({ cores: [[0, 90, 70], [0, 10, 30]], last: [70, 30] });
  });

  it("binMax keeps each column's peak", () => {
    expect(binMax([1, 9, 2, 3, 8, 4], 3)).toEqual([9, 3, 8]);
    expect(binMax([1, 2], 5)).toEqual([1, 2]);
  });
});

describe("per-core rows", () => {
  it("lists every core in order when there are 8 or fewer", () => {
    expect(visibleCores([5, 90, 10, 0])).toEqual([0, 1, 2, 3]);
  });

  it("past 8 cores shows the busiest 8, still in core order; expanded shows all", () => {
    const last = [1, 50, 2, 60, 3, 70, 4, 80, 5, 90, 6, 99];
    expect(visibleCores(last)).toEqual([1, 3, 5, 7, 8, 9, 10, 11]);
    expect(visibleCores(last, 8, true)).toHaveLength(12);
  });
});
