import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { credentialState } from "../src/signals.js";

// A rejected refresh makes Claude blank the tokens but keep refreshTokenExpiresAt (2026-11-04):
// the pod must read as signed OUT, not healthy.
function file(o: unknown): string {
  const p = join(mkdtempSync(join(tmpdir(), "cred-")), ".credentials.json");
  writeFileSync(p, JSON.stringify(o));
  return p;
}
const future = Date.now() + 20 * 24 * 3600_000;

describe("credentialState — a blanked Claude login", () => {
  it("reads a blanked login (empty tokens, future hard expiry) as expired, not authed", () => {
    const s = credentialState("claude", file({ claudeAiOauth: { accessToken: "", refreshToken: "", expiresAt: 0, refreshTokenExpiresAt: future } }));
    expect(s).toMatchObject({ authed: false, expired: true });
  });

  it("still reads a live login as authed", () => {
    const s = credentialState("claude", file({ claudeAiOauth: { accessToken: "a", refreshToken: "r", expiresAt: Date.now() + 8 * 3600_000, refreshTokenExpiresAt: future } }));
    expect(s).toMatchObject({ authed: true, expired: false });
  });
});
