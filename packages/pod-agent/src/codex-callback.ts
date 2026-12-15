import http from "node:http";
import { codexCallbackUrl, type CodexCallback, type CodexCallbackError } from "@podway/shared";

/**
 * Replay the owner's pasted Codex callback to the `codex login` listener INSIDE this pod (agent-credentials:
 * Codex "Paste the link"). One GET to 127.0.0.1:1455 — never another address (the caller parsed the text
 * with parseCodexCallback, and the URL is rebuilt here from code + state only). Codex checks state and
 * exchanges the code itself. Never logs the code or the URL.
 *
 * On success `codex login` answers 302 to its own /success page and exits only after a browser loads it, so
 * the forward follows that redirect ONCE — only to a path on the same 127.0.0.1/localhost port, never another
 * host (a hosted page means codex already exited). Without it the login kept running and the cockpit sat on
 * "Signing in…" (the owner's first real sign-in on test:2, 2026-11-11).
 *
 * What `codex login` answers (codex-rs/login/src/server.rs): a redirect on success; 400 "State mismatch"
 * for a link from another attempt (the listener keeps waiting); an HTML error page when the exchange fails
 * (an old or used code — the login then exits); nothing listening when no login is waiting.
 */
export async function forwardCodexCallback(
  cb: CodexCallback,
  url = codexCallbackUrl(cb),
  timeoutMs = 20_000,
): Promise<{ ok: true } | { ok: false; error: CodexCallbackError }> {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs, agent: false }, (res) => {
      const status = res.statusCode ?? 0;
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (d: string) => {
        if (body.length < 64_000) body += d;
      });
      res.on("end", () => {
        if (status >= 300 && status < 400) return void followLocalRedirect(url, res.headers.location).then(() => resolve({ ok: true }));
        if (status === 400 && /state mismatch/i.test(body)) return resolve({ ok: false, error: "state_mismatch" });
        if (/token.exchange|invalid_grant|expired/i.test(body)) return resolve({ ok: false, error: "expired" });
        resolve({ ok: false, error: "error" });
      });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (e: NodeJS.ErrnoException) =>
      resolve({ ok: false, error: e.code === "ECONNREFUSED" ? "expired" : "error" }),
    );
  });
}

/** GET a redirect target once if it is a path on the SAME local listener (127.0.0.1/localhost, same port). */
async function followLocalRedirect(from: string, location: string | undefined, timeoutMs = 5_000): Promise<void> {
  if (!location) return;
  let target: URL;
  try {
    target = new URL(location, from);
  } catch {
    return;
  }
  const origin = new URL(from);
  if (target.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(target.hostname) || target.port !== origin.port) return;
  await new Promise<void>((done) => {
    const req = http.get(`http://127.0.0.1:${origin.port}${target.pathname}${target.search}`, { timeout: timeoutMs, agent: false }, (res) => {
      res.resume();
      res.on("end", () => done());
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", () => done());
  });
}
