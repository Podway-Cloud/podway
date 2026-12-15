import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

// Codex used to ship TWICE per app bundle: an npm part (`codex-<v>`, the @openai/codex wrapper around a
// ~315 MB binary) and the standalone part (`codex-standalone-<v>`, the RC daemon, the SAME binary byte for
// byte). These run the REAL build-bundle.sh with npm + the codex installer stubbed out, then feed what it
// built to the REAL podway-bundle-apply on a pod that already has the old two-part layout.

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const build = path.join(repo, "scripts/incus/build-bundle.sh");
const applyScript = path.join(repo, "packages/provider/pod-base/podway-bundle-apply");

async function write(p: string, body: string, mode = 0o755): Promise<void> {
  await fs.mkdir(path.dirname(p), { recursive: true });
  await fs.writeFile(p, body, { mode });
}

/** Stub `npm install --prefix D … pkg@v` and the `curl … install.sh | sh` codex installer. */
async function stubs(dir: string): Promise<void> {
  await write(
    path.join(dir, "npm"),
    `#!/usr/bin/env bash
while [ $# -gt 0 ]; do case "$1" in --prefix) p="$2"; shift;; *) pkg="$1";; esac; shift; done
case "$pkg" in *claude-code*) b=claude;; *codex*) b=codex;; esac
mkdir -p "$p/node_modules/.bin"; printf 'npm-%s\\n' "$pkg" > "$p/node_modules/.bin/$b"; chmod +x "$p/node_modules/.bin/$b"
`,
  );
  await write(
    path.join(dir, "curl"),
    `#!/usr/bin/env bash
cat <<'SH'
r="$CODEX_HOME/packages/standalone/releases/$CODEX_VERSION-x86_64-unknown-linux-musl"
mkdir -p "$r/bin"; echo "standalone-$CODEX_VERSION" > "$r/bin/codex"; chmod +x "$r/bin/codex"; ln -s bin/codex "$r/codex"
ln -sfn "$r" "$CODEX_HOME/packages/standalone/current"
SH
`,
  );
}

async function buildBundle(): Promise<string> {
  const t = await fs.mkdtemp(path.join(os.tmpdir(), "pb-build-"));
  await stubs(path.join(t, "bin"));
  await write(path.join(t, "main.js"), "agent", 0o644);
  execFileSync("bash", [build], {
    env: {
      ...process.env,
      PATH: `${path.join(t, "bin")}:${process.env.PATH}`,
      OUT: path.join(t, "out"),
      SKIP_AGENT_BUILD: "1",
      AGENT_BUNDLE: path.join(t, "main.js"),
      NO_BOX_PARTS: "1",
      CLAUDE_CODE_VERSION: "9.9.9",
      CODEX_VERSION: "0.172.0",
    },
    stdio: "pipe",
  });
  return path.join(t, "out");
}

describe("build-bundle.sh ships Codex once", () => {
  it("vendors no npm codex part; `codex` links into the standalone part", async () => {
    const out = await buildBundle();
    const parts = (await fs.readdir(path.join(out, "parts"))).sort();
    expect(parts).toEqual(["claude-code-9.9.9.tar.gz", "codex-standalone-0.172.0.tar.gz"]);
    const core = path.join(out, "core");
    await fs.mkdir(core);
    execFileSync("tar", ["-xzf", path.join(out, "core.tar.gz"), "-C", core]);
    const list = (await fs.readFile(path.join(core, "cli.list"), "utf8")).trim().split("\n");
    expect(list).toContain("codex codex-standalone-0.172.0 packages/standalone/current/codex");
    expect(list).toContain("codex-standalone codex-standalone-0.172.0");
  });

  it("an old pod with the npm codex part ends up with a working `codex` and, after the rollback window, the old part gone", async () => {
    const out = await buildBundle();
    // A pod on the previous bundle: npm codex part + standalone part, codex linked to the npm one.
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "pb-oldpod-"));
    const lib = path.join(root, "usr/local/lib/podway");
    const parts = path.join(lib, "cli");
    await write(path.join(parts, "codex-0.171.0/node_modules/.bin/codex"), "npm-codex");
    await write(path.join(parts, "codex-standalone-0.171.0/packages/standalone/current/codex"), "sa-0.171");
    await write(path.join(parts, "claude-code-1/node_modules/.bin/claude"), "claude-1");
    const old = path.join(lib, "releases/old");
    await write(path.join(old, "VERSION"), "old\n", 0o644);
    await write(path.join(old, "pod-agent/main.js"), "old-agent");
    await fs.mkdir(path.join(old, "cli"), { recursive: true });
    await fs.symlink(path.join(parts, "codex-0.171.0/node_modules/.bin/codex"), path.join(old, "cli/codex"));
    await fs.symlink(path.join(parts, "codex-standalone-0.171.0"), path.join(old, "cli/codex-standalone"));
    await fs.symlink(path.join(parts, "claude-code-1/node_modules/.bin/claude"), path.join(old, "cli/claude"));
    await fs.symlink("releases/old", path.join(lib, "current"));
    await fs.mkdir(path.join(root, "usr/local/bin"), { recursive: true });
    await fs.symlink(path.join(lib, "current/cli/codex"), path.join(root, "usr/local/bin/codex"));

    const apply = (...args: string[]) =>
      execFileSync("bash", [applyScript, ...args], {
        env: { ...process.env, PODWAY_ROOT: root, PODWAY_BUNDLE_MIN_FREE_MB: "1" },
        stdio: "pipe",
      }).toString();
    apply("install", out);
    // inevitable-mollusk on 0.8.145 (2026-12-01) still held all three old parts (~1.3 GB): gc only ran after an
    // apply, and that apply was cut off. Once the 24 h rollback window is over, gc drops them.
    execFileSync("touch", ["-h", "-d", "-25 hours", path.join(lib, "current")]);
    apply("gc");
    const codex = path.join(root, "usr/local/bin/codex");
    expect(await fs.readFile(codex, "utf8")).toBe("standalone-0.172.0\n");
    expect(apply("parts").trim().split("\n")).toEqual(["claude-code-9.9.9", "codex-standalone-0.172.0"]);
    // No rollback target is left: rollback refuses and codex keeps working.
    expect(() => apply("rollback")).toThrow(/no previous release/);
    expect(await fs.readFile(codex, "utf8")).toBe("standalone-0.172.0\n");
  });
});
