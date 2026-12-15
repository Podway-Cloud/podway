import { describe, it, expect } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const run = promisify(execFile);
const DOCTOR = new URL("../pod-base/podway-doctor", import.meta.url).pathname;

async function mkSkills(dir: string, names: string[]): Promise<void> {
  for (const n of names) await fs.mkdir(path.join(dir, n), { recursive: true });
}

/** Runs doctor with an env layer of skills a,b,c, the given skills in ~/.claude and the repo, and returns the finding. */
async function envLayerFinding(home: string[], repo: string[]): Promise<any> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "podway-envlayer-"));
  const layer = path.join(root, "layer");
  const h = path.join(root, "home");
  await mkSkills(path.join(layer, "skills"), ["a", "b", "c"]);
  await mkSkills(path.join(h, ".claude", "skills"), home);
  await mkSkills(path.join(h, "work", ".claude", "skills"), repo);
  const spec = path.join(root, "pod-spec.json");
  await fs.writeFile(spec, JSON.stringify({ agents: [] }));
  const { stdout } = await run("bash", [DOCTOR, "--json"], {
    env: { ...process.env, PODWAY_HOME: h, PODWAY_SPEC: spec, PODWAY_ENV_LAYER: layer, PODWAY_AGENT_URL: "http://127.0.0.1:9", PODWAY_SESSION: `envlayer-${Date.now()}` },
    timeout: 30_000,
  });
  return JSON.parse(stdout).issues.find((x: any) => x.id === "env-layer-incomplete");
}

describe("podway doctor: env-layer-incomplete", () => {
  // ogo.co.il prod, 2026-11-13: all env skills in ~/.claude plus one of the repo's own read "1 of 10 present".
  it("counts env skills in ~/.claude even when the repo has its own skills folder", async () => {
    expect(await envLayerFinding(["a", "b", "c"], ["site-copy"])).toBeUndefined();
  });
  it("still reports a skill missing from both places", async () => {
    const f = await envLayerFinding(["a"], ["b", "site-copy"]);
    expect(f?.detail).toContain("2 of 3 present");
  });
});
