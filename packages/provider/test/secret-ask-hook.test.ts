import { describe, it, expect } from "vitest";
import { spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HOOK = new URL("../pod-base/hooks/secret-ask.py", import.meta.url).pathname;

/** Run the hook against a fake pod-agent; resolve with the keys it requested. */
async function run(opts: { reply: string; codex?: boolean; set?: string[]; requested?: string[] }): Promise<string[]> {
  const got: string[] = [];
  const server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => { if (req.url === "/secret-request") got.push(JSON.parse(b).key); res.end("{}"); });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "secret-ask-"));
  fs.writeFileSync(path.join(h, "secrets.env"), (opts.set ?? []).map((k) => `${k}=x`).join("\n"));
  fs.writeFileSync(path.join(h, "req.json"), JSON.stringify((opts.requested ?? []).map((key) => ({ key }))));
  const transcript = path.join(h, "t.jsonl");
  fs.writeFileSync(transcript, [
    { type: "user", message: { role: "user", content: "set up the app" } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: opts.reply }] } },
  ].map((l) => JSON.stringify(l)).join("\n") + "\n");
  const args = opts.codex ? [HOOK, JSON.stringify({ type: "agent-turn-complete", "last-assistant-message": opts.reply })] : [HOOK];
  const env = { ...process.env, PODWAY_AGENT_PORT: String(port), PODWAY_SECRETS_ENV: path.join(h, "secrets.env"), PODWAY_SECRET_REQUESTS: path.join(h, "req.json") };
  await new Promise<void>((resolve) => {
    const p = spawn("python3", args, { env });
    if (!opts.codex) p.stdin.end(JSON.stringify({ transcript_path: transcript }));
    else p.stdin.end();
    p.on("close", () => resolve());
  });
  server.close();
  return got;
}

const ASK = "Add OPENAI_API_KEY and SMTP_PASSWORD here: https://podway.io/dashboard/pods/x?tab=secrets";

describe("secret-ask hook: a key asked for in chat becomes a Secrets-tab request", () => {
  it("requests each named key from a Claude reply", async () => {
    expect(await run({ reply: ASK })).toEqual(["OPENAI_API_KEY", "SMTP_PASSWORD"]);
  });
  it("works as the Codex notify program", async () => {
    expect(await run({ reply: ASK, codex: true })).toEqual(["OPENAI_API_KEY", "SMTP_PASSWORD"]);
  });
  it("skips keys already set or already requested", async () => {
    expect(await run({ reply: ASK, set: ["OPENAI_API_KEY"], requested: ["SMTP_PASSWORD"] })).toEqual([]);
  });
  it("ignores upper-case names when the reply does not point at the Secrets tab", async () => {
    expect(await run({ reply: "I set NODE_ENV and read DATABASE_URL from the app." })).toEqual([]);
  });
});
