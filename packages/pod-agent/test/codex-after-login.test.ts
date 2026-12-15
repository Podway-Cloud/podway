import { execFileSync } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  bootCommandForAgent,
  credentialsPathForAgent,
  codexStandaloneSeedable,
  codexStandaloneSeedCommand,
  CODEX_STANDALONE,
  CODEX_STANDALONE_BUNDLE_DIR,
} from "../src/boot.js";

// podway ops, 2026-11-24: Codex added to a live pod signed in fine, then never came back — its window fell
// to PODWAY-AGENT-EXITED and the RC daemon logged codex_rc_no_standalone every 3 s (init.sh seeds
// ~/.codex/packages/standalone only at boot, and the daemon refuses to run from the bundle's copy).
describe("Codex after a sign-in on a live pod", () => {
  const bundleBin = `${CODEX_STANDALONE_BUNDLE_DIR}/current/codex`;

  it("seeds from the bundle when ~/.codex/packages/standalone is missing", () => {
    expect(codexStandaloneSeedable((p) => p === bundleBin)).toBe(true);
  });

  it("does not seed over a present volume copy, nor without a bundle copy", () => {
    expect(codexStandaloneSeedable(() => true)).toBe(false);
    expect(codexStandaloneSeedable((p) => p === CODEX_STANDALONE)).toBe(false);
    expect(codexStandaloneSeedable(() => false)).toBe(false);
  });

  it("the seed copies INTO an existing dir with a relative current the daemon can run", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "codex-seed-"));
    const src = path.join(root, "opt/standalone");
    mkdirSync(path.join(src, "releases/0.1.0"), { recursive: true });
    writeFileSync(path.join(src, "releases/0.1.0/codex"), "#!/bin/sh\n", { mode: 0o755 });
    symlinkSync("releases/0.1.0", path.join(src, "current"));
    const dst = path.join(root, "home/.codex/packages/standalone");
    mkdirSync(dst, { recursive: true }); // exists, empty — what a wiped install leaves
    const me = `${process.getuid!()}:${process.getgid!()}`;
    execFileSync("bash", ["-c", codexStandaloneSeedCommand(src, dst, me)]);
    expect(readlinkSync(path.join(dst, "current"))).toBe("releases/0.1.0");
    accessSync(path.join(dst, "current/codex"), constants.X_OK);
    expect(existsSync(path.join(dst, "standalone"))).toBe(false);
  });

  it("the seed fails loudly when the bundle has nothing to copy", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "codex-seed-"));
    expect(() => execFileSync("bash", ["-c", codexStandaloneSeedCommand(path.join(root, "none"), path.join(root, "dst"), "0:0")], { stdio: "ignore" })).toThrow();
  });

  it("starts Codex in its window once the login wrote the credential", () => {
    const cmd = bootCommandForAgent("codex");
    const elseBranch = cmd.slice(cmd.indexOf("; else "));
    // the login, THEN the credential check, THEN codex — not a bare login that exits to a shell
    const login = elseBranch.indexOf("login");
    const check = elseBranch.indexOf(`[ -f ${credentialsPathForAgent("codex")} ] && `);
    expect(login).toBeGreaterThan(-1);
    expect(check).toBeGreaterThan(login);
    expect(elseBranch.slice(check)).toMatch(/codex\)? .*resume --last/);
  });

  it("leaves claude's login alone (claude /login IS the session)", () => {
    const cmd = bootCommandForAgent("claude-code");
    expect(cmd.slice(cmd.indexOf("; else "))).not.toContain(`[ -f ${credentialsPathForAgent("claude-code")} ] && `);
  });
});
