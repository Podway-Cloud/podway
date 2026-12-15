import { describe, it, expect, afterEach } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { AgentServer } from "../src/server.js";
import { credentialState } from "../src/signals.js";

/**
 * test:2, 2026-11-11: the owner cancelled a Codex "Sign in again" — its signin window closed, the live login
 * was untouched (scratch CODEX_HOME), but the pod kept serving the dead link as login-pending for 15 min,
 * so a WORKING Codex read as mid-sign-in. A reconnect whose signin window is gone has ended.
 */
const servers: AgentServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
});

async function until(fn: () => Promise<boolean>, ms = 15_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

describe("an abandoned Codex reconnect", () => {
  it("stops serving its link once the signin window is gone, and the valid login reads signed in", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pbcxabandon-"));
    const creds = path.join(dir, "auth.json");
    fs.writeFileSync(creds, JSON.stringify({ tokens: { access_token: "t", refresh_token: "r", id_token: "i" } }));
    const server = new AgentServer({
      sessionName: `pbcxabandon_${Date.now()}_${Math.floor(Math.random() * 1e6)}`,
      bootCommand: "bash --norc -c 'sleep 600'",
      host: "127.0.0.1",
      port: 0,
      tickMs: 300,
      exitForRestart: () => {},
      credential: { agent: "codex", path: creds },
    } as never);
    servers.push(server);
    const { port } = await server.listen();
    const internals = server as unknown as {
      reconnectInFlight: Map<string, unknown>;
      loginAttempts: Map<string, unknown>;
    };
    // A reconnect started 20 s ago (its window has since closed: there is none), with its link captured.
    // The live login never changed (the scratch login was cancelled): base hash = the file as it is.
    const base = credentialState("codex", creds);
    internals.reconnectInFlight.set("codex", { startedAt: Date.now() - 20_000, baseExpiry: base.expiresAt, baseHash: base.hash });
    const link = "https://auth.openai.com/oauth/authorize?code_challenge=x&state=y";
    internals.loginAttempts.set("codex", { value: link, issuedAt: Date.now() - 15_000, expiresAt: Date.now() + 14 * 60_000, running: true });
    const state = async () => {
      const h = (await (await fetch(`http://127.0.0.1:${port}/healthz`)).json()) as {
        agents?: { id: string; authState?: { state: string } }[];
      };
      return h.agents?.find((a) => a.id === "codex")?.authState?.state;
    };
    expect(await until(async () => (await state()) === "signed-in")).toBe(true);
  }, 30_000);
});
