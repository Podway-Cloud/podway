import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

// App bundles (fast-ship-loop D3/D4): podway-bundle-apply is the in-pod half of applyBundle. These tests
// run the REAL script against a temp root laid out like a pre-bundle image, so the exact switch,
// rollback and cleanup the control plane runs on a pod are covered.

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.resolve(here, "../pod-base/podway-bundle-apply");

function apply(root: string, args: string[], env: Record<string, string> = {}): string {
  return execFileSync("bash", [script, ...args], {
    env: { ...process.env, PODWAY_ROOT: root, PODWAY_BUNDLE_MIN_FREE_MB: "1", ...env },
    stdio: "pipe",
  }).toString();
}

async function write(root: string, rel: string, body: string, mode = 0o755): Promise<void> {
  const p = path.join(root, rel);
  await fs.mkdir(path.dirname(p), { recursive: true });
  await fs.writeFile(p, body, { mode });
}

/** A pod on an image from before bundles: real files at the stable paths. */
async function legacyPod(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pb-bundle-"));
  await write(root, "usr/local/lib/podway/pod-agent/main.js", "image-agent");
  await fs.mkdir(path.join(root, "usr/local/lib/podway/pod-agent/node_modules"), { recursive: true });
  await write(root, "usr/local/bin/podway", "image-podway");
  await write(root, "opt/podway/runtime-rules.md", "image-rules");
  await write(root, "opt/podway/hooks/loose-ends.py", "image-hook");
  await write(root, "usr/bin/claude", "image-claude");
  await write(root, "opt/podway/codex-standalone/packages/standalone/current/codex", "image-sa");
  return root;
}

/** A pushed bundle dir: core.tar.gz (+ parts), SHA256SUMS. */
async function bundle(id: string, opts: { claudePart?: string; pushPart?: boolean; partMb?: number } = {}): Promise<string> {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), "pb-push-"));
  const core = path.join(d, "core");
  await write(core, "VERSION", `${id}\n`, 0o644);
  await write(core, "pod-agent/main.js", `${id}-agent`);
  await write(core, "bin/podway", `${id}-podway`);
  await write(core, "opt/runtime-rules.md", `${id}-rules`);
  await write(core, "opt/hooks/loose-ends.py", `${id}-hook`);
  if (opts.claudePart) {
    await write(core, "cli.list", `claude ${opts.claudePart} node_modules/.bin/claude\n`, 0o644);
    if (opts.pushPart !== false) {
      const part = path.join(d, "part");
      await write(part, "node_modules/.bin/claude", `${opts.claudePart}-claude`);
      // Zeros: unpacks to partMb MB from an archive of a few KB, like a real part's 3x but more so.
      if (opts.partMb) await fs.writeFile(path.join(part, "blob"), Buffer.alloc(opts.partMb * 1024 * 1024 - 64 * 1024));
      await fs.mkdir(path.join(d, "parts"));
      execFileSync("tar", ["-czf", path.join(d, "parts", `${opts.claudePart}.tar.gz`), "-C", part, "."]);
    }
  }
  execFileSync("tar", ["-czf", path.join(d, "core.tar.gz"), "-C", core, "."]);
  execFileSync("bash", ["-c", "sha256sum core.tar.gz parts/*.tar.gz > SHA256SUMS 2>/dev/null || sha256sum core.tar.gz > SHA256SUMS"], { cwd: d });
  return d;
}

const read = (root: string, rel: string) => fs.readFile(path.join(root, rel), "utf8");

describe("podway-bundle-apply", { timeout: 30_000 }, () => { // spawns real shell scripts; 5 s flaked under CI load 3x (2026-11-16/17)
  it("switches every stable path to the bundle at once, and rolls all of them back", async () => {
    const root = await legacyPod();
    apply(root, ["install", await bundle("b1", { claudePart: "claude-code-9" })]);

    expect(apply(root, ["status"]).trim()).toBe("b1");
    expect(await read(root, "usr/local/lib/podway/pod-agent/main.js")).toBe("b1-agent");
    expect(await read(root, "usr/local/bin/podway")).toBe("b1-podway");
    expect(await read(root, "opt/podway/runtime-rules.md")).toBe("b1-rules");
    expect(await read(root, "opt/podway/hooks/loose-ends.py")).toBe("b1-hook");
    expect(await read(root, "usr/local/bin/claude")).toBe("claude-code-9-claude");
    // The release finds the image's native deps next to its main.js.
    await expect(fs.stat(path.join(root, "usr/local/lib/podway/releases/b1/pod-agent/node_modules"))).resolves.toBeTruthy();
    // A path the bundle does not carry keeps working (the image's codex standalone).
    expect(await read(root, "opt/podway/codex-standalone/packages/standalone/current/codex")).toBe("image-sa");

    apply(root, ["rollback"]);
    expect(apply(root, ["status"]).trim()).toBe("image");
    expect(await read(root, "usr/local/lib/podway/pod-agent/main.js")).toBe("image-agent");
    expect(await read(root, "opt/podway/hooks/loose-ends.py")).toBe("image-hook");
    expect(await read(root, "usr/local/bin/claude")).toBe("image-claude");
  });

  it("refuses a bundle whose checksum does not match, and changes nothing", async () => {
    const root = await legacyPod();
    const b = await bundle("bad");
    await fs.appendFile(path.join(b, "core.tar.gz"), "x");
    expect(() => apply(root, ["install", b])).toThrow(/checksum mismatch/);
    expect((await fs.lstat(path.join(root, "usr/local/lib/podway/pod-agent/main.js"))).isSymbolicLink()).toBe(false);
    expect(await read(root, "usr/local/lib/podway/pod-agent/main.js")).toBe("image-agent");
  });

  it("refuses when the root disk is too full", async () => {
    const root = await legacyPod();
    const b = await bundle("b1");
    expect(() => apply(root, ["install", b], { PODWAY_BUNDLE_MIN_FREE_MB: "999999999" })).toThrow(/MB free/);
    expect(apply(root, ["status"]).trim()).toBe("none");
  });

  it("reuses a CLI part the pod has, refuses one it lacks, and gc keeps only the current + previous releases", async () => {
    const root = await legacyPod();
    apply(root, ["install", await bundle("b1", { claudePart: "claude-code-9" })]);
    expect(apply(root, ["parts"])).toContain("claude-code-9");
    // b2 names the same part without sending it: the pod already has it.
    apply(root, ["install", await bundle("b2", { claudePart: "claude-code-9", pushPart: false })]);
    expect(await read(root, "usr/local/bin/claude")).toBe("claude-code-9-claude");
    // b3 names a part that was never sent: refused before any switch.
    const b3 = await bundle("b3", { claudePart: "claude-code-10", pushPart: false });
    expect(() => apply(root, ["install", b3])).toThrow(/not on this pod/);
    expect(apply(root, ["status"]).trim()).toBe("b2");

    apply(root, ["gc"]);
    const rel = await fs.readdir(path.join(root, "usr/local/lib/podway/releases"));
    expect(rel.sort()).toEqual(["b1", "b2"]);
    // The image's codex standalone is still linked from a stable path, so it survives.
    expect(apply(root, ["parts"]).split("\n").filter(Boolean).sort()).toEqual(["claude-code-9", "codex-standalone-image"]);
    expect(await read(root, "opt/podway/codex-standalone/packages/standalone/current/codex")).toBe("image-sa");
  });

  // The previous release is a rollback target for a WINDOW only: 24 h after the switch, or as soon as the root disk
  // is under 1.5 GB free, gc drops it and every CLI part only it used (~1.3 GB on inevitable-mollusk, 2026-12-01).
  const lib = (root: string, rel = "") => path.join(root, "usr/local/lib/podway", rel);
  const switchedAgo = (root: string, minutes: number) =>
    execFileSync("touch", ["-h", "-d", `@${Math.floor(Date.now() / 1000) - minutes * 60}`, lib(root, "current")]);
  const twoReleases = async () => {
    const root = await legacyPod();
    apply(root, ["install", await bundle("c1", { claudePart: "claude-code-1" })]);
    apply(root, ["install", await bundle("c2", { claudePart: "claude-code-2" })]);
    return root;
  };
  const roomy = { PODWAY_BUNDLE_FREE_MB: "5000" };

  it("gc keeps the previous release AND its CLI parts inside the window; rollback runs the old CLI", async () => {
    const root = await twoReleases();
    switchedAgo(root, 60);
    apply(root, ["gc"], roomy);
    expect(apply(root, ["parts"])).toContain("claude-code-1");
    apply(root, ["rollback"]);
    expect(apply(root, ["status"]).trim()).toBe("c1");
    expect(await read(root, "usr/local/bin/claude")).toBe("claude-code-1-claude");
  });

  it("gc drops the previous release + its parts once the current is 24 h old; rollback then refuses cleanly", async () => {
    const root = await twoReleases();
    switchedAgo(root, 24 * 60 + 1);
    apply(root, ["gc"], roomy);
    expect(apply(root, ["parts"]).split("\n").filter(Boolean)).not.toContain("claude-code-1");
    expect((await fs.readdir(lib(root, "releases"))).sort()).toEqual(["c2"]);
    await expect(fs.stat(lib(root, "previous"))).rejects.toThrow();
    expect(() => apply(root, ["rollback"])).toThrow(/no previous release/);
    expect(apply(root, ["status"]).trim()).toBe("c2");
    expect(await read(root, "usr/local/bin/claude")).toBe("claude-code-2-claude");
  });

  // The list of used paths went through `printf | grep -q`: once grep left early, pipefail turned "found" into
  // "not used" and gc deleted the running CLI. A list larger than the pipe buffer makes that certain.
  it("gc never deletes the CLI in use, however long the list of used paths is", async () => {
    const root = await twoReleases();
    const cli = lib(root, "releases/c2/cli");
    for (let i = 0; i < 400; i++) await fs.symlink(`/nowhere/${"x".repeat(240)}${i}`, path.join(cli, `z${i}`));
    apply(root, ["gc"], roomy);
    expect(await read(root, "usr/local/bin/claude")).toBe("claude-code-2-claude");
  });

  it("gc drops the previous release early when the root disk is under 1.5 GB free, never within 10 min of a switch", async () => {
    const root = await twoReleases();
    const low = { PODWAY_BUNDLE_FREE_MB: "1000" };
    switchedAgo(root, 2); // applyBundle may still be checking health and need its rollback
    apply(root, ["gc"], low);
    expect(apply(root, ["parts"])).toContain("claude-code-1");
    switchedAgo(root, 30);
    apply(root, ["gc"], low);
    expect(apply(root, ["parts"])).not.toContain("claude-code-1");
    await expect(fs.stat(lib(root, "releases/c1"))).rejects.toThrow();
  });

  it("gc removes staging dirs an interrupted apply left, but not one being downloaded now", async () => {
    const root = await twoReleases();
    await write(root, "var/tmp/podway-bundle/old/parts/x.tar.gz", "stale");
    await write(root, "var/tmp/podway-bundle/new/core.tar.gz", "downloading");
    execFileSync("touch", ["-d", "-7 hours", path.join(root, "var/tmp/podway-bundle/old")]);
    apply(root, ["gc"], roomy);
    await expect(fs.stat(path.join(root, "var/tmp/podway-bundle/old"))).rejects.toThrow();
    await expect(fs.stat(path.join(root, "var/tmp/podway-bundle/new"))).resolves.toBeTruthy();
  });

  it("installs a REAL build-bundle.sh output onto a pre-bundle pod (the format both halves agree on)", async () => {
    const root = await legacyPod();
    const out = await fs.mkdtemp(path.join(os.tmpdir(), "pb-built-"));
    const agent = path.join(out, "main.js");
    await fs.writeFile(agent, "built-agent");
    execFileSync("bash", [path.resolve(here, "../../../scripts/incus/build-bundle.sh"), "--no-cli"], {
      env: { ...process.env, OUT: path.join(out, "b"), SKIP_AGENT_BUILD: "1", AGENT_BUNDLE: agent, BUNDLE_SHA: "test" },
      stdio: "pipe",
    });
    const id = JSON.parse(await fs.readFile(path.join(out, "b", "manifest.json"), "utf8")).id as string;
    expect(id).toMatch(/^[0-9a-f]{16}$/);
    apply(root, ["install", path.join(out, "b")]);
    expect(apply(root, ["status"]).trim()).toBe(id);
    expect(await read(root, "usr/local/lib/podway/pod-agent/main.js")).toBe("built-agent");
    // The real repo scripts are what the stable paths now run.
    expect(await read(root, "usr/local/bin/podway-bundle-apply")).toContain("podway-bundle-apply");
    expect(await read(root, "opt/podway/runtime-rules.md")).not.toBe("image-rules");
    // --no-cli adds no CLI links: the image's own claude stays where it was, and nothing shadows it.
    await expect(fs.lstat(path.join(root, "usr/local/bin/claude"))).rejects.toThrow();
    expect(await read(root, "usr/bin/claude")).toBe("image-claude");
  });

  it("a bundle without CLIs keeps the CLIs the pod runs (found on a real pod, 2026-11-02)", async () => {
    const root = await legacyPod();
    apply(root, ["install", await bundle("b1", { claudePart: "claude-code-9" })]);
    apply(root, ["install", await bundle("b2")]); // no cli.list at all: a pod-agent-only bundle
    expect(apply(root, ["status"]).trim()).toBe("b2");
    expect(await read(root, "usr/local/bin/claude")).toBe("claude-code-9-claude");
    apply(root, ["gc"]); // the inherited link keeps its part alive
    expect(apply(root, ["parts"])).toContain("claude-code-9");
    expect(await read(root, "usr/local/bin/claude")).toBe("claude-code-9-claude");
  });

  it("a rollback forgets the rejected bundle: previous stays what it was before (found on a real pod)", async () => {
    const root = await legacyPod();
    apply(root, ["install", await bundle("b1")]);
    apply(root, ["install", await bundle("b2")]); // previous = b1
    apply(root, ["install", await bundle("bad")]); // previous = b2, then the bad one is rejected:
    apply(root, ["rollback"]);
    expect(apply(root, ["status"]).trim()).toBe("b2");
    expect((await fs.readFile(path.join(root, "usr/local/lib/podway/previous"), "utf8")).trim()).toBe("b1");
    await expect(fs.stat(path.join(root, "usr/local/lib/podway/releases/bad"))).rejects.toThrow();
    apply(root, ["rollback"]); // a second rollback goes further back, never to the bad bundle
    expect(apply(root, ["status"]).trim()).toBe("b1");
  });

  it("needs free space for what the missing parts UNPACK to (+100 MB), not a multiple of the archives", async () => {
    const root = await legacyPod();
    const noFloor = { PODWAY_BUNDLE_MIN_FREE_MB: "" };
    // 100 MB free: plenty for a core-only bundle (a flat 2 GB floor refused this on a real pod).
    apply(root, ["install", await bundle("b1")], { ...noFloor, PODWAY_BUNDLE_FREE_MB: "100" });
    expect(apply(root, ["status"]).trim()).toBe("b1");
    // A part that unpacks to 3 MB (its archive is a few KB) needs 3 + 100 MB: refused at 102, passes at 103.
    const big = await bundle("b2", { claudePart: "claude-code-9", partMb: 3 });
    expect(() => apply(root, ["install", big], { ...noFloor, PODWAY_BUNDLE_FREE_MB: "102" })).toThrow(/need 103 MB/);
    expect(apply(root, ["status"]).trim()).toBe("b1");
    apply(root, ["install", big], { ...noFloor, PODWAY_BUNDLE_FREE_MB: "103" });
    expect(apply(root, ["status"]).trim()).toBe("b2");
    // Each archive is deleted once unpacked: the staged archives never all sit next to what they unpack to.
    await expect(fs.stat(path.join(big, "parts", "claude-code-9.tar.gz"))).rejects.toThrow();
    // A part the pod already has costs nothing: the same part again passes at 100 MB free.
    apply(root, ["install", await bundle("b3", { claudePart: "claude-code-9", partMb: 3 })], { ...noFloor, PODWAY_BUNDLE_FREE_MB: "100" });
    expect(apply(root, ["status"]).trim()).toBe("b3");
  });

  it("before unpacking, frees parts neither the current nor the new release uses, never the current's", async () => {
    const root = await legacyPod();
    apply(root, ["install", await bundle("c1", { claudePart: "claude-code-1" })]);
    apply(root, ["install", await bundle("c2", { claudePart: "claude-code-2" })]); // no gc ran: c1's part lingers
    expect(apply(root, ["parts"])).toContain("claude-code-1");
    apply(root, ["install", await bundle("c3", { claudePart: "claude-code-3" })]);
    const parts = apply(root, ["parts"]).split("\n").filter(Boolean);
    expect(parts).not.toContain("claude-code-1"); // used by neither c2 (current then) nor c3: freed first
    expect(parts).toEqual(expect.arrayContaining(["claude-code-2", "claude-code-3", "codex-standalone-image"]));
    // Rollback still lands on c2 with its own CLI.
    apply(root, ["rollback"]);
    expect(apply(root, ["status"]).trim()).toBe("c2");
    expect(await read(root, "usr/local/bin/claude")).toBe("claude-code-2-claude");
  });

  // 2026-12-01: an overload cut night applies off mid-way on 4 pods; each kept ~870 MB (cli/codex-standalone-*.tmp
  // + an old /var/tmp/podway-bundle/<id>) and hit 92-94% disk until removed by hand.
  it("an install first frees what an interrupted earlier apply left (half-unpacked parts, old staging dirs)", async () => {
    const root = await legacyPod(); // first install: no `current` yet, which skipped the old *.tmp cleanup
    await write(root, "usr/local/lib/podway/cli/codex-standalone-0.172.0.tmp/blob", "half-unpacked");
    await write(root, "var/tmp/podway-bundle/5d33d2ebaf4259f7/parts/x.tar.gz", "stale archive");
    // This delivery staged where applyBundle puts it, next to the stale one.
    const src = await bundle("d1");
    const dir = path.join(root, "var/tmp/podway-bundle/d1d1d1d1d1d1d1d1");
    await fs.cp(src, dir, { recursive: true });
    apply(root, ["install", dir]);
    expect(apply(root, ["status"]).trim()).toBe("d1");
    await expect(fs.stat(path.join(root, "usr/local/lib/podway/cli/codex-standalone-0.172.0.tmp"))).rejects.toThrow();
    await expect(fs.stat(path.join(root, "var/tmp/podway-bundle/5d33d2ebaf4259f7"))).rejects.toThrow();
    await expect(fs.stat(dir)).resolves.toBeTruthy(); // its own delivery is kept (the provider removes it after)
  });
});
