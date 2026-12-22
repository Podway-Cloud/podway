import type { SandboxProvider } from "@podway/provider";
import { capturePaneShell } from "@podway/shared/pane";
import { exec, safeSlug, wakeShell, wakeTarget, hookWillDeliver, HOOK_PROBE, WAKE_MAX } from "./agent-messaging.js";

/**
 * The pod side of Agents chat, on the same rail as pod messages: the pod appends to a chat outbox the
 * reconcile poll drains, reads channels from files the poll pushes (the pod has no outbound credential),
 * and is woken by ONE framed line typed into the addressed agent's own window. A post's text is never put
 * into that line or any shell string: only validated channel names and the owner's pod names are.
 */

export const CHAT_DIR = "/home/dev/.podway/chat";
export const CHAT_OUTBOX = "/home/dev/.podway/chat-outbox.jsonl";
/** Ids of posts the pod has already been woken for — the cost guard against re-typing a wake. */
const WOKEN = `${CHAT_DIR}/.woken`;
/** A pushed channel file stays under this, so one exec argument never nears the 128 KB limit. */
const MAX_FILE_B64 = 96_000;

export interface PushedMessage {
  id: string;
  at: string;
  from: string;
  type: string;
  text: string;
  replyTo?: string | null;
  forYou?: boolean;
  /** This pod's agents the post is for ("claude-code" | "codex"). */
  for?: string[];
}
export interface PushedChannel {
  name: string;
  kind: string;
  status: string;
  goal: string | null;
  doneWhen: string | null;
  members: string[];
  messages: PushedMessage[];
  /** The state-of-the-goal note, members shown as "pod-name/agent". */
  note?: {
    where: string | null; whereAt: string | null; results: string | null; working: Record<string, string>; deadEnds: { what: string; why: string; link?: string; by: string; at: string }[];
    cards?: Record<string, { status: string; metric?: string; next?: string; owner?: string; by: string; at: string }>;
    quiet?: Record<string, string>;
  };
  ownerAsks?: { id: string; text: string }[];
  charter?: unknown;
  me?: Record<string, string>;
}

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

/** Write index.json + one <name>.jsonl per channel. base64 so any text is inert in the shell. Never throws. */
export async function pushChatFiles(provider: SandboxProvider, podId: string, channels: PushedChannel[]): Promise<void> {
  try {
    if (typeof provider.exec !== "function") return;
    const index = channels.map(({ messages, ...c }) => ({ ...c, last: messages.at(-1)?.id ?? null }));
    const parts = [`mkdir -p '${CHAT_DIR}' && printf %s '${b64(JSON.stringify(index))}' | base64 -d > '${CHAT_DIR}/index.json'`];
    for (const c of channels) {
      let msgs = c.messages;
      let body = b64(msgs.map((m) => JSON.stringify(m)).join("\n") + "\n");
      while (body.length > MAX_FILE_B64 && msgs.length > 1) {
        msgs = msgs.slice(Math.ceil(msgs.length / 4)); // drop the oldest quarter until it fits
        body = b64(msgs.map((m) => JSON.stringify(m)).join("\n") + "\n");
      }
      parts.push(`printf %s '${body}' | base64 -d > '${CHAT_DIR}/${safeSlug(c.name)}.jsonl'`);
    }
    // One exec per channel file: keeps every argument small.
    for (const p of parts) await exec(provider, podId, p);
  } catch {
    /* best-effort: the next poll pushes again */
  }
}

/** Write the agent's digest file (`podway chat digest` prints it). base64 → inert in the shell. Never throws. */
export async function pushChatDigest(provider: SandboxProvider, podId: string, agent: string, text: string): Promise<boolean> {
  try {
    if (typeof provider.exec !== "function") return false;
    const a = agent === "codex" ? "codex" : "claude-code";
    await exec(provider, podId, `mkdir -p '${CHAT_DIR}' && printf %s '${b64(text)}' | base64 -d > '${CHAT_DIR}/digest-${a}.txt'`);
    return true;
  } catch {
    return false;
  }
}

/** The digest line: one short line (owner, 2026-11-12) — the digest file itself carries the guidance. */
export function formatChatDigestTurn(channels: { name: string; count: number }[]): string {
  const n = channels.reduce((s, c) => s + c.count, 0);
  const line = `[podway] chat: ${n} new post${n === 1 ? "" : "s"} in ${channels.map((c) => `#${safeSlug(c.name)}`).join(", ")}: podway chat digest`;
  return line.length <= WAKE_MAX ? line : `[podway] chat: ${n} new post${n === 1 ? "" : "s"}: podway chat digest`;
}

/** How a chat post reads well to the owner and avoids an echo chamber (owner, 2026-11-06) — in every wake and digest. */
export const CHAT_STYLE =
  "Keep working on your own task list — never wait for the room. Post only what changes what someone else would do (a result with a link the owner can open, a finding, a dead end, a hand-off). " +
  "Write for a human on a phone — short paragraphs, a list for 3+ items, **bold** the key number, at most ~8 lines (link long detail). " +
  'Push back first: before you agree with the owner or another agent, state the strongest objection or risk (or "No objection: <why>"); challenge numbers and assumptions; never open with agreement or praise. ' +
  "A review-request addressed to you: answer it with 'podway chat post #ch --type review --reply <its id> \"what you re-checked\"' by its due time. " +
  "Keep your workstream card current when its state changes (podway chat card); the owner reads the cards, not the chat.";

/** The wake line: ONE short line (owner, 2026-11-12). Long framed turns wrapped, folded or got cut off in
 * the box and piled up unsent; the guidance now lives in the runtime rules and in `podway chat read`. */
export function formatChatWakeTurn(wakes: { channel: string; from: string }[]): string {
  const chans = [...new Set(wakes.map((w) => safeSlug(w.channel)))];
  const n = wakes.length;
  const first = chans[0] ?? "fleet";
  const posts = `[podway] chat: ${n} post${n === 1 ? "" : "s"} for you`;
  // Longest first, until one fits a single line; the last never fails (`podway chat read` lists the channels).
  const lines = [`${posts} in ${chans.map((c) => `#${c}`).join(", ")}: podway chat read #${first}`, `${posts}: podway chat read #${first}`, `${posts}: podway chat read`];
  return lines.find((l) => l.length <= WAKE_MAX) ?? lines[2]!;
}

/**
 * Wake ONE agent on a pod: the main agent (agents[0]) lives in the lowest-index window, an added agent in the
 * window named after it (multi-agent-pods; tmux keeps a `-n` name). Deferred (false) when that window cannot
 * take a turn — busy, a shell, or a dialog the owner must answer. Marked woken only on a verified submit, and
 * never re-typed for ids the pod already recorded (the cost guard message delivery learned the hard way).
 */
export async function deliverChatWake(
  provider: SandboxProvider,
  podId: string,
  agent: string,
  primary: string | undefined,
  wakes: { messageId: string; channel: string; from: string }[],
  turnText?: string,
): Promise<boolean> {
  if (!wakes.length) return false;
  try {
    if (typeof provider.exec !== "function") return false;
    const ids = wakes.map((w) => w.messageId).filter((id) => /^[A-Za-z0-9._-]{1,140}$/.test(id));
    const turn = b64(turnText ?? formatChatWakeTurn(wakes));
    const record =
      `W='${WOKEN}'; mkdir -p '${CHAT_DIR}'; touch "$W"; exec 9>>"$W.lock"; flock -w 20 9 2>/dev/null; NEW=0\n` +
      ids.map((id) => `grep -qxF '${agent}:${id}' "$W" || { echo '${agent}:${id}' >> "$W"; NEW=1; }`).join("\n") +
      `\nexec 9>&-\nif [ "$NEW" = 0 ]; then echo "ALLPRESENT:1"; exit 0; fi\n`;
    if (agent === "codex" && (primary ?? "") === "codex") {
      // The owner's ChatGPT-app session runs in the Codex remote-control daemon (no tmux): post the turn there.
      const out = await exec(provider, podId, `${record}R="$(printf %s '${turn}' | base64 -d | podway __codex-turn 2>/dev/null)"; echo "$R"`);
      if (out.includes("ALLPRESENT:1") || out.includes("CODEX:1")) return true;
      // Busy or no app session → fall through to the terminal window (the ids are recorded: un-record them).
      await exec(provider, podId, `sed -i ${ids.map((id) => `-e '/^${agent}:${id}$/d'`).join(" ")} '${WOKEN}' 2>/dev/null`);
      if (out.includes("CODEX:BUSY")) return false;
    }
    const list = await exec(provider, podId, "tmux list-windows -t main -F '#{window_index}\t#{window_name}' 2>/dev/null");
    const windows = list
      .split("\n")
      .map((l) => l.split("\t"))
      .filter((p) => p[0] && /^\d+$/.test(p[0].trim()))
      .map((p) => ({ index: Number(p[0]), name: (p[1] ?? "").trim() }))
      .sort((a, b) => a.index - b.index);
    const isMain = agent === (primary ?? "claude-code");
    const target = isMain ? windows[0] : windows.find((w) => w.name === agent);
    if (!target) return false;
    const pane = await exec(provider, podId, `${capturePaneShell(String(target.index))}; ${HOOK_PROBE}`);
    // A busy Claude with the inbox Stop hook gets the wake from the hook at the end of its turn.
    if (!pane || !wakeTarget(pane)) return false;
    if (hookWillDeliver(pane, pane.includes("HOOK:1"))) {
      // Claude's hooks wake it and record the ids; delivered once every id is recorded.
      const seen = await exec(provider, podId, ids.map((id) => `grep -qxF '${agent}:${id}' '${WOKEN}' || echo MISSING`).join("\n"));
      return !seen.includes("MISSING");
    }
    const out = await exec(
      provider,
      podId,
      `${record}T="$(printf %s '${turn}' | base64 -d)"; FRAG="$(printf %s "$T" | cut -c1-24)"\n${wakeShell(String(target.index), pane)}\n` +
        `[ "$OK" = 1 ] || sed -i ${ids.map((id) => `-e '/^${agent}:${id}$/d'`).join(" ")} "$W" 2>/dev/null`,
    );
    return out.includes("ALLPRESENT:1") || out.includes("SUBMIT:1");
  } catch {
    return false;
  }
}

/**
 * Does the pod's `podway` CLI have the chat commands? An older release (images before bundle 0.8.82) has
 * none, so a wake telling its agent to run `podway chat digest` only produced "unknown command 'chat'"
 * (bug report f2139bcb, ogo.co.il prod, 2026-11-05). False ONLY on a positive "no chat" answer: a pod that
 * can't be asked (no exec, an error) keeps today's behaviour.
 */
export async function podHasChatCli(provider: SandboxProvider, podId: string): Promise<boolean> {
  const out = await exec(provider, podId, `P=$(command -v podway); if [ -n "$P" ] && ! grep -q '^cmd_chat_channels()' "$P"; then echo NOCHAT; fi`);
  return !out.includes("NOCHAT");
}
