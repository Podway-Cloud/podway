import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

// The post-build guard behind the iOS 15 fix (scripts/check-legacy-syntax.mjs): it must FAIL on the
// syntax that killed hydration on an iPad Air 2, and pass a clean, feature-detected chunk.
const script = path.join(__dirname, "..", "scripts", "check-legacy-syntax.mjs");
function scan(files: Record<string, string>) {
  const dir = mkdtempSync(path.join(tmpdir(), "legacy-syntax-"));
  for (const [n, src] of Object.entries(files)) writeFileSync(path.join(dir, n), src);
  return spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
}

describe("check-legacy-syntax", () => {
  it("flags a class static block, regex lookbehind, the v flag and Object.groupBy", () => {
    const r = scan({
      "a.js": 'class h{static{this.contextType=1}}',
      "b.js": "var r=/(?<=a)b/; var v=/[a]/v; Object.groupBy([],x=>x);",
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("class static block");
    expect(r.stderr).toContain("RegExp lookbehind");
    expect(r.stderr).toContain("RegExp v flag");
    expect(r.stderr).toContain("Object.groupBy");
  });

  it("passes Safari 15 syntax and a feature-detected Set method", () => {
    const r = scan({ "ok.js": 'class A{#x=1;static y=2;has(o){return #x in o}}let M="intersection"in new Set;M&&a.intersection(b);' });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });
});
