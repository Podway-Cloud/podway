import type { SandboxProvider } from "@podway/provider";
import { paneAcceptsInput, looksLikeAgentTui } from "@podway/shared/pane";
import { isSystemSender, type InboxMessage, type PodRef } from "./agent-messages.js";

/**
 * The pod-side of agent-messaging: draining a sender's outbox and delivering to a
 * recipient — both over `provider.exec`, the same rail as handoff, so it works on
 * every provider with no image-baked agent endpoint (only the `podway msg` CLI is
 * image-baked; this control-plane half ships with a deploy).
 *
 * Everything here is best-effort and never throws: a pod that cannot be reached keeps
 * its outbox (drained on a later poll) and its pending messages (delivered on a later
 * poll). Same contract as requestHandoff.
 */

/** Both files live on the PERSISTENT home volume — an outbox on the ephemeral rootfs
 * would lose a queued message on exactly the restart the "survives restart" guarantee
 * is about. Mirrors HANDOFF_DIR. */
export const MSG_OUTBOX = "/home/dev/.podway/msg-outbox.jsonl";
export const MSG_INBOX = "/home/dev/.podway/msg-inbox.jsonl";
export const MSG_DONE = "/home/dev/.podway/msg-done";
/** Ids whose wake turn VERIFIABLY reached the agent (one per line). "Already announced" is decided from
 * this, never from the inbox: the inbox is written before the wake, so a failed wake used to read as
 * announced on the next poll and the message was never announced at all (GTM → podway dev, 2026-11-10). */
export const MSG_WOKEN = "/home/dev/.podway/msg-woken";
/** One line per wake attempt per id: the cost guard's bound (see MAX_WAKE_TRIES). */
const MSG_TRIES = "/home/dev/.podway/msg-tries";
/** A submit check can say "not sent" for a turn that was sent; each retry is a billed turn. After this many
 * attempts the message counts as delivered and the hourly open-inbox reminder takes over. */
const MAX_WAKE_TRIES = 3;

/**
 * Shell that prints how many inbox messages are still UNREAD: inbox ids not listed in msg-done (the
 * rule `podway msg inbox` uses). Each alert carries this total, so an alert the agent never saw is
 * caught by the next one: on 2026-10-27 a delivered "1 new message" alert never reached the agent,
 * and the next alert said "1 new" while two were unread, so the first was missed for hours.
 */
export function unreadCountShell(inbox = MSG_INBOX, done = MSG_DONE): string {
  return (
    `D='${done}'; [ -f "$D" ] || D=/dev/null; ` +
    `grep -o '"id":"[^"]*"' '${inbox}' 2>/dev/null | cut -d'"' -f4 | sort -u | grep -vxF -f "$D" | wc -l | tr -d ' '`
  );
}
/** The inbox is a rolling log the agent reads with `podway msg inbox`; bound it so an
 * agent that never reads cannot grow the file without limit. Matches FETCH_REPORTS_MAX. */
const INBOX_MAX = 500;

/** A line the pod appended to its outbox (`podway msg send`). `from` is deliberately
 * NOT read — the drain attributes the sender from the pod it drained, so identity
 * cannot be forged in the file. */
export interface OutboxLine {
  /** Client nonce (the message PK). */
  id: string;
  /** Recipient ref: slug or display name, resolved within the sender's fleet. */
  to: string;
  body: string;
  /** Pod send time (ISO), best-effort for display/ordering. */
  at?: string;
}

/** Run a command in the pod as the session owner, returning stdout ("" on any failure).
 * Identical to handoff.ts's helper — the whole point is to reuse that proven seam. */
export async function exec(provider: SandboxProvider, id: string, script: string): Promise<string> {
  try {
    if (typeof provider.exec !== "function") return "";
    const r = await provider.exec(id, ["su", "-", "dev", "-c", script]);
    return r?.stdout ?? "";
  } catch {
    return "";
  }
}

/**
 * Atomically snapshot the outbox and emit its lines — WITHOUT deleting them.
 *
 * The common case (no prior crash) is an atomic `mv`, so a `podway msg send` racing the
 * drain is never lost: it either lands in the moved batch or re-creates a fresh outbox
 * for next time. A `.draining` file left by a prior pass is folded back in and re-emitted
 * — which, with the message id as PK, re-routes harmlessly (at-least-once).
 *
 * The batch is deliberately LEFT in `.draining` here: the caller removes it via `confirmDrain`
 * ONLY after the messages are durably recorded. Previously this pass deleted the batch as it
 * read it, so a control-plane crash (or a DB error) between drain and insert lost a message the
 * sender's CLI had already reported "queued" — observed 2026-08-11 (first10's reply vanished).
 * Leaving it until an ack turns that loss into a harmless re-emit.
 */
export async function drainOutbox(provider: SandboxProvider, podId: string): Promise<OutboxLine[]> {
  const lines: OutboxLine[] = [];
  for (const o of await drainJsonl(provider, podId, MSG_OUTBOX)) {
    // One malformed line must not discard the whole drain — skip it, keep the rest.
    if (typeof o.id === "string" && typeof o.to === "string" && typeof o.body === "string") {
      lines.push({ id: o.id, to: o.to, body: o.body, at: typeof o.at === "string" ? o.at : undefined });
    }
  }
  return lines;
}

/** The snapshot half of {@link drainOutbox} for ANY pod-side jsonl outbox (msg, bug reports): the same
 * atomic move-aside + re-emit-until-confirmed contract, returning the parsed objects. */
export async function drainJsonl(provider: SandboxProvider, podId: string, file: string): Promise<Record<string, unknown>[]> {
  const f = file;
  const d = `${f}.draining`;
  // If a prior drain isn't yet confirmed, `$d` still holds its batch: fold any new sends in and
  // re-emit. Otherwise atomically move the current outbox aside, then emit — but NEVER remove here.
  const script =
    `f='${f}'; d='${d}'; ` +
    `if [ -f "$d" ]; then [ -f "$f" ] && { cat "$f" >> "$d" 2>/dev/null; : > "$f"; }; ` +
    `elif [ -f "$f" ]; then mv "$f" "$d" 2>/dev/null; fi; ` +
    `if [ -f "$d" ]; then cat "$d"; fi`;
  const out = await exec(provider, podId, script);
  if (!out.trim()) return [];
  const objs: Record<string, unknown>[] = [];
  for (const raw of out.split("\n")) {
    const s = raw.trim();
    if (!s) continue;
    try {
      const o = JSON.parse(s) as unknown;
      if (o && typeof o === "object") objs.push(o as Record<string, unknown>);
    } catch {
      /* skip a partial/garbled line */
    }
  }
  return objs;
}

/**
 * Acknowledge a drained batch: remove `.draining` now that its messages are durably recorded.
 * Call this ONLY after every line from the matching `drainOutbox` has been routed (inserted or
 * intentionally bounced) — never after a transient failure, or the batch is lost. If it isn't
 * called (a crash before the ack), the batch survives and the next `drainOutbox` re-emits it,
 * and the message-id PK makes the re-insert a no-op. Idempotent (`rm -f`).
 */
export async function confirmDrain(provider: SandboxProvider, podId: string, file: string = MSG_OUTBOX): Promise<void> {
  await exec(provider, podId, `rm -f '${file}.draining' 2>/dev/null`);
}

/**
 * May a wake be TYPED into this pane? Only into a live agent screen that can take a turn — never into a
 * plain shell, where Enter runs the text as a command (test:2, 2026-11-10: its main agent Codex was signed
 * out, the fallback window 0 was a bash prompt, and wakes ran as shell commands). No agent screen = defer.
 */
export function wakeTarget(pane: string): boolean {
  const agentScreen = looksLikeAgentTui(pane) || /\? for shortcuts|Ask Codex to do anything|esc to interrupt/.test(pane);
  return agentScreen && paneAcceptsInput(pane);
}

/** The MAIN agent's window: the one named after it (the pod-agent names it, e.g. "claude-code"), else the
 * lowest index. Lowest-index alone typed wakes into a sign-in window that sat at index 0 (test:2,
 * 2026-11-10). A shell-named "bash" window that runs the agent still falls back to the lowest index.
 * Indexes, not names, address the window: tmux auto-renames a window to its running command. */
async function mainWindow(provider: SandboxProvider, id: string, primary?: string): Promise<string | undefined> {
  const out = await exec(provider, id, "tmux list-windows -t main -F '#{window_index}\t#{window_name}' 2>/dev/null");
  const ws = out
    .split("\n")
    .map((l) => l.split("\t"))
    .filter((p) => p[0] && /^\d+$/.test(p[0].trim()))
    .map((p) => ({ index: p[0]!.trim(), name: (p[1] ?? "").trim() }))
    .sort((a, b) => Number(a.index) - Number(b.index));
  return (ws.find((w) => w.name === (primary ?? "claude-code")) ?? ws[0])?.index;
}

/** Pod refs are slugs; strip anything outside the slug charset before it reaches the
 * injected string, so even a malformed `from_pod` cannot smuggle shell metacharacters
 * into the `tmux send-keys` command (the body never goes there at all). */
export function safeSlug(s: string): string {
  return s.replace(/[^a-z0-9-]/g, "").slice(0, 80) || "another-pod";
}

/**
 * The OWNER-ASSIGNED pod name, made safe for the same shell-executed context as the slug.
 *
 * Pods referred to each other by internal slug ("your 'nursing-gull-2e54' pod"), which the owner
 * never chose and cannot map to anything (owner report, 2026-09-06). They should see the name they
 * gave the pod.
 *
 * A display name is arbitrary owner text, so it CANNOT be interpolated the way a validated slug can
 * — this string is passed to `tmux send-keys` inside a double-quoted shell context, where `$`,
 * backticks and quotes would expand. The allowlist below is the whole safety property: letters,
 * digits, space, and a few separators. Anything else is dropped, and a name that survives as empty
 * falls back to the slug, so an odd name degrades to the old behaviour rather than to nothing.
 *
 * Note this is defence in depth, not the only guard: the roster these names come from is the
 * OWNER'S OWN pods, so the text is not attacker-supplied in the first place.
 */
export function safeName(s: string | null | undefined): string | null {
  if (!s) return null;
  const cleaned = s.replace(/[^A-Za-z0-9 ._:@-]/g, "").trim().replace(/\s+/g, " ").slice(0, 60);
  return cleaned || null;
}

/**
 * The framed turn injected into the recipient. It carries NO message body — only the
 * count and the senders (validated slugs) — so nothing an attacker-influenced pod wrote
 * ever reaches this shell-executed string. The body waits in the inbox file, read by a
 * DELIBERATE `podway msg inbox`, which is itself the data-not-authorization boundary.
 *
 * Deliberately avoids `$`, backticks and other shell metacharacters: the string is
 * passed to `tmux send-keys` inside a double-quoted shell context (JSON.stringify'd like
 * handoff's request), where those would otherwise expand.
 */
export function formatDeliveryTurn(
  messages: InboxMessage[],
  /** slug -> the owner's name for that pod. Missing entries fall back to the slug. */
  names?: ReadonlyMap<string, string | null>,
): string {
  // ONE short line (owner, 2026-11-12). A ~1,000-char framed turn wrapped, folded into a paste chip or got
  // cut off in the agent's box, so the submit check guessed wrong, retries retyped it, and wakes piled up
  // unsent (30 in podway dev's box; a truncated one in sail club's Codex). Every instruction it carried
  // now lives in the always-loaded runtime rules and in the `podway msg inbox` header.
  const n = messages.length;
  const senders = [...new Set(messages.map((m) => safeSlug(m.fromPod)))];
  const one = senders.length === 1 ? (isSystemSender(senders[0]!) ? "podway" : safeName(names?.get(senders[0]!)) ?? senders[0]!) : null;
  const plural = n === 1 ? "" : "s";
  const named = one ? `[podway] ${n} new message${plural} from ${one}: podway msg inbox` : "";
  return named && named.length <= WAKE_MAX ? named : `[podway] ${n} new message${plural} from your pods: podway msg inbox`;
}

/** A wake line must fit ONE terminal line beside the prompt marker: pods run 80 columns, "❯ " takes 2. */
export const WAKE_MAX = 76;

/** Each message as the base64'd JSON line the pod's inbox holds (base64 → inert in the shell).
 * `fromName` is the OWNER'S name for the sending pod, so `podway msg inbox` shows the name they chose
 * instead of our internal slug (owner, 2026-09-06); `from` stays the slug because reply addressing
 * resolves against it. */
function inboxLines(messages: InboxMessage[], names?: ReadonlyMap<string, string | null>): { id: string; b64: string }[] {
  return messages.map((m) => ({
    id: m.id,
    b64: Buffer.from(
      JSON.stringify({ id: m.id, from: m.fromPod, fromName: names?.get(m.fromPod) ?? null, body: m.body, at: m.createdAt }) + "\n",
      "utf8",
    ).toString("base64"),
  }));
}

/**
 * Shell that types the ONE-LINE wake "$T" into `main:<target>` and presses Enter until it leaves the input
 * box; echoes SUBMIT:1 or SUBMIT:0. Expects "$T" and "$FRAG" (its first 24 chars). Shared by pod messages,
 * the hourly reminder and Agents chat wakes.
 *
 * NEVER types while a [podway] line is already sitting in the box: it presses Enter once to send that one,
 * and if it still sits there, defers without typing. Retyping on top of a stuck wake is how 30 of them
 * piled up in one box (podway dev, 2026-11-11). A short line is fully visible, so the start fragment
 * check is reliable; a paste chip ("[Pasted …]", Codex folding fast input) still counts as the draft.
 *
 * An IDLE Claude that holds feedback drafts shows a "Bug report drafted … 1 to review · 2 to send · 0 to
 * dismiss" card, and while it is up Enter does not send the box: every wake to podway dev piled up unsent
 * for hours (2026-11-13). One Escape closes the card's hold on Enter (the drafts and the box text stay).
 * Only when idle: Escape during a turn would interrupt it.
 */
export function submitTurnShell(target: string): string {
  return (
    // Draft = text after the LAST prompt marker (❯ Claude, › Codex): the shorter remainder wins.
    `draft() { P="$(tmux capture-pane -p -t 'main:${target}' 2>/dev/null)"; D1="\${P##*❯}"; D2="\${P##*›}"\n` +
    `  if [ \${#D1} -le \${#D2} ]; then DRAFT="$D1"; else DRAFT="$D2"; fi; }\n` +
    `seen() { case "$DRAFT" in *"$1"*|*"[Pasted"*) return 0 ;; esac; return 1; }\n` +
    `OK=0; STUCK=0; draft\n` +
    `case "$P" in *"esc to interrupt"*) ;; *"to review · "*"to dismiss"*) tmux send-keys -t 'main:${target}' Escape 2>/dev/null; sleep 0.5; draft ;; esac\n` +
    `if seen "[podway]"; then\n` +
    `  tmux send-keys -t 'main:${target}' Enter 2>/dev/null; sleep 0.8; draft\n` +
    `  seen "[podway]" && STUCK=1\n` +
    `fi\n` +
    `if [ "$STUCK" = 0 ]; then\n` +
    `  tmux send-keys -t 'main:${target}' -l -- "$T" 2>/dev/null; sleep 0.5; draft\n` +
    `  seen "$FRAG" && for i in 1 2 3; do\n` +
    `    tmux send-keys -t 'main:${target}' Enter 2>/dev/null; sleep 0.8; draft\n` +
    `    seen "$FRAG" || { OK=1; break; }\n` +
    `  done\n` +
    `fi\n` +
    `echo "SUBMIT:$OK"`
  );
}

/** Leave the wake to Claude's own hooks — type nothing — when either:
 *  - a turn is running ("esc to interrupt" only shows then) and the Stop hook surfaces open messages at its end;
 *  - the inbox watch (asyncRewake, step 2) is alive (fresh heartbeat, WATCH:1): it wakes even an IDLE Claude.
 * Both record the ids as announced, so the next poll reads ALLPRESENT. */
export function hookWillDeliver(pane: string, hasHook: boolean): boolean {
  const claude = pane.lastIndexOf("❯") > pane.lastIndexOf("›");
  return claude && ((hasHook && /esc to interrupt/.test(pane)) || pane.includes("WATCH:1"));
}

/** Shell that echoes HOOK:1 when the pod's Stop hook carries the inbox nudge (bundle 0.8.106+), and WATCH:1
 * when the inbox watch hook beat in the last 20 s. */
export const HOOK_PROBE =
  "grep -q 'podway:inbox-nudge' /opt/podway/hooks/relentless-stop.py 2>/dev/null && echo HOOK:1; " +
  "[ -n \"$(find /home/dev/.podway/inbox-watch.beat -newermt '-20 seconds' 2>/dev/null)\" ] && echo WATCH:1";

/** For a CODEX window: queue the line into its running session (`codex queue`, no typing); only when that
 * fails, type it (submitTurnShell). Same contract: sets OK and echoes SUBMIT:0/1. */
export function wakeShell(target: string, pane: string): string {
  const codex = pane.lastIndexOf("›") > pane.lastIndexOf("❯");
  if (!codex) return submitTurnShell(target);
  return (
    `Q="$(printf %s "$T" | podway __codex-queue 2>/dev/null)"\n` +
    `if [ "$Q" = "QUEUED:1" ]; then OK=1; echo "SUBMIT:1"; else\n${submitTurnShell(target)}\nfi`
  );
}

/**
 * Deliver pending messages to a RUNNING recipient by waking its live agent session.
 *
 * Gated on the same readiness check as handoff (`paneAcceptsInput`): if no agent window
 * can take a turn (busy, in a shell, or on a dialog), delivery is DEFERRED — nothing is
 * written and nothing injected, and the caller leaves the messages pending for a later
 * poll. When a window is ready, the bodies are appended to the inbox file (base64 →
 * shell-safe for arbitrary content) and ONE framed notification turn is injected.
 *
 * Returns the ids actually delivered (empty = deferred). Never throws.
 */
export async function deliverMessages(
  provider: SandboxProvider,
  podId: string,
  messages: InboxMessage[],
  /** slug -> the owner's name for that pod, so the notice names the SENDER the way the owner does. */
  names?: ReadonlyMap<string, string | null>,
  /** The pod's MAIN agent (agents[0]). For "codex" the open ChatGPT-app session is tried first. */
  primary?: string,
): Promise<string[]> {
  if (messages.length === 0) return [];
  try {
    if (typeof provider.exec !== "function") return [];
    // A message the agent already marked DONE counts as announced, like one in the woken record. It was not:
    // an id read through `podway msg inbox` before any wake recorded it stayed "new" forever, so every poll
    // held the WHOLE pending batch (hook-wait), and when the watch lapsed one typed line counted all 26 old,
    // handled messages as new (ogo.co.il growth, 2026-11-26). Only the never-seen ones are news.
    const seen = await exec(provider, podId, seenShell(messages.map((m) => m.id)));
    const fresh = messages.filter((m) => !seen.split("\n").includes(`SEEN:${m.id}`));
    if (fresh.length === 0) return messages.map((m) => m.id);
    if (primary === "codex") {
      // The session the owner drives from the ChatGPT app runs in the Codex remote-control daemon, which
      // has no tmux — a typed notice never reaches it (owner, 2026-10-03). Post the turn there; record the
      // inbox only once it landed, so a fall-back to the terminal below still has something NEW to wake.
      const lines = inboxLines(messages, names);
      const turn = Buffer.from(formatDeliveryTurn(fresh, names), "utf8").toString("base64");
      const out = await exec(
        provider,
        podId,
        `INBOX='${MSG_INBOX}'; W='${MSG_WOKEN}'; mkdir -p /home/dev/.podway; touch "$INBOX" "$W"; NEW=0\n` +
          lines.map((l) => `grep -qsxF '${l.id}' "$W" '${MSG_DONE}' || NEW=1`).join("\n") +
          `\nif [ "$NEW" = 0 ]; then echo "ALLPRESENT:1"; exit 0; fi\n` +
          `R="$(printf %s '${turn}' | base64 -d | podway __codex-turn 2>/dev/null)"; echo "$R"\n` +
          `if [ "$R" = "CODEX:1" ]; then exec 9>>"$INBOX.lock"; flock -w 20 9 2>/dev/null\n` +
          lines.map((l) => `grep -q '"id":"${l.id}"' "$INBOX" 2>/dev/null || printf %s '${l.b64}' | base64 -d >> "$INBOX"; echo '${l.id}' >> "$W"`).join("\n") +
          `\nfi`,
      );
      if (out.includes("ALLPRESENT:1") || out.includes("CODEX:1")) return messages.map((m) => m.id);
      if (out.includes("CODEX:BUSY")) return []; // a turn is running there; retry on the next poll
      // CODEX:0 (no open app session, or an image without __codex-turn) → the terminal path below.
    }
    // Find a window whose agent can take a turn. First ready window wins.
    // Only the MAIN agent (the lowest window) takes pod messages. A helper agent (Codex beside Claude)
    // works only for its main agent, so another pod can never hand it work (owner, 2026-11-09). A busy
    // main agent defers the message to the next poll.
    let target: string | null = null;
    // A busy Claude with the inbox Stop hook: write the inbox but type nothing — the hook surfaces the
    // message when the turn ends and records it as announced, so the next poll reads ALLPRESENT.
    let hookWait = false;
    let pane = "";
    const main = await mainWindow(provider, podId, primary);
    if (main) {
      pane = await exec(provider, podId, `tmux capture-pane -p -t main:${main} 2>/dev/null; ${HOOK_PROBE}`);
      if (pane && wakeTarget(pane)) {
        target = main;
        hookWait = hookWillDeliver(pane, pane.includes("HOOK:1"));
      }
    }
    if (!target) return []; // deferred: shell / dialog / no tmux

    // One exec does both halves so a single reconcile pass either delivers or doesn't:
    //  (1) append each body to the inbox file, idempotently (guarded by message id, so a
    //      re-delivery after a failed wake never duplicates a line); base64 so ANY body is
    //      inert in the shell.
    //  (2) inject the framed notification AND VERIFY it actually submitted a turn — the
    //      naive `send-keys "text"; Enter` leaves a LONG line as an unsubmitted draft
    //      (paste semantics: Enter becomes a newline — greeter.ts learned this the hard
    //      way). So type LITERALLY (`-l`), then press Enter in a loop until the draft
    //      leaves the input box (checked after the last prompt marker — `❯` for Claude,
    //      `›` for Codex). Only then echo SUBMIT:1.
    // The caller marks a message delivered ONLY for ids we return, so a wake that never
    // submitted stays pending and is retried on the next poll instead of vanishing.
    const lines = inboxLines(messages, names);
    // m.id is validated to [A-Za-z0-9._-] upstream, so it is safe to inline in grep. NEW=1 means at
    // least one message was never VERIFIABLY announced (not in the woken record) nor handled (msg-done).
    const inboxAppends = lines
      .map(({ id, b64 }) => `grep -q '"id":"${id}"' "$INBOX" 2>/dev/null || printf %s '${b64}' | base64 -d >> "$INBOX"; grep -qsxF '${id}' "$W" '${MSG_DONE}' || NEW=1`)
      .join("\n");
    const ids = lines.map((l) => l.id);
    const freshIds = fresh.map((m) => m.id);
    const b64text = Buffer.from(formatDeliveryTurn(fresh, names), "utf8").toString("base64");
    const script =
      `INBOX='${MSG_INBOX}'; W='${MSG_WOKEN}'; TR='${MSG_TRIES}'; mkdir -p /home/dev/.podway; touch "$INBOX" "$W" "$TR"\n` +
      // Two deliveries to one pod can overlap (deliver-on-route + reconcile). With a shared
      // "$INBOX.tmp", one could mv the other's just-truncated tmp into place and the other then
      // tail'd that EMPTY inbox: the whole inbox went to 0 bytes (makore.app prod, 2026-09-27;
      // reproduced 27/300 runs). So: one lock around the read-modify-write, and a per-run tmp.
      `exec 9>>"$INBOX.lock"; flock -w 20 9 2>/dev/null\n` +
      `NEW=0\n` +
      `${inboxAppends}\n` +
      `tail -n ${INBOX_MAX} "$INBOX" > "$INBOX.tmp.$$" 2>/dev/null && mv "$INBOX.tmp.$$" "$INBOX" || rm -f "$INBOX.tmp.$$"\n` +
      `for F in "$W" "$TR"; do tail -n ${INBOX_MAX * 4} "$F" > "$F.tmp.$$" 2>/dev/null && mv "$F.tmp.$$" "$F" || rm -f "$F.tmp.$$"; done\n` +
      `exec 9>&-\n` +
      // COST GUARD. Every wake is a BILLED turn, and an unbounded retry once typed 6 notifications for ONE
      // message (nursing-gull-2e54 "issue 9", 2026-09-04). Two rules keep it bounded without losing a wake:
      //  - never re-type an id that was VERIFIABLY announced (in the woken record → ALLPRESENT). This used
      //    to test the inbox, which is written before the wake, so a FAILED wake also read as announced
      //    and the message was never announced at all (GTM → podway dev twice, 2026-11-10);
      //  - stop after MAX_WAKE_TRIES attempts per id (a submit check that misreads a sent turn); the
      //    hourly open-inbox reminder (remindOpenMessages) still reaches the agent after that.
      `if [ "$NEW" = 0 ]; then echo "ALLPRESENT:1"; exit 0; fi\n` +
      (hookWait ? `echo "HOOKWAIT:1"; exit 0\n` : "") +
      `[ "$(grep -cxF '${freshIds[0]}' "$TR")" -ge ${MAX_WAKE_TRIES} ] && { echo "GAVEUP:1"; exit 0; }\n` +
      `printf '%s\\n' ${freshIds.map((i) => `'${i}'`).join(" ")} >> "$TR"\n` +
      `T="$(printf %s '${b64text}' | base64 -d)"; FRAG="$(printf %s "$T" | cut -c1-24)"\n` +
      wakeShell(target, pane) +
      `\nif [ "$OK" = 1 ]; then printf '%s\\n' ${ids.map((i) => `'${i}'`).join(" ")} >> "$W"; fi`;
    const out = await exec(provider, podId, script);
    // Announced before (or given up after MAX_WAKE_TRIES) → delivered; the open-inbox reminder covers the rest.
    if (out.includes("ALLPRESENT:1") || out.includes("GAVEUP:1")) return messages.map((m) => m.id);
    // Delivered only if the turn actually submitted; otherwise leave pending for a retry.
    return out.includes("SUBMIT:1") ? messages.map((m) => m.id) : [];
  } catch {
    return []; // never let a delivery failure escape the reconcile sweep
  }
}

/** Shell that echoes SEEN:<id> for each id already announced (woken record) or handled (msg-done).
 * Ids are validated to [A-Za-z0-9._-] upstream, so they are safe to inline. */
export function seenShell(ids: string[]): string {
  return ids.map((i) => `grep -qsxF '${i}' '${MSG_WOKEN}' '${MSG_DONE}' && echo 'SEEN:${i}'`).join("\n") + "\ntrue";
}

/**
 * Shell that prints "N OLDEST_SECONDS": the open inbox messages (not in msg-done) and the age of the oldest.
 * Inbox lines carry their "id" and "at" (bodies are JSON-escaped, so a quote-id-quote never appears inside one).
 */
export function openInboxShell(inbox = MSG_INBOX, done = MSG_DONE): string {
  return (
    `D='${done}'; [ -f "$D" ] || D=/dev/null; NOW=$(date +%s); N=0; OLD=0\n` +
    `while IFS= read -r L; do\n` +
    `  I=$(printf %s "$L" | sed -n 's/.*"id":"\\([^"]*\\)".*/\\1/p'); [ -n "$I" ] || continue\n` +
    `  grep -qxF "$I" "$D" && continue\n` +
    `  A=$(printf %s "$L" | sed -n 's/.*"at":"\\([^"]*\\)".*/\\1/p'); T=$(date -d "$A" +%s 2>/dev/null) || continue\n` +
    `  N=$((N+1)); [ $((NOW-T)) -gt $OLD ] && OLD=$((NOW-T))\n` +
    `done < '${inbox}'\n` +
    `echo "$N $OLD"`
  );
}

/** At most one open-inbox reminder per pod per this long, and only for messages at least this old. */
export const REMIND_EVERY_MS = 60 * 60_000;

/** The reminder line: count only, one line (the guidance lives in the runtime rules). */
export function formatReminderTurn(n: number, _oldestSec?: number): string {
  return `[podway] ${n} message${n === 1 ? "" : "s"} still open: podway msg inbox`;
}

/**
 * Busy agents never got back to their inbox: a wake that arrives mid-task is easy to lose, and two GTM
 * messages to podway dev sat unread for hours (2026-11-10). Once an hour (the caller rate-limits), if the
 * pod holds open messages older than REMIND_EVERY_MS, wake its MAIN agent with one reminder. "none" = no
 * old open message; "deferred" = the main window cannot take a turn now (retry soon); "sent" = verified;
 * "unsure" = typed but the submit check did not confirm it. Retrying "unsure" every 10 minutes piled reminders
 * up in a busy agent's queue (podway dev, 2026-11-12), so the caller waits the full hour after it.
 */
export async function remindOpenMessages(
  provider: SandboxProvider,
  podId: string,
  /** The pod's MAIN agent (agents[0]); its named window wins over the lowest index. */
  primary?: string,
): Promise<"sent" | "none" | "deferred" | "unsure"> {
  try {
    if (typeof provider.exec !== "function") return "none";
    const [n, oldest] = (await exec(provider, podId, `[ -s '${MSG_INBOX}' ] || { echo "0 0"; exit 0; }\n${openInboxShell()}`))
      .trim()
      .split(/\s+/)
      .map(Number);
    if (!n || !oldest || oldest * 1000 < REMIND_EVERY_MS) return "none";
    const main = await mainWindow(provider, podId, primary);
    if (!main) return "deferred";
    const pane = await exec(provider, podId, `tmux capture-pane -p -t main:${main} 2>/dev/null; ${HOOK_PROBE}`);
    if (!pane || !wakeTarget(pane) || hookWillDeliver(pane, pane.includes("HOOK:1"))) return "deferred";
    const b64 = Buffer.from(formatReminderTurn(n, oldest), "utf8").toString("base64");
    const out = await exec(provider, podId, `T="$(printf %s '${b64}' | base64 -d)"; FRAG="$(printf %s "$T" | cut -c1-24)"\n${wakeShell(main, pane)}`);
    return out.includes("SUBMIT:1") ? "sent" : "unsure";
  } catch {
    return "deferred";
  }
}

/** The roster file the pod's `podway msg` reads to resolve a human reference and to list
 * the fleet. On the persistent volume next to the in/outbox. */
export const MSG_FLEET = "/home/dev/.podway/fleet.json";

/**
 * Push the owner's fleet roster to the pod so `podway msg pods` and the CLI's local
 * resolution have a current list — the pod has no outbound credential, so the roster
 * comes down the poll the same way the fetch-plan does. base64 so a display name with
 * quotes/metacharacters is inert in the shell. Best-effort; never throws.
 */
export async function pushFleetRoster(
  provider: SandboxProvider,
  podId: string,
  fleet: PodRef[],
): Promise<void> {
  try {
    if (typeof provider.exec !== "function") return;
    // Mark the pod's own entry so its CLI excludes itself from a fuzzy match (you don't
    // message yourself), while still listing it in `podway msg pods`.
    const withSelf = fleet.map((p) => ({ ...p, self: p.id === podId }));
    const b64 = Buffer.from(JSON.stringify(withSelf), "utf8").toString("base64");
    await exec(
      provider,
      podId,
      `mkdir -p /home/dev/.podway && printf %s '${b64}' | base64 -d > '${MSG_FLEET}'`,
    );
  } catch {
    /* best-effort */
  }
}
