import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import * as fsx from "node:fs";
import * as osx from "node:os";
import * as pathx from "node:path";
import { withSecretsWait } from "../src/startup-supervisor.js";

describe("withSecretsWait (supervised launches after a restart, test:1 2026-11-01)", () => {
  const tmp = () => fsx.mkdtempSync(pathx.join(osx.tmpdir(), "sw-"));
  const run = (cmd: string) => execFileSync("bash", ["-c", cmd]).toString();

  it("waits for secrets.env when secrets are expected, then the command sees them", () => {
    const d = tmp();
    fsx.writeFileSync(pathx.join(d, "keys"), "GOOGLE_CLIENT_ID\n");
    const wrapped = withSecretsWait('echo "id=$GOOGLE_CLIENT_ID"', { env: `${d}/env`, keys: `${d}/keys`, maxS: 5 });
    const t = Date.now();
    const out = run(`( sleep 1; echo "GOOGLE_CLIENT_ID=abc" > ${d}/env ) & ${wrapped}`);
    expect(Date.now() - t).toBeGreaterThanOrEqual(900);
    expect(out).toMatch(/waited \d+s for app secrets/);
    expect(out).toContain("id=abc");
  });

  it("no wait and no output when no secrets are expected", () => {
    const d = tmp();
    const out = run(withSecretsWait("echo ran", { env: `${d}/env`, keys: `${d}/keys`, maxS: 5 }));
    expect(out).toBe("ran\n");
  });

  it("respawn launches go through the wait", () => {
    expect(withSecretsWait("pnpm dev")).toMatch(/secrets-keys.*pnpm dev$/);
  });
});
