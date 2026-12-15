import { describe, it, expect, afterEach } from "vitest";
import http from "node:http";
import { AgentServer } from "../src/server.js";

/** /agent/input for Codex: the pasted address goes to the pod's codex login listener on 127.0.0.1:1455
 * (faked here), never into a pane; anything that is not that address is refused before any request. */
const servers: AgentServer[] = [];
let listener: http.Server | null = null;
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  if (listener) await new Promise((r) => listener!.close(r));
  listener = null;
});

async function start(): Promise<string> {
  const server = new AgentServer({
    sessionName: `pbcodexpaste_${Date.now()}_${Math.floor(Math.random() * 1e6)}`,
    bootCommand: "bash --norc",
    host: "127.0.0.1",
    port: 0,
    tickMs: 500,
    exitForRestart: () => {},
  });
  servers.push(server);
  return `http://127.0.0.1:${(await server.listen()).port}`;
}

async function fakeCodexLogin(state: string): Promise<string[]> {
  const hits: string[] = [];
  listener = http.createServer((req, res) => {
    hits.push(req.url ?? "");
    const u = new URL(req.url ?? "/", "http://x");
    if (u.searchParams.get("state") !== state) return void res.writeHead(400).end("State mismatch");
    res.writeHead(302, { Location: "http://localhost:1455/success" }).end();
  });
  await new Promise<void>((resolve, reject) => {
    listener!.once("error", reject);
    listener!.listen(1455, "127.0.0.1", resolve);
  });
  return hits;
}

const paste = async (base: string, text: string) => {
  const r = await fetch(`${base}/agent/input`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agent: "codex", text }),
  });
  return { status: r.status, body: (await r.json()) as { ok: boolean; error?: string } };
};

describe("/agent/input — Codex paste the link", () => {
  it("forwards the callback to 127.0.0.1:1455 (ok), reports a wrong state, and refuses other text", async () => {
    const hits = await fakeCodexLogin("S1");
    const base = await start();
    expect(await paste(base, "http://localhost:1455/auth/callback?code=C1&state=S1")).toEqual({ status: 200, body: { ok: true } });
    expect(await paste(base, "http://127.0.0.1:1455/auth/callback?code=C1&state=OLD")).toEqual({
      status: 400,
      body: { ok: false, error: "state_mismatch" },
    });
    expect(await paste(base, "http://evil.example:1455/auth/callback?code=C1&state=S1")).toEqual({
      status: 400,
      body: { ok: false, error: "invalid" },
    });
    // ok → codex's 302 to its own /success is followed once (so `codex login` exits); a wrong state is not.
    expect(hits).toEqual(["/auth/callback?code=C1&state=S1", "/success", "/auth/callback?code=C1&state=OLD"]);
  });
});
