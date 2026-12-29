import "server-only";
import { createHash } from "node:crypto";
import { AgentMessages, SYSTEM_SENDER } from "@podway/control-plane";
import { notifyOps } from "@podway/auth";
import { createAppDb, pods as podsTable, eq } from "@podway/db";

/**
 * Crash alerting (leaner v1): on a server crash, ping the ops Telegram AND wake the crash-alert pod
 * so an agent triages + fixes — deduped so a storm of the same error alerts once. Everything here is
 * best-effort and fully swallowed: a crash reporter must NEVER itself crash a request.
 *
 * Sources: `instrumentation.ts` `onRequestError` (server components, server actions, route handlers).
 * Client-only crashes are already captured by PostHog (error.tsx). Telegram reuses the signup-notify
 * bot (`TELEGRAM_OPS_*`); the wake target is `PODWAY_CRASH_ALERT_POD` (a pod slug), owner resolved
 * from the pods table. Both no-op when unset.
 */

const DEDUP_MS = 30 * 60 * 1000; // one alert per fingerprint per 30 min
const seen = new Map<string, number>();

function fingerprint(digest: string | undefined, message: string, path: string): string {
  const raw = digest || createHash("sha1").update(`${message}\n${path}`).digest("hex").slice(0, 16);
  return raw.replace(/[^A-Za-z0-9]/g, "").slice(0, 40) || "unknown";
}

export interface CrashInput {
  message?: string;
  digest?: string;
  path?: string;
  kind?: string;
}

/** Not crashes: Next's answer to a server-action ID that no deploy has. Bot scans send random IDs in bursts
 * (2026-10-19 23:33: ~10 in 25 s, one on /index.php); a tab older than a deploy sends a stale one. Next
 * rejects the request; nothing of ours broke, so it must not page anyone. */
// A tab running an older build: its server-action ids or its router-state header format are from that build
// (2026-11-07: a tab from before the Next 16 upgrade woke up and pre-fetched 3 pages). It reloads on its own
// once it carries a deploymentId; older tabs fade out. Not a crash of ours.
// A deleted pod (or one that isn't yours): the owner-scoped gate throws ControlError not_found. Pages map it to
// notFound(), but a cockpit tab left open after a delete keeps calling server actions (listCustomDomains,
// getPodReports, …) that let it propagate (2026-12-20, twice). The answer is right, nothing broke. Exact
// "pod <id> not found" only — the store's "pod record … not found" is a failed write and still pages.
const NOT_A_CRASH = [/Failed to find Server Action/i, /router state header was sent but could not be parsed/i, /^pod \S+ not found$/];

/** Not our routes: vulnerability scanners probe paths this app never serves. Next still renders its 404 for
 * them, and a multipart POST makes Next parse the body as a no-JS form action — a broken scanner body then
 * throws "Failed to parse body as FormData" (/HM/M_Main/AjaxUpload.aspx, 2026-11-07). The app has no route
 * with a file extension like these, so any error there is the scanner's, never a crash of ours. */
const SCANNER_PATH = /(\.(aspx?|ashx|php\d?|jsp|cgi|pl|env|ini|bak|sql)([/?]|$))|(^|\/)(php-?info|_profiler|wp-[^/]*|cgi-bin|\.git|\.env)(\/|$)|^\/RSC\//i;

export async function reportCrash(input: CrashInput): Promise<void> {
  try {
    const message = (input.message ?? "").slice(0, 500);
    if (NOT_A_CRASH.some((re) => re.test(message))) return;
    const path = input.path ?? "?";
    if (SCANNER_PATH.test(path)) return;
    const fp = fingerprint(input.digest, message, path);
    const now = Date.now();

    const last = seen.get(fp);
    if (last && now - last < DEDUP_MS) return; // already alerted for this crash recently
    seen.set(fp, now);
    if (seen.size > 1000) for (const [k, t] of seen) if (now - t > DEDUP_MS) seen.delete(k);

    const code = input.digest ?? fp;

    // 1) Human alert — Telegram. Prefer a dedicated ops bot/chat if set, else reuse the existing
    //    TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID (owner's choice: one feed, no second bot to set up).
    await notifyOps(
      `🚨 Podway crash (${input.kind ?? "server"})\npath: ${path}\ncode: ${code}\n${message.slice(0, 300)}\nWhat to do: ${
        process.env.PODWAY_CRASH_ALERT_POD
          ? "Nothing unless it repeats — the crash-triage pod is looking at it."
          : "Open the web app's logs for this code and fix the error."
      }`,
      {
        token: process.env.TELEGRAM_OPS_BOT_TOKEN ?? process.env.TELEGRAM_BOT_TOKEN,
        chatId: process.env.TELEGRAM_OPS_CHAT_ID ?? process.env.TELEGRAM_CHAT_ID,
      },
    ).catch(() => undefined);

    // 2) Wake an agent to triage + fix, via a system pod message (route() is idempotent on the id,
    //    so a re-fire within the same window collapses to one wake).
    const toPod = process.env.PODWAY_CRASH_ALERT_POD;
    if (toPod) {
      const db = createAppDb();
      const rows = await db
        .select({ owner: podsTable.ownerId })
        .from(podsTable)
        .where(eq(podsTable.id, toPod));
      const ownerId = rows[0]?.owner;
      if (ownerId) {
        const win = Math.floor(now / DEDUP_MS);
        await new AgentMessages(db)
          .route({
            id: `crash-${fp}-${win}`,
            ownerId,
            fromPod: SYSTEM_SENDER,
            toPod,
            body: `🚨 Crash on ${path} (code ${code}): ${message.slice(0, 200)}\nTriage: pull the digest from the web logs + PostHog (session replay), find the root cause, fix.`,
          })
          .catch(() => undefined);
      }
    }
  } catch {
    /* never let the crash reporter crash the request */
  }
}
