/**
 * Update holds (like systemd-inhibit / caffeinate): while a hold is active the night auto-update and
 * "update when ready" leave this pod alone. `podway hold` writes them to ~/.podway/update-holds.json
 * (so they survive a pod-agent restart); this reads the ACTIVE ones for /healthz. A hold is active
 * until its `until`, never longer than 24 h after `since`, and — when it names a holder `pid` — only
 * while that process is alive, so a crashed or killed `podway hold -- …` releases itself.
 * ponytail: a pid is not tied to its process start time, so a reused pid keeps a dead hold alive —
 * bounded by the 24 h cap; store the start time if that ever matters.
 */
import { readFileSync } from "node:fs";

export interface UpdateHold {
  reason: string;
  since: string;
  until: string;
}

export const UPDATE_HOLD_CAP_MS = 24 * 3_600_000;
export const UPDATE_HOLDS_PATH = "/home/dev/.podway/update-holds.json";

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM"; // exists, just not ours
  }
}

export function activeUpdateHolds(file = UPDATE_HOLDS_PATH, nowMs = Date.now(), alive = pidAlive): UpdateHold[] {
  let raw: unknown;
  try {
    raw = (JSON.parse(readFileSync(file, "utf8")) as { holds?: unknown }).holds;
  } catch {
    return []; // no file / torn write — no holds
  }
  if (!Array.isArray(raw)) return [];
  const out: UpdateHold[] = [];
  for (const h of raw as { reason?: unknown; since?: unknown; until?: unknown; pid?: unknown }[]) {
    const since = Date.parse(String(h?.since));
    if (Number.isNaN(since)) continue;
    const cap = since + UPDATE_HOLD_CAP_MS;
    const want = Date.parse(String(h?.until));
    const until = Number.isNaN(want) ? cap : Math.min(want, cap);
    if (until <= nowMs) continue;
    if (typeof h.pid === "number" && !alive(h.pid)) continue;
    const reason = typeof h.reason === "string" && h.reason.trim() ? h.reason.trim() : "a background job";
    out.push({ reason: reason.slice(0, 200), since: new Date(since).toISOString(), until: new Date(until).toISOString() });
  }
  return out;
}
