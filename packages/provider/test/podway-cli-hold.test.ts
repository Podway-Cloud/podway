import { describe, it, expect, beforeEach } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const cli = process.env.PODWAY_CLI ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "pod-base", "podway");
let dir: string;
const holdsFile = () => path.join(dir, "holds.json");
const run = (...args: string[]) =>
  spawnSync("bash", [cli, ...args], {
    encoding: "utf8",
    // Port 9 (discard): the pod-agent is unreachable, so --list reads the hold file.
    env: { ...process.env, HOME: dir, PODWAY_UPDATE_HOLDS: holdsFile(), PODWAY_AGENT_PORT: "9" },
  });
const holds = () => (existsSync(holdsFile()) ? JSON.parse(readFileSync(holdsFile(), "utf8")).holds : []);

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "podway-hold-"));
});

describe("podway hold (update holds, afisha crawler 2026-10-28)", () => {
  it("hold -- cmd holds while the command runs, passes its exit code, and releases on exit", () => {
    // The command reads the hold file while it runs: the hold names the CLI's pid and the command.
    const r = run("hold", "--reason", "nightly crawl", "--", "bash", "-c", `cat "${holdsFile()}"; exit 7`);
    expect(r.status).toBe(7);
    const during = JSON.parse(r.stdout).holds;
    expect(during).toHaveLength(1);
    expect(during[0].reason).toBe("nightly crawl");
    expect(typeof during[0].pid).toBe("number");
    expect(Date.parse(during[0].until) - Date.parse(during[0].since)).toBe(24 * 3_600_000);
    expect(holds()).toEqual([]);
  });
  it("hold -- cmd --help runs the command instead of printing podway's usage", () => {
    const r = run("hold", "--", "echo", "--help");
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("--help\n");
  });
  it("--for makes a timed hold, capped at 24h; --list shows it; --release removes it", () => {
    expect(run("hold", "--for", "2h", "db migration").status).toBe(0);
    const [h] = holds();
    expect(Date.parse(h.until) - Date.parse(h.since)).toBe(2 * 3_600_000);
    expect(h.pid).toBeUndefined();
    expect(run("hold", "--list").stdout).toContain("db migration");
    expect(run("hold", "--for", "3d", "long").stderr).toContain("capped at 24h");
    expect(Date.parse(holds()[1].until) - Date.parse(holds()[1].since)).toBe(24 * 3_600_000);
    expect(run("hold", "--release", h.id).status).toBe(0);
    expect(holds().map((x: { reason: string }) => x.reason)).toEqual(["long"]);
    expect(run("hold", "--release").status).toBe(0);
    expect(holds()).toEqual([]);
  });
  it("rejects a bad duration, a missing reason, a missing command, an unknown id", () => {
    expect(run("hold", "--for", "soon", "x").status).not.toBe(0);
    expect(run("hold", "--for", "2h").status).not.toBe(0);
    expect(run("hold", "--").status).not.toBe(0);
    expect(run("hold").status).not.toBe(0);
    expect(run("hold", "--release", "nope").status).not.toBe(0);
  });
});
