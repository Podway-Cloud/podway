import { describe, expect, it } from "vitest";
import { IncusProvider, type IncusConfig } from "../src/incus/provider.js";
import { LocalProvider } from "../src/local/provider.js";
import type { IncusApi } from "../src/incus/http-client.js";
import type { BundleDelivery } from "../src/provider.js";

// App bundles (fast-ship-loop D4): the control-plane half of a bundle update, against a scripted Incus.
// The in-pod half (podway-bundle-apply) has its own tests on a real filesystem (bundle-apply.test.ts).

const CONFIG: IncusConfig = {
  pool: "podbay",
  imageAlias: "pod-base",
  imageDigest: "sha256:testimage",
  region: "hetzner-fsn1",
  agentPort: 8080,
  cpus: 2,
  memoryGb: 4,
  homeVolumeGb: 10,
};

const ID = "0123456789abcdef";
const S = (c: string) => c.repeat(64);
const BUNDLE: BundleDelivery = {
  id: ID,
  baseUrl: "http://10.200.0.1:8444",
  coreSha256: S("a"),
  parts: [
    { name: "claude-code-2.1.316", sha256: S("b") },
    { name: "codex-0.166.0", sha256: S("c") },
  ],
};

type Exec = { exitCode: number; stdout?: string; stderr?: string };
/** A pod: `on` answers commands by prefix; /healthz reports `health()`. */
function pod(on: Record<string, Exec> = {}, health: () => string | null = () => ID, config: IncusConfig = CONFIG) {
  const calls: string[] = [];
  const pushed: { path: string; body: string }[] = [];
  const api = {
    async exec(_id: string, cmd: string[]) {
      const line = cmd.join(" ");
      calls.push(line);
      const hit = Object.entries(on).find(([k]) => line.includes(k));
      const r = hit?.[1] ?? { exitCode: 0 };
      return { exitCode: r.exitCode, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
    },
    async pushFile(_id: string, path: string, body: Buffer) {
      pushed.push({ path, body: body.toString("utf8") });
    },
  } as unknown as IncusApi;
  const prov = new IncusProvider(api, config);
  (prov as unknown as { fetchHealth: () => Promise<unknown> }).fetchHealth = async () => ({ bundleId: health() });
  return { prov, calls, pushed };
}
const has = (calls: string[], s: string) => calls.some((c) => c.includes(s));

describe("IncusProvider.applyBundle", () => {
  it("a box with its own bundle URL (multi-box-us) fetches from it, not from box 1", async () => {
    const p = pod({}, () => ID, { ...CONFIG, bundleBaseUrl: "http://10.201.0.1:8444" });
    expect((await p.prov.applyBundle("pod-a", BUNDLE, { waitMs: 200 })).ok).toBe(true);
    expect(has(p.calls, "http://10.201.0.1:8444/")).toBe(true);
    expect(has(p.calls, "http://10.200.0.1:8444/")).toBe(false);
  });

  it("fetches only the CLI parts the pod lacks, switches, restarts, and cleans up", async () => {
    const p = pod({ " parts": { exitCode: 0, stdout: "claude-code-2.1.316\ncodex-standalone-image\n" } });
    const r = await p.prov.applyBundle("pod-a", BUNDLE, { waitMs: 200 });
    expect(r).toEqual({ ok: true, bundleId: ID, pushedParts: ["codex-0.166.0"] });
    expect(has(p.calls, "parts/codex-0.166.0.tar.gz http://10.200.0.1:8444/parts/codex-0.166.0.tar.gz")).toBe(true);
    expect(has(p.calls, "parts/claude-code-2.1.316.tar.gz")).toBe(false);
    // The sums the pod checks against came over the trusted channel, for exactly what it downloaded.
    const sums = p.pushed.filter((x) => x.path.endsWith("/SHA256SUMS")).at(-1)!.body;
    expect(sums).toBe(`${S("a")}  core.tar.gz\n${S("c")}  parts/codex-0.166.0.tar.gz\n`);
    const i = p.calls.findIndex((c) => c.includes(" install "));
    expect(i).toBeGreaterThan(-1);
    expect(p.calls.indexOf("systemctl restart podway-agent")).toBeGreaterThan(i);
    expect(has(p.calls, " gc; rm -rf /var/tmp/podway-bundle/")).toBe(true);
    expect(has(p.calls, "rollback")).toBe(false);
    // Older staging dirs (a run that stopped after the switch) are wiped before downloading, not just this id's.
    expect(p.calls.some((c) => c.startsWith("sh -c rm -rf /var/tmp/podway-bundle && mkdir"))).toBe(true);
  });

  it("refuses a core that does not match its checksum, before running anything from it", async () => {
    const p = pod({ "sha256sum --quiet -c": { exitCode: 1 } });
    const r = await p.prov.applyBundle("pod-a", BUNDLE, { waitMs: 200 });
    expect(r).toMatchObject({ ok: false, reason: "refused" });
    expect(has(p.calls, "podway-bundle-apply")).toBe(false);
    expect(p.calls).not.toContain("systemctl restart podway-agent");
  });

  it("passes the pod's own refusal on (e.g. a full disk) and restarts nothing", async () => {
    const p = pod({ " install ": { exitCode: 1, stderr: "podway-bundle-apply: only 900 MB free on the root disk, need 2048 MB\n" } });
    const r = await p.prov.applyBundle("pod-a", BUNDLE, { waitMs: 200 });
    expect(r).toEqual({ ok: false, reason: "refused", detail: expect.stringContaining("900 MB free") });
    expect(p.calls).not.toContain("systemctl restart podway-agent");
    // The staged archives (~530 MB on the root disk) do not outlive the refusal.
    expect(p.calls.at(-1)).toBe("rm -rf /var/tmp/podway-bundle");
  });

  it("switches back when pod-agent does not come back on the new bundle", async () => {
    const p = pod({}, () => "image");
    const r = await p.prov.applyBundle("pod-a", BUNDLE, { waitMs: 150 });
    expect(r).toMatchObject({ ok: false, reason: "rolled_back" });
    const rb = p.calls.findIndex((c) => c.endsWith("podway-bundle-apply rollback"));
    expect(rb).toBeGreaterThan(-1);
    expect(p.calls.lastIndexOf("systemctl restart podway-agent")).toBeGreaterThan(rb);
  });

  it("reports failed when even the switch-back fails", async () => {
    const p = pod({ rollback: { exitCode: 1, stderr: "no previous release" } }, () => null);
    const r = await p.prov.applyBundle("pod-a", BUNDLE, { waitMs: 100 });
    expect(r).toMatchObject({ ok: false, reason: "failed" });
  });

  it("refuses a malformed delivery without touching the pod (every field reaches a shell or a URL)", async () => {
    for (const bad of [
      { ...BUNDLE, id: "x; rm -rf /" },
      { ...BUNDLE, baseUrl: "http://box/$(reboot)" },
      { ...BUNDLE, parts: [{ name: "../etc", sha256: S("b") }] },
    ]) {
      const p = pod();
      expect(await p.prov.applyBundle("pod-a", bad, { waitMs: 50 })).toMatchObject({ ok: false, reason: "refused" });
      expect(p.calls).toHaveLength(0);
    }
  });
});

describe("LocalProvider.applyBundle", () => {
  it("is an honest unsupported on self-host (image updates only)", async () => {
    const r = await LocalProvider.prototype.applyBundle.call({});
    expect(r).toMatchObject({ ok: false, reason: "unsupported" });
  });
});
