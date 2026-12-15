/**
 * After a bundle or image switch, check that the agents came back (doctor-gaps, 2026-11-05): test:2's
 * Claude sat at remote control "unknown" for hours after bundle 0.8.86 and nothing said so.
 *
 * One pass, pure: 5 min after the pod-agent started on a NEW release, look at the agents. All fine →
 * done. Some down → ONE restore attempt, then look again 3 min later; still down → a finding. The
 * release marker lives on the home volume, so a plain pod-agent restart on the same release is not a
 * switch.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export const CHECK_AFTER_MS = 5 * 60_000;
export const RECHECK_AFTER_MS = 3 * 60_000;

export type PostSwitch =
  | { stage: "idle" }
  | { stage: "waiting"; since: number }
  | { stage: "restored"; at: number }
  | { stage: "done"; down: string[] };

/** Did this process start on a different release than the last one recorded? Records the new one. */
export function startedOnNewRelease(release: string | null, markerPath: string): boolean {
  if (!release) return false;
  let prev: string | null = null;
  try {
    prev = readFileSync(markerPath, "utf8").trim() || null;
  } catch {
    /* first run */
  }
  if (prev === release) return false;
  try {
    mkdirSync(dirname(markerPath), { recursive: true });
    writeFileSync(markerPath, `${release}\n`);
  } catch {
    /* best effort */
  }
  // No marker yet = the first pod-agent to run this code; not a switch we can judge.
  return prev !== null;
}

/** Advance the check. `down` = agents not running or (Claude) remote control not active right now. */
export function postSwitchStep(
  s: PostSwitch,
  now: number,
  down: string[],
): { next: PostSwitch; restore: string[] } {
  if (s.stage === "waiting") {
    if (now - s.since < CHECK_AFTER_MS) return { next: s, restore: [] };
    if (down.length === 0) return { next: { stage: "done", down: [] }, restore: [] };
    return { next: { stage: "restored", at: now }, restore: down };
  }
  if (s.stage === "restored") {
    if (now - s.at < RECHECK_AFTER_MS) return { next: s, restore: [] };
    return { next: { stage: "done", down }, restore: [] };
  }
  // done: a finding stays until the agent is back (re-evaluated, never re-restored).
  if (s.stage === "done" && s.down.length) return { next: { stage: "done", down: s.down.filter((a) => down.includes(a)) }, restore: [] };
  return { next: s, restore: [] };
}
