/**
 * Copy shared by the owner cockpit and the admin drill-in.
 *
 * Shared rather than duplicated because these strings describe CONSEQUENCES, and
 * two wordings of one consequence is how an owner and an operator end up with
 * different ideas of what a button does.
 */

/** Shown before suspend/update/resize. All recreate or stop the pod, but the home volume (incl.
 * ~/work) is REATTACHED, so files persist and the agent resumes its session — the only real cost is
 * that a running task stops mid-step. Say that calmly and accurately (the old copy claimed "work can
 * be lost", which is false for a volumed pod and needlessly scared owners off applying fixes). */
export const SESSION_INTERRUPT_WARNING =
  "All running tasks are interrupted, but your files are safe and the agent resumes where it left off.";

/** The Update confirm's note for a QUICK update (an app bundle, fast-ship-loop D4): the pod and its apps keep
 * running; only the agents restart and resume. Owner-approved copy, 2026-11-02. */
export const QUICK_UPDATE_NOTE = "Your apps keep running. Claude and Codex restart and resume where they left off.";

/** The Update confirm's warning when the pod holds updates (`podway hold`, a running scheduled job):
 * the owner can still update, but must know it stops that job. */
export function updateHoldWarning(hold: { reason: string; since: string }, now = Date.now()): string {
  const min = Math.max(0, Math.round((now - Date.parse(hold.since)) / 60_000));
  const held = min >= 60 ? `${Math.floor(min / 60)}h${min % 60 ? `${min % 60}m` : ""}` : `${min}m`;
  return `A job is running: ${hold.reason}, held ${held}. Updating restarts the pod and stops it.`;
}

/** A no-card, no-credit account already has its one free pod (create-wizard-v1). Shown by the wizard and
 * returned by the launch action, so both say the same thing. */
export const FREE_POD_TAKEN = "Your free pod is in use. Add a card to create more.";
/** Nobody can save a card while Stripe limits our account (control-plane billing.ts billingMockCharges): every
 * "Add card" place says this instead of opening a form that cannot load (owner, 2026-12-30). */
export const CARDS_PAUSED_SHORT = "Card payments are paused for now.";
export const CARDS_PAUSED = `${CARDS_PAUSED_SHORT} Your free pod keeps working.`;
/** Set while cards are paused; `asked` = this account already pressed "Tell me when cards work". */
export type CardsPausedState = { asked: boolean };
/** What the person wanted a card for: a pod size, a second pod, or just a card on the billing page. */
export const CARD_WAIT_FOR = { mini: "Mini", s: "Small", m: "Medium", l: "Large", xl: "XL", "second-pod": "a second pod", billing: "a card on file" } as const;
export type CardWaitFor = keyof typeof CARD_WAIT_FOR;
export const isCardWaitFor = (v: unknown): v is CardWaitFor => typeof v === "string" && Object.hasOwn(CARD_WAIT_FOR, v);
export const FREE_POD_TAKEN_CARDS_PAUSED = `Your free pod is in use. ${CARDS_PAUSED}`;
/** Another no-card account already made a free pod from this network or device (lib/free-pod-network.ts). */
export const FREE_POD_NETWORK_TAKEN =
  "One free pod per person during early access. This device or network already has one. Contact support if this is a mistake.";
/** A relay/disposable email or a GitHub login < 7 days old gets no free pod (lib/free-pod-network.ts). */
/** An account an admin denied presses Resume (accountDenied in lib/free-pod-risk.ts). */
export const ACCOUNT_RESUME_BLOCKED = "We stopped this account's pods. Your files are kept. Write to support@podway.io.";

/** A free pod whose risk score reached the threshold waits for an admin (lib/free-pod-risk.ts). No card wording. */
export const FREE_POD_HELD =
  "We're checking new accounts by hand right now. Your pod will start once we've had a look — usually within a few hours.";
export const FREE_POD_ACCOUNT_BLOCKED = "Free pods aren't available for this account yet. Contact support and we'll help.";

/** The launch answers that pressing Create again cannot change: the wizard shows support in place of the button.
 * ("At capacity" is not one: it can work a minute later.) */
export const FREE_POD_REFUSALS: readonly string[] = [FREE_POD_ACCOUNT_BLOCKED, FREE_POD_NETWORK_TAKEN, FREE_POD_HELD];

/** The bulk update's result line, under the button (owner, 2026-11-12): what started, and — by name — each
 * pod the owner confirmed that did NOT start, with why. Short: ≤ 2 lines on a phone. */
export function bulkResultLine(started: number, skipped: { name: string; reason: string }[]): string {
  if (!started && !skipped.length) return "No idle pods were eligible just now.";
  const head = started ? `Updating ${started} pod${started === 1 ? "" : "s"}.` : "No pod started.";
  const waits = skipped.filter((s) => ["busy", "waiting for you", "a job holds updates"].includes(s.reason));
  const other = skipped.filter((s) => !waits.includes(s));
  const why = (r: string) => (r === "busy" ? "is busy" : r === "waiting for you" ? "is waiting for you" : r === "a job holds updates" ? "has a job running" : `was not updated (${r})`);
  const parts = [head];
  if (waits.length === 1) parts.push(`${waits[0]!.name} ${why(waits[0]!.reason)} — it updates as soon as it's idle.`);
  else if (waits.length > 1) parts.push(`${waits.map((s) => s.name).join(", ")} are busy — they update as soon as they're idle.`);
  for (const s of other) parts.push(`${s.name} ${why(s.reason)}.`);
  return parts.join(" ");
}

/** What the optional AI admin needs: the owner's OWN paid plan (Claude via Claude Code, ChatGPT via Codex).
 * One wording wherever an app pod offers it. */
export const AI_ADMIN_PLAN_LINE = "Needs your own paid plan: Claude Pro or Max, or ChatGPT Plus, Pro or Business.";

/** Reveal or Copy of a stored secret could not reach us (the server's own refusals bring their own text). */
export const REVEAL_FAILED = "We couldn't load it. Check your connection and try again.";

/** Whether the suspend dialog says that 3 days suspended removes programs outside the home folder. The same
 * switch as the gateway's sweep, set on web once it is on for every pod (docs/plans/suspend-archive.md). */
export function suspendDropsMachine(env: Record<string, string | undefined>, oss: boolean): boolean {
  return env.PODWAY_DROP_SUSPENDED === "1" && !oss;
}
