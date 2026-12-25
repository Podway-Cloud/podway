/**
 * Pod resource-metrics shapes (docs/plans/stats-redesign-plan.md). Produced by the
 * pod-agent's sampler, consumed by the control plane, gateway and web Stats tab.
 * Pure types — no runtime — so every layer can share them without depending on
 * the pod-agent package.
 */

export interface MetricSample {
  /** epoch ms */
  t: number;
  /** busy CPU across all vCPUs, 0–100 */
  cpuPct: number;
  memUsedMb: number;
  memTotalMb: number;
  diskUsedMb: number;
  diskTotalMb: number;
  netRxKbps: number;
  netTxKbps: number;
  /** Claude's own state: busy|shell|idle|waiting (null = unknown). */
  agentStatus: string | null;
  /** Memory-pressure (kernel PSI "some", avg10): the % of the last ~10s the pod stalled waiting on
   * memory. 0 when there's headroom; a sustained high value means the working set exceeds RAM and the
   * pod is thrashing into swap (slow-but-alive). Optional — undefined from pre-pressure agents and in
   * tests / off-Linux (no /proc/pressure/memory). Drives the dashboard "under memory pressure" badge. */
  memPressurePct?: number;
  /** Busy % (0–100, integer) of EACH vCPU, from the `cpuN` lines of /proc/stat. Optional: absent from
   * pod-agents that predate it, and on a cgroup-CPU-limited pod (there `cpuN` is the HOST's cores, not
   * the pod's). Integers so a 4-core pod adds ~12 bytes per sample to the persisted ring. */
  cpuCores?: number[];
}

/** A pod's CPU + disk right now, from its sampler's newest tick (reported on /healthz). Root fields are
 * null when `/` could not be read. Absent from /healthz on a pod-agent that predates it — show "—". */
export interface PodUsageNow {
  /** busy CPU across all vCPUs, 0–100 */
  cpuPct: number;
  homeUsedMb: number;
  homeTotalMb: number;
  rootUsedMb: number | null;
  rootTotalMb: number | null;
  /** The pod's own RAM use (total − MemAvailable, or its cgroup limit minus idle cache). Absent on
   * pod-agents before 2026-11-04 — then the admin falls back to what the VM holds on the box. */
  memUsedMb?: number | null;
  memTotalMb?: number | null;
}

export interface DiskBreakdownEntry {
  label: string;
  mb: number;
}

export interface MetricsSnapshot {
  series: MetricSample[];
  disk: { path: string; usedMb: number; totalMb: number; breakdown: DiskBreakdownEntry[] };
  app: { port: number | null; listening: boolean };
  sampleIntervalMs: number;
}

/** A pod as it sits on a box (for the fit visual + overcommit view). */
export interface BoxPod {
  id: string;
  name: string | null;
  size: string;
  slots: number;
  status: string;
  /** RAM the pod holds on the HOST (its VM's resident memory) when the box publishes it; otherwise
   * the guest's own view, which understates it. Null if unreadable. */
  ramUsedMb: number | null;
  /** The pod's promised RAM (its size), GB. */
  memoryGb?: number;
  /** When the VM last booted (ISO), null when not running or unknown. */
  startedAt?: string | null;
}

/** Host-level stats for one self-hosted box (docs/plans/box-observability-plan.md).
 * Sourced from the Incus API; `reachable:false` means the numbers are unknown. */
export interface BoxStats {
  name: string;
  region: string;
  reachable: boolean;
  cpuCores: number;
  ramUsedMb: number;
  ramTotalMb: number;
  diskUsedMb: number;
  diskTotalMb: number;
  pods: BoxPod[];
  /** True when RAM numbers come from the box's own /proc (podway-mem-pressure publishes them every
   * minute): ramUsedMb = total − MemAvailable. False/absent = Incus's view, which counts guest RAM
   * (a memfd) as reclaimable cache and so overstates free memory by tens of GB. */
  hostMeasured?: boolean;
  /** Host 1-min load average per CPU thread, when the box publishes it. */
  loadPerCore?: number;
  /** ZFS ARC on the box (reclaimable, but capped and wanted). */
  cacheMb?: number;
  /** Memory KSM saves by merging identical pages across pods. */
  ksmSavedMb?: number;
  /** Box swap (from the same publish). Full swap alone is not trouble: old idle pages sit there. */
  swapUsedMb?: number;
  swapTotalMb?: number;
  /** Box memory pressure: kernel PSI "some" avg60, % of time a task waited for memory (incl. swap-in). */
  memPressure?: number;
}
