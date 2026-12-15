/**
 * Codex browser sign-in on a pod (agent-credentials: Codex "Paste the link"). `codex login` waits on
 * http://127.0.0.1:1455/auth/callback inside the pod; ChatGPT sends the owner's browser there, which fails
 * on the owner's device. The owner copies that address and pastes it in podway, and the pod-agent replays
 * ONLY its code + state to the pod's own listener.
 *
 * Strict on purpose: this text reaches a request inside the pod, so only the exact callback address is
 * accepted — never another host, port, path or scheme. Extra parameters are ignored, never forwarded: the
 * real ChatGPT return carries `scope=…` too (owner's first real test, 2026-11-10, was refused for it).
 * Only code + state ever reach the listener. Codex itself checks state.
 */
export interface CodexCallback {
  code: string;
  state: string;
}

const VALUE_RE = /^[A-Za-z0-9._~-]{1,2048}$/;
const HOSTS = new Set(["127.0.0.1", "localhost"]);

function fromParams(p: URLSearchParams): CodexCallback | null {
  if (p.getAll("code").length !== 1 || p.getAll("state").length !== 1) return null;
  const code = p.get("code") ?? "";
  const state = p.get("state") ?? "";
  return VALUE_RE.test(code) && VALUE_RE.test(state) ? { code, state } : null;
}

/** The pasted text → { code, state }, or null when it is not the callback address. */
export function parseCodexCallback(text: string): CodexCallback | null {
  const t = text.trim();
  if (!t || t.length > 8192 || /\s/.test(t)) return null;
  // A bare query ("?code=…&state=…" or "code=…&state=…").
  if (/^\??code=|^\??state=/.test(t)) return fromParams(new URLSearchParams(t.replace(/^\?/, "")));
  let u: URL;
  try {
    u = new URL(t);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" || !HOSTS.has(u.hostname) || u.port !== "1455") return null;
  if (u.pathname !== "/auth/callback" || u.username || u.password || u.hash) return null;
  return fromParams(u.searchParams);
}

/** The ONLY address the pod-agent calls with it. */
export function codexCallbackUrl(c: CodexCallback): string {
  return `http://127.0.0.1:1455/auth/callback?code=${encodeURIComponent(c.code)}&state=${encodeURIComponent(c.state)}`;
}

/** Why a forwarded callback did not sign Codex in — the cockpit turns these into owner copy. */
export type CodexCallbackError = "invalid" | "state_mismatch" | "expired" | "error";
