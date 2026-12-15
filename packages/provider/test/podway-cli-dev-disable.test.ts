import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawn } from "node:child_process";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ogo.co.il dev (2026-10-29): `podway dev disable` always asked the agent to STOP the dev server, and the
// stop frees :3000 — killing the owner's own production server, the very reason to disable.
const cli = process.env.PODWAY_CLI ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "pod-base", "podway");
let dir: string;
let server: http.Server;
let stops: number;
let port: number;

beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "podway-devdis-"));
  stops = 0;
  server = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/dev") stops++;
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterEach(() => new Promise<void>((r) => server.close(() => r())));

function disable(pidfile: string): Promise<number> {
  return new Promise((resolve) => {
    const p = spawn("bash", [cli, "dev", "disable"], {
      env: { ...process.env, HOME: dir, PODWAY_AGENT_PORT: String(port), PODWAY_DEV_PIDFILE: pidfile, PODWAY_DEV_DISABLED: path.join(dir, "disabled") },
    });
    p.on("exit", (code) => resolve(code ?? 1));
  });
}

describe("podway dev disable", () => {
  it("does NOT ask the agent to stop anything when podway's dev server isn't running", async () => {
    expect(await disable(path.join(dir, "no-such.pid"))).toBe(0);
    expect(stops).toBe(0);
    expect(existsSync(path.join(dir, "disabled"))).toBe(true);
  });
  it("stops podway's dev server first when it IS running (fresh pidfile, live pid)", async () => {
    const pidfile = path.join(dir, "dev.pid");
    writeFileSync(pidfile, `${process.pid}\n`);
    expect(await disable(pidfile)).toBe(0);
    expect(stops).toBe(1);
  });
});
