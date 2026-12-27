import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SYNC_APP_KEYS } from "../src/app-secrets.js";

// Runs the real shell step; only `docker compose config` is faked (two services on the app's image, one not).
let dir: string;
const keys = () => readFileSync(path.join(dir, ".podway/app-keys.env"), "utf8");
const override = () => path.join(dir, "compose.override.yaml");
const run = (secrets: string) => {
  writeFileSync(path.join(dir, "secrets.env"), secrets);
  return execFileSync("bash", ["-c", `${SYNC_APP_KEYS}\necho "changed=$keys_changed svcs="$svcs`], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, HOME: dir, APP_SERVICE: "app", PODWAY_SECRETS_ENV: path.join(dir, "secrets.env"), PATH: `${dir}/bin:${process.env.PATH}` },
  }).trim();
};

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "appkeys-"));
  mkdirSync(path.join(dir, "bin"));
  const cfg = JSON.stringify({ services: { app: { image: "x:1" }, worker: { image: "x:1" }, db: { image: "pg" } } });
  writeFileSync(path.join(dir, "bin/docker"), `#!/bin/sh\necho '${cfg}'\n`);
  chmodSync(path.join(dir, "bin/docker"), 0o755);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("SYNC_APP_KEYS (Secrets tab → the app's container)", () => {
  it("passes the owner's keys literally, and never the platform's or the admin password", () => {
    const out = run("ADMIN_PASSWORD='pw'\nOPENAI_API_KEY='a$b\"c#d'\nPODWAY_AGENT_CLAUDE_OAUTH_TOKEN='tok'\nQUOTE='it'\\''s'\n");
    expect(out).toBe("changed=1 svcs=app worker");
    expect(keys()).toBe("OPENAI_API_KEY=a$b\"c#d\nQUOTE=it's\n");
    expect(statSync(path.join(dir, ".podway/app-keys.env")).mode & 0o777).toBe(0o600);
    expect(readFileSync(override(), "utf8")).not.toContain("  db:");
  });

  it("asks for new containers only when a key changed, and when the last one is removed", () => {
    run("A_KEY='1'\n");
    expect(run("A_KEY='1'\n")).toBe("changed= svcs=app worker");
    expect(run("A_KEY='2'\n")).toContain("changed=1");
    expect(run("\n")).toContain("changed=1");
    expect(keys()).toBe("");
  });

  it("does nothing on a pod without own keys, and leaves the owner's override file alone", () => {
    expect(run("ADMIN_PASSWORD='pw'\n")).toBe("changed= svcs=");
    expect(existsSync(override())).toBe(false);
    writeFileSync(override(), "services: {}\n");
    expect(run("A_KEY='1'\n")).toBe("changed= svcs=");
    expect(readFileSync(override(), "utf8")).toBe("services: {}\n");
  });
});
