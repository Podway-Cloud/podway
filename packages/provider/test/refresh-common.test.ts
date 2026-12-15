import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

// Live config-refresh (docs/plans/live-config-refresh.md): refresh-common.sh holds the idempotent,
// hash-guarded refresh functions that BOTH init.sh (at boot) and podway-refresh (on demand, no
// restart) run. These tests SOURCE the real file and drive each function against temp dirs — so the
// exact code the control plane execs on a running pod is covered, not a paraphrase.

const here = path.dirname(fileURLToPath(import.meta.url));
const lib = path.resolve(here, "../pod-base/refresh-common.sh");

/** Source refresh-common.sh and run one function with env overrides pointing at temp paths. */
function run(fn: string, env: Record<string, string>): void {
  execFileSync("bash", ["-c", `set -u; . "${lib}"; ${fn}`], {
    env: { ...process.env, SETTINGS_OWNER: os.userInfo().username, RULES_OWNER: os.userInfo().username, ...env },
    stdio: "pipe",
  });
}

async function tmp(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), "pb-refresh-"));
}

describe("refresh-common.sh — shared config-refresh ops", () => {
  it("pb_refresh_runtime_rules writes CLAUDE.md and is idempotent", async () => {
    const dir = await tmp();
    try {
      const src = path.join(dir, "rules.md");
      const md = path.join(dir, "CLAUDE.md");
      await fs.writeFile(src, "# universal rules v1\n");
      const env = { RULES_SRC: src, CLAUDE_MD: md, RULES_MARKER: path.join(dir, ".h") };
      run("pb_refresh_runtime_rules", env);
      expect(await fs.readFile(md, "utf8")).toContain("universal rules v1");
      run("pb_refresh_runtime_rules", env); // idempotent
      expect(await fs.readFile(md, "utf8")).toContain("universal rules v1");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("pb_refresh_settings merges the managed permission slice and preserves other keys", async () => {
    const dir = await tmp();
    try {
      const spec = path.join(dir, "spec.json");
      const settings = path.join(dir, "settings.json");
      await fs.writeFile(
        spec,
        JSON.stringify({ permissions: { rules: { defaultMode: "acceptEdits", allow: ["Read"], deny: ["Bash(x)"], ask: [] } } }),
      );
      // A podway-shaped file (allow matches the preset's signature) with a NON-managed key and a
      // STALE deny — the refresh should update the managed slice and preserve someAppKey. (A file
      // WITHOUT the podway allow-signature is treated as user-owned and left untouched — by design.)
      await fs.writeFile(
        settings,
        JSON.stringify({ someAppKey: true, defaultMode: "acceptEdits", permissions: { allow: ["Read"], deny: [], ask: [] } }),
      );
      const env = { SETTINGS_SPEC: spec, SETTINGS_JSON: settings, SETTINGS_MARKER: path.join(dir, ".sh"), STOP_HOOK: path.join(dir, "absent.py") };
      run("pb_refresh_settings", env);
      const s = JSON.parse(await fs.readFile(settings, "utf8"));
      expect(s.permissions.deny).toContain("Bash(x)"); // managed slice refreshed from the preset
      expect(s.someAppKey).toBe(true); // non-managed key preserved
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("pb_refresh_claude_skills mirrors delivered skills into place", async () => {
    const dir = await tmp();
    try {
      const src = path.join(dir, "skills");
      const dest = path.join(dir, "dest");
      await fs.mkdir(path.join(src, "demo"), { recursive: true });
      await fs.writeFile(path.join(src, "demo", "SKILL.md"), "skill v1\n");
      run("pb_refresh_claude_skills", { CLAUDE_SKILLS_SRC: src, CLAUDE_SKILLS_DEST: dest, SPEC: path.join(dir, "nospec.json") });
      expect(await fs.readFile(path.join(dest, "demo", "SKILL.md"), "utf8")).toContain("skill v1");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("pb_refresh_work_rules assembles project rules (non-BYO) and never clobbers a user edit", async () => {
    const dir = await tmp();
    try {
      const work = path.join(dir, "work");
      await fs.mkdir(path.join(work, ".claude", "rules"), { recursive: true });
      await fs.writeFile(path.join(work, ".claude", "rules", "web.md"), "# web rule\nbody\n");
      const spec = path.join(dir, "spec.json");
      await fs.writeFile(spec, JSON.stringify({ agents: ["claude-code"] })); // no githubRepo → non-BYO
      const env = { WORK: work, SPEC: spec };
      run("pb_refresh_work_rules", env);
      const claudeMd = path.join(work, "CLAUDE.md");
      expect(await fs.readFile(claudeMd, "utf8")).toContain("web rule");
      // user edits it → refresh must leave it alone
      await fs.writeFile(claudeMd, "MY EDIT");
      run("pb_refresh_work_rules", env);
      expect(await fs.readFile(claudeMd, "utf8")).toBe("MY EDIT");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  // ogo.co.il growth, 2026-11-04 and -05 01:09: a pod-agent restart (night bundle apply) ran init's home
  // chown, which re-owned ~/ops/espo/db (MariaDB, uid 999) to dev — MariaDB died on EACCES. fakeroot fakes
  // the other uids (CI box has it); inside it the test user reads as root, and "dev" is uid 1000.
  it("pb_chown_home re-owns root's files only; a container's bind mount keeps its uid", async () => {
    const dir = await tmp();
    try {
      for (const d of ["ops/espo/db/mysql", "ops/espo/data", "work", ".docker-data/vol"]) await fs.mkdir(path.join(dir, d), { recursive: true });
      await fs.writeFile(path.join(dir, "ops/espo/db/mysql/ibdata1"), "");
      const out = execFileSync("fakeroot", ["bash", "-c", `set -u; . "${lib}"
        chown -R 999:999 "$H/ops/espo/db"; chown -R 33:33 "$H/ops/espo/data"; chown 1000:1000 "$H/ops"
        chown -R 10001:10001 "$H/.docker-data/vol"
        CHOWN_HOME="$H" CHOWN_OWNER=1000 pb_chown_home
        for p in ops ops/espo ops/espo/db ops/espo/db/mysql/ibdata1 ops/espo/data work .docker-data/vol; do stat -c "%u $p" "$H/$p"; done`], {
        env: { ...process.env, H: dir },
      }).toString();
      expect(out).toContain("999 ops/espo/db\n");
      expect(out).toContain("999 ops/espo/db/mysql/ibdata1\n");
      expect(out).toContain("33 ops/espo/data\n");
      expect(out).toContain("10001 .docker-data/vol\n");
      expect(out).toContain("1000 ops/espo\n"); // root-owned under dev's tree → dev's
      expect(out).toContain("1000 work\n");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  // Every pod's image carries all four Next templates' node_modules (~2.3 GB on a 9.6 GB root disk);
  // a pod only ever bind-mounts its OWN (envName is fixed at create). Boot deletes the rest.
  describe("pb_trim_env_templates", () => {
    async function seed(dir: string, names: string[]): Promise<void> {
      for (const n of names) {
        await fs.mkdir(path.join(dir, n, "node_modules", "pkg"), { recursive: true });
        await fs.writeFile(path.join(dir, n, "node_modules", "pkg", "index.js"), "x".repeat(1000));
        await fs.writeFile(path.join(dir, n, "package.json"), "{}");
      }
      await fs.mkdir(path.join(dir, "ghost", "bin"), { recursive: true }); // an app template: no node_modules
    }
    const trim = (dir: string, env: string): string =>
      execFileSync("bash", ["-c", `set -u; . "${lib}"; pb_trim_env_templates "$1"`, "_", env], {
        env: { ...process.env, TPL_ROOT: dir },
        encoding: "utf8",
      });
    const has = (dir: string, n: string) => fs.stat(path.join(dir, n, "node_modules")).then(() => true, () => false);
    const tpls = ["doc-qa", "first-10-customers", "morning-ops-robot", "nextjs-starter"];

    it("keeps only the pod's own template node_modules, logs freed bytes, and is idempotent", async () => {
      const dir = await tmp();
      try {
        await seed(dir, tpls);
        const out = trim(dir, "nextjs-starter");
        expect(await has(dir, "nextjs-starter")).toBe(true);
        for (const n of ["doc-qa", "first-10-customers", "morning-ops-robot"]) expect(await has(dir, n)).toBe(false);
        // template SOURCE stays (only node_modules goes); app templates untouched
        expect(await fs.readFile(path.join(dir, "doc-qa", "package.json"), "utf8")).toBe("{}");
        expect(await fs.stat(path.join(dir, "ghost", "bin")).then(() => true)).toBe(true);
        const freed = Number(/freed (\d+) bytes/.exec(out)?.[1]);
        expect(freed).toBeGreaterThanOrEqual(3000);
        expect(trim(dir, "nextjs-starter")).toMatch(/freed 0 bytes/);
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });

    it("a pod with no Next template (byo-project, an app) keeps none", async () => {
      const dir = await tmp();
      try {
        await seed(dir, tpls);
        trim(dir, "byo-project");
        for (const n of tpls) expect(await has(dir, n)).toBe(false);
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });

    it("an empty or malformed envName deletes nothing", async () => {
      const dir = await tmp();
      try {
        await seed(dir, tpls);
        for (const bad of ["", "../nextjs-starter", "a b", "*"]) {
          expect(trim(dir, bad)).toMatch(/skipped/);
        }
        for (const n of tpls) expect(await has(dir, n)).toBe(true);
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });

    it("init.sh runs it at boot with the pod's envName (wiring check, source-scan)", async () => {
      const init = await fs.readFile(path.resolve(here, "../pod-base/init.sh"), "utf8");
      expect(init).toMatch(/^pb_trim_env_templates "\$ENV_NAME"/m);
    });
  });

  describe("pb_grow_root — root disk found by mount, not by name", () => {
    /** Runs pb_grow_root with shimmed tools: `/` mounted from `src`, whose parent disk is `disk`. */
    async function grow(src: string, disk: string): Promise<string[]> {
      const d = await tmp();
      try {
        const log = path.join(d, "log");
        const bin = path.join(d, "bin");
        await fs.mkdir(bin);
        await fs.mkdir(path.join(d, "sys", src.replace(/^.*\//, "")), { recursive: true });
        await fs.writeFile(path.join(d, "sys", src.replace(/^.*\//, ""), "partition"), "2\n");
        const shim = (name: string, body: string) =>
          fs.writeFile(path.join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
        await shim("findmnt", `echo '${src}'`);
        await shim("lsblk", `echo '${disk}'`);
        await shim("growpart", `echo "growpart $*" >> '${log}'`);
        await shim("resize2fs", `echo "resize2fs $*" >> '${log}'`);
        run("pb_grow_root", { PATH: `${bin}:${process.env.PATH}`, GROW_SYS_BLOCK: path.join(d, "sys") });
        return (await fs.readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean);
      } finally {
        await fs.rm(d, { recursive: true, force: true });
      }
    }

    it("grows sdb when root is on sdb (incus-growpart's hard-coded sda never would)", async () => {
      expect(await grow("/dev/sdb2", "sdb")).toEqual(["growpart /dev/sdb 2", "resize2fs /dev/sdb2"]);
    });

    it("grows sda when root is on sda", async () => {
      expect(await grow("/dev/sda2", "sda")).toEqual(["growpart /dev/sda 2", "resize2fs /dev/sda2"]);
    });

    it("does nothing in a container (root is overlay, not a block device)", async () => {
      expect(await grow("overlay", "")).toEqual([]);
    });

    it("init.sh calls it on every boot", async () => {
      const init = await fs.readFile(path.resolve(here, "../pod-base/init.sh"), "utf8");
      expect(init).toMatch(/^pb_grow_root \|\| true/m);
    });
  });
});
