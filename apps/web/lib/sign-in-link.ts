/**
 * Spot an agent's sign-in link among the urls the terminal knows (OSC 8 links + the pod's links),
 * so the phone gets one big "Open sign-in link" button — it works even when the agent's box cuts
 * the url off on a narrow screen. Same shapes the pod-agent matches (`AUTH_URL_RE`).
 */
export interface SignInLink {
  url: string;
  agent: "Claude" | "Codex";
}

const CLAUDE_RE = /^https:\/\/(claude\.(com|ai)|[a-z.]*anthropic\.com)\/\S*(oauth|login)/i;
const CODEX_RE = /^https:\/\/auth\.openai\.com\/\S*/i;

/** A Claude OAuth url is usable only once complete (the TUI paints it over several rows). Claude Code
 * 2.1.330's short link (`claude.ai/oauth/authorize?<token>`: a 2-char scope mask + the
 * 43-char code_challenge, 45 chars) is complete only at full length. Same rule as the pod-agent's
 * isCompleteAuthUrl. */
const SHORT_RE = /^https:\/\/claude\.ai\/oauth\/authorize\?([^=&]*)$/;
const complete = (u: string) => {
  const short = SHORT_RE.exec(u);
  if (short) return /^[A-Za-z0-9_-]{45}$/.test(short[1]);
  return !/oauth/i.test(u) || (/[?&]redirect_uri=/.test(u) && /[?&]state=/.test(u));
};

/** The first (newest-first input) sign-in link, or null. */
export function signInLink(urls: readonly string[]): SignInLink | null {
  for (const url of urls) {
    if (CLAUDE_RE.test(url) && complete(url)) return { url, agent: "Claude" };
    if (CODEX_RE.test(url)) return { url, agent: "Codex" };
  }
  return null;
}
