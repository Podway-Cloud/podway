import { readFileSync } from "node:fs";
import { sanitizeSessionName } from "./boot.js";
import { readTail } from "./signals.js";

/**
 * Keep the Claude app's Remote Control session title equal to the title Claude Code itself holds.
 *
 * Claude Code (2.1.347) names a NEW RC session server-side from its 1st and 3rd message, and its local
 * `/rename` only writes a `{"type":"custom-title",...}` line into the transcript — it never reaches the
 * app. So the greeter's `/rename <pod title>` was lost and a scheduler line ("⏰ <job> — podway job
 * start") that happened to be message 3 became the app's title. An app rename, by contrast, DOES land
 * in the transcript as a custom-title line. So the transcript's last custom-title is the truth, and we
 * push it to the bridge with the (non-public) sessions API.
 *
 * The API is not public and can change: every failure is quiet — no throw, no retry inside a tick, and
 * each distinct failure kind is logged once per process.
 */

const API = "https://api.anthropic.com/v1";
/** Claude Code re-appends the custom-title line often (thousands of times in a long session), so the
 * last one sits near the end. ponytail: a tail made entirely of one giant line (> this) hides it and we
 * fall back to the pod title; widen if that is ever seen. */
const TAIL_BYTES = 512 * 1024;

/** The last `customTitle` in a transcript tail. Malformed or cut-off lines are skipped. */
export function lastCustomTitle(tail: string): string | undefined {
  const lines = tail.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"custom-title"')) continue;
    try {
      const j = JSON.parse(lines[i]) as { type?: unknown; customTitle?: unknown };
      if (j.type === "custom-title" && typeof j.customTitle === "string" && j.customTitle.trim()) return j.customTitle;
    } catch {
      /* partial or malformed line */
    }
  }
  return undefined;
}

/** The title to PATCH, or null when the bridge already shows it. An owner title longer than the
 * sanitizer's cap counts as equal in its raw form, so we never truncate what the owner typed. */
export function titleToSet(current: string, tail: string, podTitle: string): string | null {
  const raw = lastCustomTitle(tail) ?? podTitle;
  const desired = sanitizeSessionName(raw);
  return current === raw || current === desired ? null : desired;
}

/** The OAuth access token from the agent's credential file, or undefined. */
export function readAccessToken(credPath: string): string | undefined {
  try {
    const t = (JSON.parse(readFileSync(credPath, "utf8")) as { claudeAiOauth?: { accessToken?: unknown } }).claudeAiOauth?.accessToken;
    return typeof t === "string" && t ? t : undefined;
  } catch {
    return undefined;
  }
}

export interface RcTitleSyncOptions {
  sessions: { bridgeSessionId: string; transcript: string }[];
  podTitle: string;
  token: string | undefined;
  log: (event: string, detail: Record<string, unknown>) => void;
  /** Failure kinds already logged — logged once each. */
  failed: Set<string>;
  fetchImpl?: typeof fetch;
  readTailImpl?: (file: string, maxBytes: number) => string;
  env?: NodeJS.ProcessEnv;
}

/** One sync pass over every live RC session. Never throws. */
export async function syncRcTitles(o: RcTitleSyncOptions): Promise<void> {
  if ((o.env ?? process.env).PODWAY_RC_TITLE_SYNC === "0" || !o.token || o.sessions.length === 0) return;
  const f = o.fetchImpl ?? fetch;
  const tailOf = o.readTailImpl ?? readTail;
  const fail = (kind: string): void => {
    if (o.failed.has(kind)) return;
    o.failed.add(kind);
    o.log("rc_title_sync_failed", { kind });
  };
  const headers = {
    authorization: `Bearer ${o.token}`,
    "anthropic-version": "2023-06-01",
    "anthropic-beta": "ccr-byoc-2025-07-29",
    "content-type": "application/json",
  };
  for (const s of o.sessions) {
    const id = `cse_${s.bridgeSessionId.replace(/^session_/, "")}`;
    try {
      const got = await f(`${API}/code/sessions/${id}`, { headers, signal: AbortSignal.timeout(10_000) });
      if (!got.ok) { fail(`get_${got.status}`); continue; }
      let current: unknown;
      try {
        current = ((await got.json()) as { response_shape?: { title?: unknown } })?.response_shape?.title;
      } catch {
        fail("get_bad_json");
        continue;
      }
      if (typeof current !== "string") { fail("get_no_title"); continue; }
      const to = titleToSet(current, tailOf(s.transcript, TAIL_BYTES), o.podTitle);
      if (to == null) continue;
      const put = await f(`${API}/sessions/${id}`, { method: "PATCH", headers, body: JSON.stringify({ title: to }), signal: AbortSignal.timeout(10_000) });
      if (!put.ok) { fail(`patch_${put.status}`); continue; }
      o.log("rc_title_synced", { from: current, to });
    } catch {
      fail("network");
    }
  }
}
