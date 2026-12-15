import { describe, it, expect } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { currentBundleId } from "../src/server.js";

// App bundles (fast-ship-loop D4): /healthz reports the bundle this pod-agent runs, so applyBundle can
// confirm a switch and roll back when the new bundle does not come up.
describe("currentBundleId", () => {
  it("reads the current release's VERSION, trimmed", () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pa-bundle-")), "VERSION");
    fs.writeFileSync(f, "0123456789abcdef\n");
    expect(currentBundleId(f)).toBe("0123456789abcdef");
  });
  it("is null on an image without releases, or an empty VERSION", () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "pa-bundle-"));
    expect(currentBundleId(path.join(d, "missing"))).toBeNull();
    fs.writeFileSync(path.join(d, "VERSION"), "\n");
    expect(currentBundleId(path.join(d, "VERSION"))).toBeNull();
  });
});

// /healthz names the bundle this process STARTED from (2026-11-03): between a switch and the restart the
// old pod-agent must not report the new bundle, or a restart that silently failed would pass the check.
import { afterEach } from "vitest";
import { AgentServer } from "../src/server.js";

const servers: AgentServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
});

describe("/healthz bundleId", () => {
  it("stays the bundle the process started from when current/VERSION changes under it", async () => {
    const version = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pa-started-")), "VERSION");
    fs.writeFileSync(version, "aaaaaaaaaaaaaaaa\n");
    const server = new AgentServer({
      sessionName: `pastarted_${Date.now()}_${Math.floor(Math.random() * 1e6)}`,
      bootCommand: "bash --norc",
      host: "127.0.0.1",
      port: 0,
      tickMs: 300,
      exitForRestart: () => {},
      bundleVersionPath: version,
    } as never);
    servers.push(server);
    const { port } = await server.listen();
    const read = async () => ((await (await fetch(`http://127.0.0.1:${port}/healthz`)).json()) as { bundleId: string | null }).bundleId;
    expect(await read()).toBe("aaaaaaaaaaaaaaaa");
    fs.writeFileSync(version, "bbbbbbbbbbbbbbbb\n"); // a switch lands; this process has not restarted
    expect(await read()).toBe("aaaaaaaaaaaaaaaa");
  }, 20_000);
});
