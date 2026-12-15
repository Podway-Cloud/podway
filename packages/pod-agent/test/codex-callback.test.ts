import { describe, it, expect, afterEach } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { forwardCodexCallback } from "../src/codex-callback.js";

/** A fake `codex login` listener (the real one is codex-rs/login/src/server.rs on 127.0.0.1:1455). */
let server: http.Server | null = null;
async function fakeListener(state: string, onExchange: "ok" | "fail" = "ok"): Promise<{ url: (c: string, s: string) => string; hits: string[] }> {
  const hits: string[] = [];
  server = http.createServer((req, res) => {
    hits.push(req.url ?? "");
    const u = new URL(req.url ?? "/", "http://x");
    if (u.pathname !== "/auth/callback") return void res.writeHead(404).end();
    if (u.searchParams.get("state") !== state) return void res.writeHead(400).end("State mismatch");
    if (onExchange === "fail") return void res.writeHead(200, { "content-type": "text/html" }).end("<p>Token exchange failed: invalid_grant</p>");
    res.writeHead(302, { Location: "http://localhost:1455/success" }).end();
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return { url: (c, s) => `http://127.0.0.1:${port}/auth/callback?code=${c}&state=${s}`, hits };
}
afterEach(async () => {
  if (server) await new Promise((r) => server!.close(r));
  server = null;
});

describe("forwardCodexCallback — replays the pasted link to the pod's codex login", () => {
  it("signs in when the state matches (codex redirects to /success)", async () => {
    const f = await fakeListener("S1");
    expect(await forwardCodexCallback({ code: "C1", state: "S1" }, f.url("C1", "S1"))).toEqual({ ok: true });
    expect(f.hits).toEqual(["/auth/callback?code=C1&state=S1"]);
  });

  it("reports state_mismatch for a link from another attempt", async () => {
    const f = await fakeListener("S1");
    expect(await forwardCodexCallback({ code: "C1", state: "OLD" }, f.url("C1", "OLD"))).toEqual({ ok: false, error: "state_mismatch" });
  });

  it("reports expired when the code no longer works, or when no login is waiting", async () => {
    const f = await fakeListener("S1", "fail");
    expect(await forwardCodexCallback({ code: "C1", state: "S1" }, f.url("C1", "S1"))).toEqual({ ok: false, error: "expired" });
    const port = (server!.address() as AddressInfo).port;
    await new Promise((r) => server!.close(r));
    server = null;
    expect(await forwardCodexCallback({ code: "C1", state: "S1" }, `http://127.0.0.1:${port}/auth/callback?code=C1&state=S1`)).toEqual({
      ok: false,
      error: "expired",
    });
  });

  it("follows codex's redirect to its own /success page once, so `codex login` exits (owner's test:2 sign-in)", async () => {
    const hits: string[] = [];
    let exited = false;
    server = http.createServer((req, res) => {
      hits.push(req.url ?? "");
      const port = (server!.address() as AddressInfo).port;
      if ((req.url ?? "").startsWith("/auth/callback")) return void res.writeHead(302, { Location: `http://localhost:${port}/success?id_token=x` }).end();
      if ((req.url ?? "").startsWith("/success")) {
        exited = true; // the real server shuts down only after /success is loaded
        return void res.writeHead(200).end("ok");
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    expect(await forwardCodexCallback({ code: "C", state: "S" }, `http://127.0.0.1:${port}/auth/callback?code=C&state=S`)).toEqual({ ok: true });
    expect(hits).toEqual(["/auth/callback?code=C&state=S", "/success?id_token=x"]);
    expect(exited).toBe(true);
  });

  it("never follows a redirect to another host or port", async () => {
    const hits: string[] = [];
    server = http.createServer((req, res) => {
      hits.push(req.url ?? "");
      res.writeHead(302, { Location: hits.length === 1 ? "http://evil.example/steal" : "http://127.0.0.1:1/x" }).end();
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    for (let i = 0; i < 2; i++)
      expect(await forwardCodexCallback({ code: "C", state: "S" }, `http://127.0.0.1:${port}/auth/callback?code=C&state=S`)).toEqual({ ok: true });
    expect(hits).toEqual(["/auth/callback?code=C&state=S", "/auth/callback?code=C&state=S"]);
  });
});

