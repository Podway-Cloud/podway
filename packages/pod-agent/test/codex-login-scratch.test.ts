import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loginCommandFor } from "../src/boot.js";

/**
 * `codex login` deletes $CODEX_HOME/auth.json the moment it starts (seen on test:2, 2026-11-10), so a
 * "Sign in again" the owner abandoned signed a working Codex out. Every Codex login now runs in a scratch
 * CODEX_HOME; the live auth.json changes only after a login that exited 0 with a file that parses.
 */
function setup(result: "cancel" | "ok" | "garbage") {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cxhome-"));
  fs.mkdirSync(path.join(home, ".codex"));
  const live = path.join(home, ".codex", "auth.json");
  fs.writeFileSync(live, '{"old":true}');
  const fake = path.join(home, "fake-codex");
  // Like the real CLI: wipe $CODEX_HOME/auth.json first, then finish (or not).
  fs.writeFileSync(
    fake,
    `#!/bin/bash\nrm -f "\${CODEX_HOME:-$HOME/.codex}/auth.json"\n` +
      (result === "cancel" ? "exit 1\n" : result === "ok" ? 'echo \'{"new":true}\' > "$CODEX_HOME/auth.json"\n' : 'echo nope > "$CODEX_HOME/auth.json"\n'),
    { mode: 0o755 },
  );
  return { home, live, fake };
}

const run = (home: string, cmd: string) =>
  spawnSync("timeout", ["8", "bash", "-c", cmd], { env: { ...process.env, HOME: home }, encoding: "utf8" });

describe("Codex login in a scratch CODEX_HOME", () => {
  for (const mode of ["browser", "device"] as const) {
    it(`${mode}: a cancelled login leaves the live auth.json untouched and no scratch dir`, () => {
      const { home, live, fake } = setup("cancel");
      run(home, loginCommandFor("codex", mode, fake));
      expect(fs.readFileSync(live, "utf8")).toBe('{"old":true}');
      expect(fs.readdirSync(path.join(home, ".podway", "codex-login"))).toEqual([]);
    });
  }

  it("a successful login replaces the live auth.json (0600) and keeps the old one as .bak", () => {
    const { home, live, fake } = setup("ok");
    run(home, loginCommandFor("codex", "browser", fake));
    expect(JSON.parse(fs.readFileSync(live, "utf8"))).toEqual({ new: true });
    expect(fs.statSync(live).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(live + ".bak", "utf8")).toBe('{"old":true}');
  });

  it("a login that wrote a broken file does not replace the live one", () => {
    const { home, live, fake } = setup("garbage");
    run(home, loginCommandFor("codex", "device", fake));
    expect(fs.readFileSync(live, "utf8")).toBe('{"old":true}');
  });

  it("a scratch dir left by a KILLED login (older than an hour) is removed by the next login", () => {
    const { home, fake } = setup("cancel");
    const stale = path.join(home, ".podway", "codex-login", "1");
    fs.mkdirSync(stale, { recursive: true });
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    fs.utimesSync(stale, old, old);
    run(home, loginCommandFor("codex", "browser", fake));
    expect(fs.readdirSync(path.join(home, ".podway", "codex-login"))).toEqual([]);
  });
});

