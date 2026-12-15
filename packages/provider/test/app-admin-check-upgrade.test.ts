import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, chmodSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * check-upgrade with a mocked GitHub releases list. LibreChat flags EVERY release prerelease on GitHub,
 * stable ones too, so its manifest opts in (APP_PLAIN_TAG_IS_STABLE=1): a plain vX.Y.Z tag counts as
 * stable even when flagged; -rc/-beta tags never do, and a new major still needs the owner. Every other
 * app keeps skipping prerelease-flagged releases.
 */
const engine = path.resolve(__dirname, "../../../environments/_shared/app-admin/app-admin.sh");
const ago = (days: number) => new Date(Date.now() - days * 86400_000).toISOString().replace(/\.\d+Z$/, "Z");
const rel = (tag: string, days: number, prerelease = true) => ({ tag_name: tag, prerelease, published_at: ago(days) });

function check(
  manifestExtra: string,
  releases: object[],
  app = { var: "LIBRECHAT_IMAGE", image: "ghcr.io/librechat-ai/librechat:v0.8.8", repo: "LibreChat-AI/LibreChat" },
) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "appadmin-upg-"));
  try {
    const bin = path.join(dir, "fakebin");
    mkdirSync(bin);
    writeFileSync(path.join(dir, "releases.json"), JSON.stringify(releases));
    // GitHub: the releases list, and an empty issue search.
    writeFileSync(
      path.join(bin, "curl"),
      `#!/bin/sh\ncase "$*" in *search/issues*) echo '{"total_count":0,"items":[]}' ;; *) cat "${dir}/releases.json" ;; esac\n`,
    );
    chmodSync(path.join(bin, "curl"), 0o755);
    writeFileSync(path.join(dir, "app.manifest"), `APP_PROJECT=app\nAPP_SERVICE=api\nAPP_IMAGE_VAR=${app.var}\n${manifestExtra}`);
    writeFileSync(path.join(dir, "podway.yaml"), `sourceUrl: https://github.com/${app.repo}\n`);
    writeFileSync(path.join(dir, ".env"), `${app.var}=${app.image}\n`);
    return execFileSync("bash", [engine, "check-upgrade"], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, APP_ADMIN_DIR: dir, HOME: dir },
      encoding: "utf8",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const LIBRECHAT = "APP_PLAIN_TAG_IS_STABLE=1\n";
const RELEASES = [rel("v0.8.10-rc1", 10), rel("v0.8.9", 10), rel("v0.8.9-rc2", 20), rel("v0.8.8", 30)];

describe("app-admin check-upgrade: prerelease-flagged releases", () => {
  it("LibreChat picks the newest plain vX.Y.Z flagged prerelease and ignores -rc", () => {
    const out = check(LIBRECHAT, RELEASES);
    expect(out).toMatch(/ADVICE: SAFE — upgrade to 0\.8\.9:/);
    expect(out).toContain("safe-upgrade ghcr.io/librechat-ai/librechat:v0.8.9 ");
    expect(out).not.toMatch(/rc/);
  });

  it("LibreChat does not pick a new major, even a plain tag", () => {
    const out = check(LIBRECHAT, [rel("v1.0.0", 30), ...RELEASES]);
    expect(out).toMatch(/ADVICE: RISKY — 1\.0\.0 is a new MAJOR/);
    expect(out).not.toMatch(/ADVICE: SAFE/);
  });

  it("a normal app still skips prerelease-flagged releases", () => {
    const out = check("", RELEASES);
    expect(out).toMatch(/ADVICE: UP TO DATE/);
  });

  it("a normal app still takes a stable (unflagged) release", () => {
    const out = check("", [rel("v0.8.9", 10, false), rel("v0.8.10-rc1", 3)]);
    expect(out).toMatch(/ADVICE: SAFE — upgrade to 0\.8\.9:/);
  });
});

/**
 * UPGRADE_MINOR_STEP=1 (Headscale: "without skipping minor versions"): finish the current minor's patches,
 * then step to the lowest newer minor only — never jump to 0.31 from 0.29. Apps without the flag unchanged.
 */
const HS = { var: "HEADSCALE_IMAGE", image: "headscale/headscale:0.29.8", repo: "juanfont/headscale" };
const STEP = "UPGRADE_MINOR_STEP=1\n";
const hs = (v: string) => ({ ...HS, image: `headscale/headscale:${v}` });
const HS_RELEASES = [rel("v0.31.2", 30, false), rel("v0.30.1", 30, false), rel("v0.29.9", 30, false), rel("v0.29.8", 60, false)];

describe("app-admin check-upgrade: UPGRADE_MINOR_STEP", () => {
  it("finishes the current minor first: 0.29.8 -> 0.29.9", () => {
    const out = check(STEP, HS_RELEASES, HS);
    expect(out).toMatch(/ADVICE: SAFE — upgrade to 0\.29\.9:.*next step: 0\.29\.x — one minor at a time/);
    expect(out).toContain("safe-upgrade headscale/headscale:0.29.9 ");
  });

  it("then steps one minor: 0.29.9 -> 0.30.1, never 0.31.2", () => {
    const out = check(STEP, HS_RELEASES, hs("0.29.9"));
    expect(out).toMatch(/ADVICE: SAFE — upgrade to 0\.30\.1:.*next step: 0\.30\.x — one minor at a time/);
    expect(out).toContain("safe-upgrade headscale/headscale:0.30.1 ");
    expect(out).not.toMatch(/upgrade to 0\.31/);
  });

  it("waits for an unsettled current-minor patch rather than jumping a minor", () => {
    const out = check(STEP, [rel("v0.31.2", 30, false), rel("v0.30.1", 30, false), rel("v0.29.9", 0, false)], HS);
    expect(out).toMatch(/ADVICE: WAIT — 0\.29\.9 is only 0 days old/);
  });

  it("skips pre-releases in step mode", () => {
    const out = check(STEP, [rel("v0.30.0-beta.1", 30), rel("v0.29.9", 30, false)], HS);
    expect(out).toMatch(/ADVICE: SAFE — upgrade to 0\.29\.9:/);
    expect(out).not.toMatch(/beta/);
  });

  it("a new major is still RISKY in step mode", () => {
    const out = check(STEP, [rel("v2.0.0", 30, false), rel("v2.1.0", 30, false)], hs("1.4.0"));
    expect(out).toMatch(/ADVICE: RISKY — 2\.0\.0 is a new MAJOR/);
  });

  it("without the flag the newest settled release wins (unchanged)", () => {
    const out = check("", HS_RELEASES, HS);
    expect(out).toMatch(/ADVICE: SAFE — upgrade to 0\.31\.2: settled, no open upgrade\/regression issues mention it\.$/m);
  });
});
