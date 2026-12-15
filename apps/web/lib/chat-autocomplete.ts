/**
 * Composer autocomplete for the Agents chat (openspec agents-chat, design section 7): which list to open for
 * the text before the caret. Pure, so it is unit-tested without a browser.
 *
 * - "@gt"          → pods matching "gt"
 * - "@podway-gtm/c" → the agents of the pod "podway-gtm" matching "c"
 * - "#cr"          → channels matching "cr"
 * - "/de" at the very start of the message → commands
 */
export type AcQuery =
  | { kind: "pod"; q: string; start: number }
  | { kind: "agent"; pod: string; q: string; start: number }
  | { kind: "channel"; q: string; start: number }
  | { kind: "command"; q: string; start: number };

export const CHAT_COMMANDS = [
  { name: "decision", about: "Post a decision (it is pinned)" },
  { name: "ask", about: "Ask the agents a question" },
  { name: "summary", about: "Set \"where we are\" in the note" },
  { name: "invite", about: "Invite @pod-name/agent, then a reason" },
] as const;

export function acQuery(beforeCaret: string): AcQuery | null {
  const cmd = /^\/([a-z]*)$/.exec(beforeCaret);
  if (cmd) return { kind: "command", q: cmd[1]!, start: 0 };
  const m = /(^|[\s(,])([@#])([A-Za-z0-9._-]*)(?:\/([A-Za-z-]*))?$/.exec(beforeCaret);
  if (!m) return null;
  const start = m.index + m[1]!.length;
  if (m[2] === "#") return m[4] === undefined ? { kind: "channel", q: m[3]!.toLowerCase(), start } : null;
  if (m[4] !== undefined) return { kind: "agent", pod: m[3]!.toLowerCase(), q: m[4].toLowerCase(), start };
  return { kind: "pod", q: m[3]!.toLowerCase(), start };
}

/** Replace the token that starts at `start` (up to the caret) with `insert`. Returns the new text + caret. */
export function acInsert(text: string, caret: number, start: number, insert: string): { text: string; caret: number } {
  const next = text.slice(0, start) + insert + text.slice(caret);
  return { text: next, caret: start + insert.length };
}

/** "/decision Drop X" → { command: "decision", rest: "Drop X" }; a plain message → null. */
export function parseCommand(text: string): { command: string; rest: string } | null {
  const m = /^\/(decision|ask|summary|invite)(?:\s+([\s\S]*))?$/.exec(text.trim());
  return m ? { command: m[1]!, rest: (m[2] ?? "").trim() } : null;
}

/** "@" lists only the channel's members (null = every agent, #fleet); a pod with none of them is left out. */
export function memberPods<P extends { agents: { key: string }[] }>(pods: P[], members: string[] | null): P[] {
  if (!members) return pods;
  return pods.map((p) => ({ ...p, agents: p.agents.filter((a) => members.includes(a.key)) })).filter((p) => p.agents.length > 0);
}

/** The owner typing a plain yes while a charter or gate ask is open: only the Approve click counts, so the
 * composer says so (#sail-collab, 2026-11-05: a typed "Approve" did nothing). */
export const APPROVE_WORDS = /^\s*(approved?|ok(ay)?|yes|yep|lgtm|go( ahead)?|ship it|confirm(ed)?)(?=$|[\s.,!])/i;
