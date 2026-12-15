import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * podway.cloud was retired on purpose: since 2026-12-03 it has NO DNS records, so any URL, origin,
 * default or user-facing text that still names it is a dead link (openspec retire-podway-cloud 5.3).
 * Previews are *.podway.site, the gateway gw.podway.site, the app podway.io.
 *
 * Gate: no non-comment line in shipped code/content may name it. Comments (history) and tests (which
 * feed old hosts on purpose to prove the heal paths) are exempt.
 */
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

function liveHits(): string[] {
  let out = "";
  try {
    out = execFileSync(
      "git",
      ["grep", "-n", "-I", "-i", "podway\\.cloud", "--", "apps", "packages", "scripts", "environments",
        ":!**/test/**", ":!*.test.*", ":!**/e2e/**"],
      { cwd: ROOT, encoding: "utf8" },
    );
  } catch (e) {
    // git grep exits 1 when nothing matches — that is the pass case.
    if ((e as { status?: number }).status === 1) return [];
    throw e;
  }
  return out
    .split("\n")
    .filter(Boolean)
    .filter((l) => {
      const code = l.replace(/^[^:]+:\d+:/, "").trim();
      return !/^(\/\/|\/\*|\*|#)/.test(code);
    });
}

describe("retired podway.cloud domain", () => {
  it("is not named by any live (non-comment) line in apps/packages/scripts/environments", () => {
    expect(liveHits()).toEqual([]);
  });
});
