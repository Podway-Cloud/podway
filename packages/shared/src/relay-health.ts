/**
 * The relay's health report (sent by `@podway/relay` ≥ 0.2.8 every minute), as the gateway stores it
 * and the owner's and admin's relay views show it. Pure, so a client component can use the flags.
 */
export interface RelayHealth {
  version: string;
  rssMb: number;
  uptimeSec: number;
  restarts: number;
  lastExitReason: string | null;
  /** When the gateway received it. */
  at: string;
}

/** The newest published `@podway/relay`. A test keeps it equal to packages/relay/package.json, so a
 *  version bump that forgets it fails CI; bump it again when that version is actually on npm. */
export const RELAY_LATEST_VERSION = "0.2.10";

/** Above this the relay is on its way to its own 300 MB self-restart cap: worth a look. */
export const RELAY_MEMORY_HIGH_MB = 250;

const num = (v: unknown, max: number): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(Math.round(v), max) : null;

/** Untrusted frame from the owner's machine → a bounded record, or null if it isn't one. */
export function sanitizeRelayHealth(raw: unknown, now = Date.now()): RelayHealth | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const version = typeof r.version === "string" && /^\d+\.\d+\.\d+([-.+][\w.-]{0,32})?$/.test(r.version) ? r.version : null;
  const rssMb = num(r.rssMb, 1_000_000);
  const uptimeSec = num(r.uptimeSec, 10 * 365 * 86_400);
  const restarts = num(r.restarts, 1_000_000);
  if (!version || rssMb === null || uptimeSec === null || restarts === null) return null;
  const lastExitReason = typeof r.lastExitReason === "string" && r.lastExitReason ? r.lastExitReason.slice(0, 120) : null;
  return { version, rssMb, uptimeSec, restarts, lastExitReason, at: new Date(now).toISOString() };
}

function older(a: string, b: string): boolean {
  const pa = a.split(/[-+]/)[0]!.split(".").map(Number), pb = b.split(/[-+]/)[0]!.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) < (pb[i] ?? 0);
  return false;
}

/** A relay that sends no report at all predates health reports (< 0.2.8), so it is outdated too. */
export function relayHealthFlags(health: RelayHealth | null, latest = RELAY_LATEST_VERSION): { memoryHigh: boolean; outdated: boolean } {
  return {
    memoryHigh: !!health && health.rssMb > RELAY_MEMORY_HIGH_MB,
    outdated: !health || older(health.version, latest),
  };
}
