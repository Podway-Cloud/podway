import { constants as fsConstants } from "node:fs";
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { promises as fs, readFileSync } from "node:fs";
import os from "node:os";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const podBase = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "pod-base");
const initSh = path.join(podBase, "init.sh");
const refreshLib = path.join(podBase, "refresh-common.sh");
const cliDriftCanary = path.resolve(podBase, "../../../scripts/incus/cli-drift-canary.sh");

describe("CLI drift canary", () => {
  // The CLIs ride the app bundle (fast-ship-loop D3a): the canary builds + gates a BUNDLE with the exact
  // candidates, and fails closed when it cannot resolve them or the bundle carries other versions.
  it("builds a bundle with the exact requested candidates, gates it, and fails closed", async () => {
    const src = await fs.readFile(cliDriftCanary, "utf8");
    expect(src).toContain('CLAUDE_CANDIDATE="${CLAUDE_CANDIDATE:-latest}"');
    expect(src).toContain('CODEX_CANDIDATE="${CODEX_CANDIDATE:-latest}"');
    expect(src).toContain('CLAUDE_CODE_VERSION="$CL_NEW" CODEX_VERSION="$CX_NEW" bash "$HERE/build-bundle.sh"');
    expect(src).toContain('IMAGE=pod-base OUT="$OUT" bash "$HERE/bundle-gate.sh"');
    expect(src).not.toMatch(/npm i(nstall)? -g/);
    expect(src).not.toMatch(/build-bundle\.sh[^\n]+\|\| true/);
    expect(src.match(/candidate version mismatch/g)?.length).toBe(2);
    expect(src).toContain("CANARY_RESULT pass=$PASS claude_old=");
  });
});

/** Task 5.3: wake must not re-run setup — the init contract uses run-once markers. */
describe("pod-base first-boot init", () => {
  it("guards seeding and setup behind markers on the persistent volume", async () => {
    const src = await fs.readFile(initSh, "utf8");
    expect(src).toContain("MARKER=/home/dev/.podway-seeded");
    expect(src).toContain("SETUP_MARKER=/home/dev/.podway-setup-done");
    // Seed phase skips when already seeded and stamps its marker after.
    expect(src).toMatch(/if \[ -f "\$MARKER" \]/);
    expect(src).toContain('touch "$MARKER"');
    // Clone+setup phase is guarded by its own marker and stamps it when done.
    expect(src).toMatch(/\[ ! -f "\$SETUP_MARKER" \]/);
    expect(src).toContain('touch "$SETUP_MARKER"');
  });

  it("runs repo clone + setup in the background so the terminal isn't blocked", async () => {
    const src = await fs.readFile(initSh, "utf8");
    // The clone/setup subshell is backgrounded and logged.
    expect(src).toMatch(/\) >> "\$SETUP_LOG" 2>&1 &/);
    expect(src).toContain("git clone");
    // Clone goes via a temp dir so a non-empty workspace can't break it.
    expect(src).toContain(".podway-clone");
  });

  it("never bakes or injects credentials (per-pod login: each pod does /login)", async () => {
    const src = await fs.readFile(initSh, "utf8");
    expect(src).not.toMatch(/ANTHROPIC_API_KEY|OAUTH_TOKEN|AUTH_TOKEN=/);
    // The credential-injection phase is gone: no /etc/podway/credentials handling.
    expect(src).not.toContain("/etc/podway/credentials");
  });

  // 2026-10-19: an update erased the afisha crawler's work in /tmp (Claude's default temp folder).
  it("keeps Claude's temp folder on the home volume: private, dev-owned, pruned, for login shells too", async () => {
    const src = await fs.readFile(initSh, "utf8");
    const agentMain = await fs.readFile(path.join(podBase, "..", "..", "pod-agent", "src", "main.ts"), "utf8");
    expect(src).toContain("CLAUDE_TMP=/home/dev/.cache/claude-tmp");
    expect(src).toContain('chmod 700 "$CLAUDE_TMP"');
    expect(src).toMatch(/find "\$CLAUDE_TMP" -mindepth 1 -type f -mtime \+14 -delete/);
    expect(src).toContain("export CLAUDE_CODE_TMPDIR=$CLAUDE_TMP\" > /etc/profile.d/podway-claude-tmp.sh");
    expect(agentMain).toContain("CLAUDE_CODE_TMPDIR: `${home}/.cache/claude-tmp`");
  });

  // 2026-11-13: Jest + Node caches in /tmp filled the 9.6 GB root disk (ogo.co.il dev at 85%).
  it("puts dev's temp files (TMPDIR) on the home volume, for dev only, pruned", async () => {
    const src = await fs.readFile(initSh, "utf8");
    const agentMain = await fs.readFile(path.join(podBase, "..", "..", "pod-agent", "src", "main.ts"), "utf8");
    expect(src).toContain("DEV_TMP=/home/dev/.cache/tmp");
    expect(src).toMatch(/find "\$DEV_TMP" -mindepth 1 -type f -mtime \+14 -delete/);
    expect(src).toContain('export TMPDIR=$DEV_TMP; fi" > /etc/profile.d/podway-tmpdir.sh');
    expect(agentMain).toContain("TMPDIR: `${home}/.cache/tmp`");
  });

  // 2026-10-19: create-next-app now wires Tailwind THROUGH next.config.ts; replacing the file dropped it
  // and the v0.8.62 build failed ("@apply unknown"). The image must patch the file, never overwrite it.
  it("patches the starter's next.config.ts (keeps Tailwind) instead of replacing it", async () => {
    const df = await fs.readFile(path.join(podBase, "Dockerfile"), "utf8");
    expect(df).toContain("sed -i 's|const nextConfig: NextConfig = {|");
    expect(df).toContain("grep -q allowedDevOrigins next.config.ts");
    expect(df).not.toMatch(/printf '[^']*NextConfig[^']*' > next\.config\.ts/);
  });

  it("locks the app-secrets file 0600 dev-owned and wires the universal loader", async () => {
    const src = await fs.readFile(initSh, "utf8");
    // The secrets file is dev-owned and unreadable by others.
    expect(src).toContain("chmod 600 /etc/podway/secrets.env");
    expect(src).toContain("chown dev:dev /etc/podway/secrets.env");
    // One loader sourced by every shell type under `set -a` (secrets-load.sh via
    // BASH_ENV + profile.d + ~/.bashrc) so values reach process.env everywhere.
    expect(src).toContain("set -a; . /etc/podway/secrets.env; set +a");
    expect(src).toContain("BASH_ENV=/etc/podway/secrets-load.sh");
    expect(src).toContain("/etc/profile.d/podway-secrets.sh");
    // Added idempotently to ~/.bashrc (persistent), never written into ~/work.
    expect(src).toContain("grep -q 'secrets-load.sh'");
    expect(src).not.toMatch(/work\/\.env/);
  });

  it("enforces egress every boot (not marker-guarded) and drops sudo when locked down", async () => {
    const src = await fs.readFile(initSh, "utf8");
    // Gated on the resolved policy, not a run-once marker (iptables is ephemeral).
    expect(src).toContain('.get("egress")');
    expect(src).toMatch(/EGRESS_ENFORCE[\s\S]*if \[ -n "\$EGRESS_ENFORCE" \]/);
    expect(src).not.toMatch(/EGRESS_MARKER|podway-egress-done/);
    // The transparent-redirect contract: REDIRECT 80/443, spare the redirected
    // hop to :3129 (the fix that made allowed traffic actually reach the proxy),
    // exclude the proxy's own marked dials, and REJECT everything else.
    expect(src).toContain("REDIRECT --to-ports 3129");
    expect(src).toContain("--dport 3129 -j ACCEPT");
    expect(src).toContain("--mark 0x1 -j RETURN");
    expect(src).toContain("-j REJECT");
    // Fly's control net + hallpass SSH stay reachable so `fly ssh`/logs survive
    // the REJECT-all (ESTABLISHED alone doesn't match hallpass replies here).
    expect(src).toContain("fdaa::/16 -j ACCEPT");
    expect(src).toContain("--sport 22 -j ACCEPT");
    // Root would let the agent flush the rules, so enforcement removes dev sudo.
    expect(src).toContain("rm -f /etc/sudoers.d/dev");
  });
});

describe("pod-base runtime-literacy layer", () => {
  const dockerfile = path.join(podBase, "Dockerfile");
  const cli = path.join(podBase, "podway");

  it("bakes the runtime layer and ships NO podbay back-compat shims", async () => {
    const df = await fs.readFile(dockerfile, "utf8");
    expect(df).toContain("/usr/local/bin/podway-init");
    expect(df).toContain("/opt/podway/runtime-rules.md");
    expect(df).toContain("chmod +x /usr/local/bin/podway-init");
    // Zero-traces guard. The `podbay*` forwarders (`exec podway* "$@"`) were removed once every pod
    // ran a podway-native image (verified 15/16 + the last one updating, 2026-09-04). They must not
    // come back: a re-introduced shim silently keeps the old name alive on every future image.
    expect(df).not.toMatch(/bin\/podbay/);
    const shims = (await fs.readdir(podBase)).filter((f) => f.startsWith("podbay"));
    expect(shims, "podbay shim files must not exist in pod-base").toEqual([]);
  });

  /**
   * Regression guard for the 2026-07-24 outage (pod prime-cat-8ba8). Claude Code writes
   * ~/.claude.json itself during /login, so a `[ ! -f ]` create-branch never ran and the
   * repair pass covered only the two remote-control keys. `bypassPermissionsModeAccepted`
   * was therefore never set, the pod hit the "Bypass Permissions mode" accept screen whose
   * DEFAULT is "No, exit", Claude exited, and the scripted RC + kickoff keystrokes went to
   * bash. The seed must therefore REPAIR an existing config, not just create a missing one.
   */
  describe("claude first-run config seeding", () => {
    async function runSeed(dir: string, existing?: unknown) {
      const src = await fs.readFile(initSh, "utf8");
      const after = src.split(">>> podway:claude-config-seed")[1];
      expect(after, "sentinel-delimited claude-config-seed block must exist").toBeTruthy();
      const block = after.slice(after.indexOf("\n") + 1).split("<<< podway:claude-config-seed")[0];
      const heredoc = block.split("<<'PY'")[1];
      expect(heredoc, "python heredoc must be extractable").toBeTruthy();
      // drop the rest of the `python3 - <<'PY' || true` line before the body starts
      const py = heredoc.slice(heredoc.indexOf("\n") + 1).split("\nPY")[0];
      const cfgPath = path.join(dir, ".claude.json");
      if (existing !== undefined) await fs.writeFile(cfgPath, JSON.stringify(existing));
      else await fs.rm(cfgPath, { force: true });
      const script = path.join(dir, "seed.py");
      await fs.writeFile(script, py!);
      execFileSync("python3", [script], { env: { ...process.env, PODWAY_CLAUDE_JSON: cfgPath } });
      return JSON.parse(await fs.readFile(cfgPath, "utf8"));
    }

    it("creates the config when absent", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-cfg-"));
      try {
        const cfg = await runSeed(dir);
        expect(cfg.bypassPermissionsModeAccepted).toBe(true);
        expect(cfg.remoteControlAtStartup).toBe(true);
        expect(cfg.projects["/home/dev/work"].hasTrustDialogAccepted).toBe(true);
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });

    it("REPAIRS a config Claude Code created during /login (the outage case)", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-cfg-"));
      try {
        // exactly what the broken pod had: Claude's own file, no bypass flag
        const cfg = await runSeed(dir, { hasCompletedOnboarding: true, projects: {} });
        expect(cfg.bypassPermissionsModeAccepted).toBe(true);
        expect(cfg.projects["/home/dev/work"].hasTrustDialogAccepted).toBe(true);
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });

    it("never clobbers a choice the user actually made", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-cfg-"));
      try {
        const cfg = await runSeed(dir, { theme: "light", remoteControlAtStartup: false });
        expect(cfg.theme).toBe("light");
        expect(cfg.remoteControlAtStartup).toBe(false);
        expect(cfg.bypassPermissionsModeAccepted).toBe(true); // still repaired
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });
  });

  /**
   * Codex's "Do you trust the contents of this directory?" gate blocks the post-login
   * session until a keypress (reported live 2026-07-26). It's suppressed by a trusted-project
   * entry in ~/.codex/config.toml, verified on codex-cli 0.145.0. The seed must survive codex
   * writing that file itself, so — like the claude seed — this runs the real block against a
   * temp config, covering create, append-alongside-codex's-own-settings, and respect-decline.
   */
  describe("codex directory-trust seeding", () => {
    /** Read a TOML file as JSON via python's tomllib, so node can assert on it. */
    function readToml(file: string): Record<string, any> {
      const out = execFileSync(
        "python3",
        ["-c", "import tomllib,json,sys;print(json.dumps(tomllib.load(open(sys.argv[1],'rb'))))", file],
        { encoding: "utf8" },
      );
      return JSON.parse(out);
    }

    async function runSeed(dir: string, existing?: string) {
      const src = await fs.readFile(initSh, "utf8");
      const after = src.split(">>> podway:codex-config-seed")[1];
      expect(after, "sentinel-delimited codex-config-seed block must exist").toBeTruthy();
      const block = after.slice(after.indexOf("\n") + 1).split("<<< podway:codex-config-seed")[0];
      const heredoc = block.split("<<'PY'")[1];
      expect(heredoc, "python heredoc must be extractable").toBeTruthy();
      const py = heredoc.slice(heredoc.indexOf("\n") + 1).split("\nPY")[0];
      const cfgPath = path.join(dir, "config.toml");
      if (existing !== undefined) await fs.writeFile(cfgPath, existing);
      else await fs.rm(cfgPath, { force: true });
      const script = path.join(dir, "seed_codex.py");
      await fs.writeFile(script, py!);
      execFileSync("python3", [script], { env: { ...process.env, PODWAY_CODEX_TOML: cfgPath } });
      return readToml(cfgPath);
    }

    it("creates the config and trusts the workspace + fallback when absent", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-codex-"));
      try {
        const cfg = await runSeed(dir);
        expect(cfg.projects["/home/dev/work"].trust_level).toBe("trusted");
        expect(cfg.projects["/home/dev"].trust_level).toBe("trusted");
        expect(cfg.approval_policy).toBe("never");
        expect(cfg.sandbox_mode).toBe("danger-full-access");
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });

    it("appends trust alongside a config codex wrote, preserving its settings", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-codex-"));
      try {
        const cfg = await runSeed(dir, '[tui]\ntheme = "dark"\n');
        expect(cfg.tui.theme).toBe("dark"); // codex's own setting untouched
        expect(cfg.approval_policy).toBe("never");
        expect(cfg.sandbox_mode).toBe("danger-full-access");
        expect(cfg.projects["/home/dev/work"].trust_level).toBe("trusted");
        expect(cfg.projects["/home/dev"].trust_level).toBe("trusted");
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });

    it("never overrides a path the user already decided (present → skip)", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-codex-"));
      try {
        // user explicitly declined trust for the workspace on a prior boot
        const cfg = await runSeed(dir, '[projects."/home/dev/work"]\ntrust_level = "untrusted"\n');
        expect(cfg.projects["/home/dev/work"].trust_level).toBe("untrusted"); // respected
        expect(cfg.projects["/home/dev"].trust_level).toBe("trusted"); // fallback still added
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });

    it("preserves explicit permission settings and is idempotent", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-codex-"));
      try {
        const cfg = await runSeed(dir, 'approval_policy = "on-request"\nsandbox_mode = "read-only"\n');
        expect(cfg.approval_policy).toBe("on-request");
        expect(cfg.sandbox_mode).toBe("read-only");
        const text = await fs.readFile(path.join(dir, "config.toml"), "utf8");
        expect(await runSeed(dir, text)).toEqual(cfg);
        expect(await fs.readFile(path.join(dir, "config.toml"), "utf8")).toBe(text);
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });

    it("seeds root defaults even when similarly named keys exist in a profile", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-codex-"));
      try {
        const cfg = await runSeed(dir, '[profiles.review]\napproval_policy = "on-request"\nsandbox_mode = "read-only"\n');
        expect(cfg.approval_policy).toBe("never");
        expect(cfg.sandbox_mode).toBe("danger-full-access");
        expect(cfg.profiles.review.sandbox_mode).toBe("read-only");
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });
  });

  /**
   * Codex reads neither ~/.claude/CLAUDE.md nor ~/work/CLAUDE.md — only AGENTS.md. Codex
   * DOES read the global ~/.codex/AGENTS.md (verified live on codex-cli 0.145.0), so the
   * universal + env rules are assembled there in a delimited podway block: non-destructive,
   * idempotent, codex-only. This runs the real block against temp paths.
   */
  describe("codex AGENTS.md rule assembly", () => {
    async function runAssemble(
      dir: string,
      agent: string,
      opts: { rules?: Record<string, string>; runtime?: string; existing?: string } = {},
    ) {
      const src = await fs.readFile(refreshLib, "utf8");
      const after = src.split(">>> podway:codex-agents-rules")[1];
      expect(after, "sentinel-delimited codex-agents-rules block must exist").toBeTruthy();
      const block = after.slice(after.indexOf("\n") + 1).split("<<< podway:codex-agents-rules")[0];
      const heredoc = block.split("<<'PY'")[1];
      const py = heredoc.slice(heredoc.indexOf("\n") + 1).split("\nPY")[0];
      const runtimePath = path.join(dir, "runtime-rules.md");
      await fs.writeFile(runtimePath, opts.runtime ?? "UNIVERSAL: confirm before outbound.");
      const rulesDir = path.join(dir, "rules");
      await fs.mkdir(rulesDir, { recursive: true });
      for (const [name, body] of Object.entries(opts.rules ?? {})) {
        await fs.writeFile(path.join(rulesDir, name), body);
      }
      const dst = path.join(dir, "AGENTS.md");
      if (opts.existing !== undefined) await fs.writeFile(dst, opts.existing);
      else await fs.rm(dst, { force: true });
      const script = path.join(dir, "agents.py");
      await fs.writeFile(script, py!);
      execFileSync("python3", [script], {
        env: {
          ...process.env,
          PODWAY_AGENT: agent,
          PODWAY_CODEX_AGENTS: dst,
          PODWAY_RUNTIME_RULES: runtimePath,
          PODWAY_ENV_RULES_DIR: rulesDir,
        },
      });
      return fs.readFile(dst, "utf8").catch(() => null);
    }

    it("assembles universal + env rules into ~/.codex/AGENTS.md for a codex pod", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-agents-"));
      try {
        const out = await runAssemble(dir, "codex", {
          rules: { "web-build-discipline.md": "ENV RULE: verify the build." },
        });
        expect(out).toContain("UNIVERSAL: confirm before outbound.");
        expect(out).toContain("ENV RULE: verify the build.");
        expect(out).toContain("BEGIN:podway-runtime");
        expect(out).toContain("END:podway-runtime");
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });

  /** Run the REAL stop-hook registration block from refresh-common.sh against temp paths. */
  async function runStopHook(dir: string, settings: string, hook: string) {
    const src = readFileSync(refreshLib, "utf8");
    const after = src.split(">>> podway:stop-hook")[1];
    expect(after, "sentinel-delimited stop-hook block must exist").toBeTruthy();
    const block = after.slice(after.indexOf("\n") + 1).split("<<< podway:stop-hook")[0];
    const script = path.join(dir, "run-stophook.sh");
    await fs.writeFile(script, `#!/usr/bin/env bash\nset -u\n${block}\n`);
    execFileSync("bash", [script], {
      env: { ...process.env, SETTINGS_JSON: settings, STOP_HOOK: hook, SETTINGS_OWNER: "" },
    });
  }

  it("removes a stop hook left at the pre-rename /opt/podbay path", async () => {
    // Pods registered before the rename carry /opt/podbay/hooks/relentless-stop.py. That directory
    // no longer exists, so claude printed "not found" into the owner's session on EVERY turn — and
    // the old refresh only checked whether the NEW path was present, so it appended and left the
    // corpse firing (both were registered on test:1, 2026-09-05).
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-stophook-"));
    try {
      const settings = path.join(dir, "settings.json");
      const hook = path.join(dir, "relentless-stop.py");
      await fs.writeFile(hook, "#!/usr/bin/env python3\n");
      await fs.writeFile(
        settings,
        JSON.stringify({
          hooks: {
            Stop: [
              { hooks: [{ type: "command", command: "/opt/podbay/hooks/relentless-stop.py" }] },
              { hooks: [{ type: "command", command: "/home/dev/my-own-hook.sh" }] },
            ],
          },
        }),
      );
      await runStopHook(dir, settings, hook);
      const out = JSON.parse(await fs.readFile(settings, "utf8"));
      const cmds = (out.hooks.Stop as Array<{ hooks: Array<{ command: string }> }>).flatMap((g) =>
        g.hooks.map((h) => h.command),
      );
      expect(cmds).not.toContain("/opt/podbay/hooks/relentless-stop.py");
      expect(cmds).toContain(hook); // the current one is registered
      expect(cmds).toContain("/home/dev/my-own-hook.sh"); // the OWNER's hook survives
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

    /**
     * The DERIVATION of CODEX_SA_AGENT from the pod spec — which runSeed bypasses by
     * injecting the value. It was `agents[0]`, so a Claude pod that later gained
     * Codex never got the daemon binary and its remote control could never start.
     */
    it("derives 'codex' when codex is ANY declared agent, not just the primary", async () => {
      const src = await fs.readFile(initSh, "utf8");
      const m = src.match(/CODEX_SA_AGENT="\$\{CODEX_SA_AGENT:-\$\(python3 -c '([^']+)'/);
      expect(m, "the spec-derivation one-liner must be findable").toBeTruthy();
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-sa-derive-"));
      try {
        const derive = async (agents: string[] | null): Promise<string> => {
          const specPath = path.join(dir, "pod-spec.json");
          await fs.writeFile(specPath, JSON.stringify(agents === null ? {} : { agents }));
          const code = m![1].replace('"/etc/podway/pod-spec.json"', JSON.stringify(specPath));
          return execFileSync("python3", ["-c", code]).toString().trim();
        };
        expect(await derive(["claude-code", "codex"])).toBe("codex"); // the live failure
        expect(await derive(["codex", "claude-code"])).toBe("codex");
        expect(await derive(["codex"])).toBe("codex");
        expect(await derive(["claude-code"])).toBe("claude-code"); // still no seed for it
        expect(await derive([])).toBe("");
        expect(await derive(null)).toBe("");
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });

    it("does nothing for a non-codex pod", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-agents-"));
      try {
        expect(await runAssemble(dir, "claude-code")).toBeNull();
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });

    it("replaces its own block and preserves content outside it (non-destructive)", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-agents-"));
      try {
        const existing =
          "# My own notes\nkeep me\n\n<!-- BEGIN:podway-runtime (authored by Podway - do not edit; regenerated each boot) -->\nOLD RULES\n<!-- END:podway-runtime -->\n";
        const out = await runAssemble(dir, "codex", {
          runtime: "UNIVERSAL v2.",
          existing,
        });
        expect(out).toContain("# My own notes");
        expect(out).toContain("keep me");
        expect(out).toContain("UNIVERSAL v2.");
        expect(out).not.toContain("OLD RULES");
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });
  });

  /**
   * The universal runtime rules must REFRESH, not seed-once. This replaced a source-grep
   * test that asserted `[ ! -f ~/.claude/CLAUDE.md ]` — i.e. it encoded the bug as the
   * spec. /home/dev is a persistent volume, so "write only if absent" meant a pod created
   * once never received a rules update: the confirm-before-outbound security rule shipped
   * 2026-07-23 and reached ZERO live pods. So this runs the real block against temp paths.
   */
  describe("universal runtime rules refresh (not seed-once)", () => {
    /** Extract the sentinel-delimited block from init.sh and run it with overridden paths. */
    async function runRefresh(dir: string, rulesText: string) {
      const src = await fs.readFile(refreshLib, "utf8");
      const after = src.split(">>> podway:runtime-rules-refresh")[1];
      expect(after, "sentinel-delimited rules-refresh block must exist in init.sh").toBeTruthy();
      // drop the remainder of the sentinel's own comment line, else it runs as a command
      const block = after.slice(after.indexOf("\n") + 1).split("<<< podway:runtime-rules-refresh")[0];
      const rulesSrc = path.join(dir, "runtime-rules.md");
      await fs.writeFile(rulesSrc, rulesText);
      const script = path.join(dir, "run-block.sh");
      await fs.writeFile(script, `#!/usr/bin/env bash\nset -u\n${block}\n`);
      execFileSync("bash", [script], {
        env: {
          ...process.env,
          RULES_SRC: rulesSrc,
          CLAUDE_MD: path.join(dir, "claude", "CLAUDE.md"),
          RULES_MARKER: path.join(dir, "claude", ".podway-runtime-hash"),
          // don't attempt dev:dev in a test sandbox
          RULES_OWNER: `${os.userInfo().username}`,
        },
      });
      const read = async (p: string) => fs.readFile(path.join(dir, "claude", p), "utf8").catch(() => null);
      return { claudeMd: await read("CLAUDE.md"), sidecar: await read("podway-runtime.md") };
    }

    it("writes the rules on a fresh pod, refreshes them on update, and never clobbers user edits", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-rules-"));
      try {
        // fresh pod → rules installed
        expect((await runRefresh(dir, "RULES v1")).claudeMd).toBe("RULES v1");

        // THE REGRESSION: rules updated, file untouched since we wrote it → must refresh
        expect((await runRefresh(dir, "RULES v2 outbound gate")).claudeMd).toBe("RULES v2 outbound gate");

        // user edited their CLAUDE.md → preserve it, deliver the update alongside
        await fs.writeFile(path.join(dir, "claude", "CLAUDE.md"), "MY OWN NOTES");
        const edited = await runRefresh(dir, "RULES v3");
        expect(edited.claudeMd).toBe("MY OWN NOTES");
        expect(edited.sidecar).toBe("RULES v3");
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });

  });

  /**
   * $WORK/CLAUDE.md assembly (env rules → project CLAUDE.md). Was seed-once on the
   * persistent volume — a rule change never reached existing pods (the "shipped but
   * never delivered" class; 2026-07-28 seed-once audit). Now the same hash-marker
   * policy as the runtime rules above: refresh when our last write is untouched,
   * never clobber a user edit. Runs the REAL init.sh block against temp dirs.
   */
  describe("settings.json permission refresh (not seed-once)", () => {
    const GUARDED = {
      defaultMode: "acceptEdits",
      allow: ["Read(~/**)", "Edit(~/**)", "Bash(*)"],
      deny: ["Bash(git push --force*)"],
      ask: [],
    };
    /** Run the REAL init.sh settings-refresh block against temp paths. `existing`
     * undefined = leave whatever is on disk (for multi-run marker tests). */
    async function runSettings(dir: string, rules: object, existing?: object) {
      const src = readFileSync(refreshLib, "utf8");
      const after = src.split(">>> podway:settings-refresh")[1];
      expect(after, "sentinel-delimited settings-refresh block must exist in init.sh").toBeTruthy();
      const block = after.slice(after.indexOf("\n") + 1).split("<<< podway:settings-refresh")[0];
      const spec = path.join(dir, "pod-spec.json");
      await fs.writeFile(spec, JSON.stringify({ permissions: { rules } }));
      const settings = path.join(dir, "settings.json");
      if (existing !== undefined) await fs.writeFile(settings, JSON.stringify(existing));
      const script = path.join(dir, "run-settings.sh");
      await fs.writeFile(script, `#!/usr/bin/env bash\nset -u\n${block}\n`);
      execFileSync("bash", [script], {
        env: {
          ...process.env,
          SETTINGS_SPEC: spec,
          SETTINGS_JSON: settings,
          SETTINGS_MARKER: path.join(dir, ".podway-settings-hash"),
          SETTINGS_OWNER: os.userInfo().username,
        },
      });
      return JSON.parse(await fs.readFile(settings, "utf8"));
    }

    it("creates settings from the preset on a fresh pod", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-set-"));
      try {
        const s = await runSettings(dir, GUARDED);
        expect(s.permissions.ask).toEqual([]);
        expect(s.permissions.deny).toContain("Bash(git push --force*)");
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });

    it("MIGRATES a stale podway default (drops the git-push prompt) and preserves app keys", async () => {
      // The exact pre-2026-08-01 shape, no marker — the case that stranded existing pods.
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-set-"));
      try {
        const stale = {
          defaultMode: "acceptEdits",
          permissions: {
            allow: ["Read(~/**)", "Edit(~/**)", "Bash(*)"],
            deny: ["Bash(git push --force*)"],
            ask: ["Bash(git push*)"],
          },
          skipDangerousModePermissionPrompt: true,
          agentPushNotifEnabled: true,
        };
        const s = await runSettings(dir, GUARDED, stale);
        expect(s.permissions.ask).toEqual([]); // migrated: no more git-push prompt
        expect(s.skipDangerousModePermissionPrompt).toBe(true); // non-managed keys preserved
        expect(s.agentPushNotifEnabled).toBe(true);
        expect(s.permissions.deny).toContain("Bash(git push --force*)"); // force-push still denied
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });

    it("never clobbers a user's own edit to the managed permissions", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-set-"));
      try {
        await runSettings(dir, GUARDED); // podway writes + marker
        // user tightens their own policy
        const settings = path.join(dir, "settings.json");
        const mine = JSON.parse(await fs.readFile(settings, "utf8"));
        mine.permissions.ask = ["Bash(rm *)"];
        await fs.writeFile(settings, JSON.stringify(mine));
        const s = await runSettings(dir, GUARDED); // refresh must back off
        expect(s.permissions.ask).toEqual(["Bash(rm *)"]);
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });

    it("PROPAGATES a new deny to an unedited pod (the security-propagation win)", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-set-"));
      try {
        await runSettings(dir, GUARDED); // baseline + marker
        const tightened = { ...GUARDED, deny: [...GUARDED.deny, "Bash(curl evil*)"] };
        const s = await runSettings(dir, tightened); // preset gained a deny → must propagate
        expect(s.permissions.deny).toContain("Bash(curl evil*)");
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });
  });

  describe("work-rules refresh (env rules → $WORK/CLAUDE.md)", () => {
    async function runWorkRules(dir: string, rules: Record<string, string>, opts: { byo?: boolean } = {}) {
      const src = await fs.readFile(refreshLib, "utf8");
      const after = src.split(">>> podway:work-rules-refresh")[1];
      expect(after, "sentinel-delimited work-rules block must exist in init.sh").toBeTruthy();
      const block = after.slice(after.indexOf("\n") + 1).split("# <<< podway:work-rules-refresh")[0];
      const work = path.join(dir, "work");
      await fs.mkdir(path.join(work, ".claude", "rules"), { recursive: true });
      // reset the rules dir to exactly `rules` (models the freshly-pushed layer)
      for (const f of await fs.readdir(path.join(work, ".claude", "rules"))) {
        await fs.rm(path.join(work, ".claude", "rules", f));
      }
      for (const [name, body] of Object.entries(rules)) {
        await fs.writeFile(path.join(work, ".claude", "rules", name), body);
      }
      const script = path.join(dir, "run-work-rules.sh");
      await fs.writeFile(script, `#!/usr/bin/env bash\nset -u\n${block}\n`);
      execFileSync("bash", [script], {
        env: { ...process.env, WORK: work, GH_REPO: opts.byo ? "user/repo" : "" },
      });
      return fs.readFile(path.join(work, "CLAUDE.md"), "utf8").catch(() => null);
    }

    it("seeds fresh, refreshes on a rule change, never clobbers a user edit, skips BYO", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-workrules-"));
      try {
        // fresh pod → assembled
        const v1 = await runWorkRules(dir, { "a.md": "RULE A v1" });
        expect(v1).toContain("RULE A v1");

        // THE REGRESSION: a rule changes; our file untouched → must refresh
        const v2 = await runWorkRules(dir, { "a.md": "RULE A v2 tightened" });
        expect(v2).toContain("RULE A v2 tightened");
        expect(v2).not.toContain("RULE A v1");

        // user edited CLAUDE.md → theirs wins, forever
        const work = path.join(dir, "work");
        await fs.writeFile(path.join(work, "CLAUDE.md"), "USER'S OWN CLAUDE.MD");
        const v3 = await runWorkRules(dir, { "a.md": "RULE A v3" });
        expect(v3).toBe("USER'S OWN CLAUDE.MD");
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });

    it("never writes into a BYO repo, and never clobbers a pre-marker CLAUDE.md it can't attribute", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-workrules-"));
      try {
        expect(await runWorkRules(dir, { "a.md": "RULE" }, { byo: true })).toBeNull();
        // pre-marker pod: CLAUDE.md exists but no hash marker → ambiguous ownership → hands off
        const dir2 = await fs.mkdtemp(path.join(os.tmpdir(), "podway-workrules-"));
        const work2 = path.join(dir2, "work");
        await fs.mkdir(path.join(work2, ".claude", "rules"), { recursive: true });
        await fs.writeFile(path.join(work2, "CLAUDE.md"), "PRE-EXISTING, PROVENANCE UNKNOWN");
        expect(await runWorkRules(dir2, { "a.md": "RULE" })).toBe("PRE-EXISTING, PROVENANCE UNKNOWN");
        await fs.rm(dir2, { recursive: true, force: true });
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });
  });

  /**
   * The Codex RC daemon (`remote-control start`) needs the STANDALONE build seeded onto
   * the volume; the image stages it and init.sh copies it, repointing the installer's
   * ABSOLUTE `current` symlink to a relative one so it resolves after the move. Runs the
   * real block against temp dirs.
   */
  /**
   * The pod's hostname becomes the label the Codex app shows for it — captured at
   * FIRST remote-control enrollment and then immutable server-side, so it has to be
   * right before the daemon ever starts.
   */
  /**
   * The standalone codex build SELF-UPDATES — it downloads a release onto the
   * volume and repoints `current`. A pod that swaps a component we depend on for
   * pairing is not reproducible, so boot re-pins it.
   */
  describe("codex standalone pin enforcement", () => {
    it("undoes a self-update, is idempotent, and keeps the newer release on disk", async () => {
      const src = await fs.readFile(initSh, "utf8");
      const after = src.split(">>> podway:codex-standalone-pin")[1];
      expect(after, "sentinel-delimited pin block must exist").toBeTruthy();
      const block = after.slice(after.indexOf("\n") + 1).split("<<< podway:codex-standalone-pin")[0];

      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-pin-"));
      try {
        const srcTree = path.join(dir, "src", "standalone");
        const dst = path.join(dir, "dst", "standalone");
        await fs.mkdir(path.join(srcTree, "releases", "0.146.0", "bin"), { recursive: true });
        await fs.mkdir(path.join(dst, "releases", "0.146.0", "bin"), { recursive: true });
        await fs.mkdir(path.join(dst, "releases", "0.147.0", "bin"), { recursive: true });
        // the self-updater leaves an ABSOLUTE symlink at a newer release
        await fs.symlink(path.join(dst, "releases", "0.147.0"), path.join(dst, "current"));

        const script = path.join(dir, "pin.sh");
        await fs.writeFile(script, `#!/usr/bin/env bash\nset -u\n${block}\n`);
        const run = () =>
          execFileSync("bash", [script], {
            env: {
              ...process.env,
              CODEX_SA_SRC: srcTree,
              CODEX_SA_DST: dst,
              CODEX_SA_OWNER: os.userInfo().username,
            },
          }).toString();

        expect(run()).toMatch(/pinning codex standalone/);
        expect(await fs.readlink(path.join(dst, "current"))).toBe("releases/0.146.0");
        expect(run(), "second run must be a no-op").not.toMatch(/pinning/);
        // never delete what the pod downloaded — that is evidence, and disk we
        // did not ask to reclaim
        expect(await fs.readdir(path.join(dst, "releases"))).toContain("0.147.0");
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });
  });

  describe("codex standalone pin: a CUT-SHORT binary is replaced (podway GTM, 2026-10-12)", () => {
    it("replaces a pinned release whose binary differs from the image's, via a temp dir", async () => {
      const src = await fs.readFile(initSh, "utf8");
      const after = src.split(">>> podway:codex-standalone-pin")[1]!;
      const block = after.slice(after.indexOf("\n") + 1).split("<<< podway:codex-standalone-pin")[0];
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-pin-trunc-"));
      try {
        const srcTree = path.join(dir, "src", "standalone");
        const dst = path.join(dir, "dst", "standalone");
        const rel = "0.162.1-x86_64-unknown-linux-musl";
        for (const root of [srcTree, dst]) {
          await fs.mkdir(path.join(root, "releases", rel, "bin"), { recursive: true });
          await fs.symlink("bin/codex", path.join(root, "releases", rel, "codex"));
        }
        await fs.writeFile(path.join(srcTree, "releases", rel, "bin", "codex"), "#!/bin/sh\necho full binary\n", { mode: 0o755 });
        // An interrupted copy: the file exists and is executable, but it is cut short.
        await fs.writeFile(path.join(dst, "releases", rel, "bin", "codex"), "#!/bin/sh\necho fu", { mode: 0o755 });
        await fs.symlink(`releases/${rel}`, path.join(dst, "current"));
        const script = path.join(dir, "pin.sh");
        await fs.writeFile(script, `#!/usr/bin/env bash\nset -u\n${block}\n`);
        execFileSync("bash", [script], {
          env: { ...process.env, CODEX_SA_SRC: srcTree, CODEX_SA_DST: dst, CODEX_SA_OWNER: os.userInfo().username, CODEX_SA_PIN: rel },
        });
        expect(await fs.readFile(path.join(dst, "releases", rel, "bin", "codex"), "utf8")).toContain("full binary");
        // No temp dir is left behind.
        expect((await fs.readdir(path.join(dst, "releases"))).filter((n) => n.startsWith("."))).toEqual([]);
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });
  });

  describe("pb_pid_alive — a pidfile from a previous boot never counts (makore.app prod tunnel)", () => {
    it("live pid + pidfile older than boot → NOT alive; written this boot → alive", async () => {
      const src = await fs.readFile(initSh, "utf8");
      const block = src.split(">>> podway:pid-alive")[1]?.split("<<< podway:pid-alive")[0];
      expect(block, "sentinel-delimited pid-alive block must exist").toBeTruthy();
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-pid-"));
      try {
        const pidfile = path.join(dir, "tunnel.pid");
        await fs.writeFile(pidfile, `${process.pid}\n`); // a LIVE pid, like a reused one after reboot
        const now = Math.floor(Date.now() / 1000);
        const stat = path.join(dir, "stat");
        const check = async (btime: number) => {
          await fs.writeFile(stat, `cpu 1 2 3\nbtime ${btime}\n`);
          const script = `${block.slice(block.indexOf("\n") + 1)}\npb_pid_alive "${pidfile}" && echo ALIVE || echo NOT`;
          return execFileSync("bash", ["-c", script], { env: { ...process.env, PB_PROC_STAT: stat } }).toString().trim();
        };
        await fs.utimes(pidfile, now - 3600, now - 3600); // written an hour ago
        expect(await check(now - 60)).toBe("NOT"); // booted a minute ago → stale pidfile
        expect(await check(now - 7200)).toBe("ALIVE"); // booted two hours ago → this boot's pidfile
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });
  });

  describe("template node_modules — bind only while the app's packages match the template (Keep it, 2026-10-16)", () => {
    it("same deps → bind; changed deps → drifted; lockfile picks the app's own package manager", async () => {
      const src = await fs.readFile(initSh, "utf8");
      const block = src.split(">>> podway:nm-drift")[1]?.split("<<< podway:nm-drift")[0];
      expect(block, "sentinel-delimited nm-drift block must exist").toBeTruthy();
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-nm-"));
      try {
        const tpl = path.join(dir, "tpl.json");
        await fs.writeFile(tpl, JSON.stringify({ name: "t", dependencies: { next: "16.0.0", react: "19.2.3" }, devDependencies: { typescript: "5" } }));
        const run = (cmd: string) =>
          execFileSync("bash", ["-c", `${block.slice(block.indexOf("\n") + 1)}\n${cmd}`]).toString().trim();
        const app = path.join(dir, "app.json");
        // Same deps in another key order + a different name/scripts: still the template → bind.
        await fs.writeFile(app, JSON.stringify({ name: "mine", scripts: { dev: "next dev" }, devDependencies: { typescript: "5" }, dependencies: { react: "19.2.3", next: "16.0.0" } }));
        expect(run(`pb_nm_drifted "${app}" "${tpl}" && echo DRIFT || echo SAME`)).toBe("SAME");
        // An added package → drifted.
        await fs.writeFile(app, JSON.stringify({ dependencies: { next: "16.0.0", react: "19.2.3", expo: "~57" }, devDependencies: { typescript: "5" } }));
        expect(run(`pb_nm_drifted "${app}" "${tpl}" && echo DRIFT || echo SAME`)).toBe("DRIFT");
        // No package.json yet (first boot, before the source copy) → not drifted → bind.
        expect(run(`pb_nm_drifted "${path.join(dir, "missing.json")}" "${tpl}" && echo DRIFT || echo SAME`)).toBe("SAME");
        // The app's own package manager, by lockfile.
        expect(run(`pb_pkg_install_cmd "${dir}"`)).toBe("pnpm install");
        await fs.writeFile(path.join(dir, "package-lock.json"), "{}");
        expect(run(`pb_pkg_install_cmd "${dir}"`)).toBe("npm install");
        await fs.writeFile(path.join(dir, "pnpm-lock.yaml"), "");
        expect(run(`pb_pkg_install_cmd "${dir}"`)).toBe("pnpm install");
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });

    it("a cloned repo's packages are installed before the first dev-server start (BYO, 2026-10-17)", async () => {
      // Policy check (order inside the background setup subshell): the install must come before
      // start_dev_server, with the repo's own package manager. No runtime seam for the clone path.
      const src = await fs.readFile(initSh, "utf8");
      const setup = src.slice(src.indexOf('echo "podway: setup starting'));
      const install = setup.indexOf('install_cmd=$(pb_pkg_install_cmd "$WORK")');
      expect(install).toBeGreaterThan(0);
      expect(install).toBeLessThan(setup.indexOf("    start_dev_server\n"));
    });

    it("the drifted branch skips the bind-mount, and the image build gives the templates to dev", async () => {
      const src = await fs.readFile(initSh, "utf8");
      const branch = src.split('pb_nm_drifted "$WORK/package.json"')[1]?.split("elif ")[0] ?? "";
      expect(branch).toContain("node_modules stays on the volume");
      expect(branch).not.toContain("mount --bind");
      const prov = await fs.readFile(path.resolve(podBase, "../../../scripts/incus/provision-pod-base.sh"), "utf8");
      expect(prov).toMatch(/tar --no-same-owner[^\n]*\n(#[^\n]*\n)*chown -R 1000:1000 \/opt\/env-templates/);
    });
  });

  it("a second init run never starts a second setup beside a running one (male-zebra-5d96, 2026-12-01)", async () => {
    const src = await fs.readFile(initSh, "utf8");
    const fn = src.match(/^pb_setup_lock\(\) \{.*\}$/m)?.[0];
    expect(fn, "pb_setup_lock must exist in init.sh").toBeTruthy();
    // The setup subshell takes the lock before anything else, and lets go before the long-lived dev server.
    const setup = src.slice(src.indexOf("  (\n    set +e\n"));
    expect(setup.indexOf("if ! pb_setup_lock; then")).toBeGreaterThan(0);
    expect(setup.indexOf("if ! pb_setup_lock; then")).toBeLessThan(setup.indexOf('echo "podway: setup starting'));
    expect(setup.indexOf("exec 9>&-")).toBeLessThan(setup.indexOf("    start_dev_server\n"));
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "setup-lock-"));
    try {
      const env = { ...process.env, PB_SETUP_LOCK: path.join(dir, "lock") };
      const tryLock = () => execFileSync("bash", ["-c", `${fn}\npb_setup_lock && echo GOT || echo BUSY`], { env, encoding: "utf8" }).trim();
      const { spawn } = await import("node:child_process");
      const holder = spawn("bash", ["-c", `${fn}\npb_setup_lock && echo held && sleep 3`], { env });
      await new Promise((r) => holder.stdout.once("data", r));
      expect(tryLock()).toBe("BUSY");
      holder.kill();
      await new Promise((r) => holder.once("exit", r));
      expect(tryLock()).toBe("GOT");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("setup moves into its own scope so a pod-agent restart cannot kill it (compact-swift-6dca, 2026-12-13)", async () => {
    const src = await fs.readFile(initSh, "utf8");
    const fn = src.match(/^pb_own_scope\(\) \{[\s\S]*?^\}$/m)?.[0];
    expect(fn, "pb_own_scope must exist in init.sh").toBeTruthy();
    // Called right after the lock, before any setup work.
    const setup = src.slice(src.indexOf("  (\n    set +e\n"));
    const call = setup.indexOf('pb_own_scope "$BASHPID"');
    expect(call).toBeGreaterThan(setup.indexOf("if ! pb_setup_lock; then"));
    expect(call).toBeLessThan(setup.indexOf('echo "podway: setup starting'));
    // Runtime: a stub busctl records the transient-scope request. (Real proof — a unit stop leaves the
    // scoped subshell alive, the unscoped one dies — was run with systemd-run on the Phoenix host.)
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "own-scope-"));
    try {
      await fs.writeFile(path.join(dir, "busctl"), `#!/bin/sh\necho "$@" > ${dir}/args\n`, { mode: 0o755 });
      execFileSync("bash", ["-c", `${fn}\npb_own_scope 4242`], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
      const args = await fs.readFile(path.join(dir, "args"), "utf8");
      expect(args).toContain("StartTransientUnit");
      expect(args).toMatch(/podway-setup-4242\.scope fail 1 PIDs au 1 4242 0/);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("one OOM kill does not stop the whole pod-agent unit (OOMPolicy=continue)", async () => {
    // Policy check: the unit is a heredoc in the image script, nothing to invoke here. Runtime proof
    // was on a test pod: a memory hog in the agent cgroup restarted the unit and killed a sleeper
    // without this line; with it, NRestarts stayed and the sleeper lived (2026-10-28).
    const prov = await fs.readFile(path.resolve(podBase, "../../../scripts/incus/provision-pod-base.sh"), "utf8");
    const unit = prov.split("cat > /etc/systemd/system/podway-agent.service <<'UNIT'")[1]?.split("\nUNIT")[0] ?? "";
    expect(unit).toMatch(/^OOMPolicy=continue$/m);
  });

  describe("reboot: the dev server waits for app secrets (Digital_Assistent, 2026-11-01)", () => {
    async function waitFn(): Promise<string> {
      const src = await fs.readFile(initSh, "utf8");
      const m = src.match(/^pb_wait_secrets\(\) \{[\s\S]*?^\}$/m);
      expect(m, "pb_wait_secrets must exist in init.sh").toBeTruthy();
      return m![0];
    }
    function run(fn: string, dir: string, extra = ""): { out: string; ms: number } {
      const t = Date.now();
      const out = execFileSync("bash", ["-c", `${fn}\n${extra}\nPB_SECRETS_KEYS=${dir}/keys PB_SECRETS_ENV=${dir}/env PB_SECRETS_WAIT=5 pb_wait_secrets`]).toString();
      return { out, ms: Date.now() - t };
    }

    it("waits until secrets.env arrives when secrets are expected", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pbw-"));
      await fs.writeFile(path.join(dir, "keys"), "GOOGLE_CLIENT_ID\n");
      const r = run(await waitFn(), dir, `( sleep 1; echo GOOGLE_CLIENT_ID=x > ${dir}/env ) &`);
      expect(r.ms).toBeGreaterThanOrEqual(900);
      expect(r.ms).toBeLessThan(4500);
      expect(r.out).toMatch(/waited \d+s for app secrets/);
    });

    it("does not wait when no secrets are expected", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pbw-"));
      const r = run(await waitFn(), dir);
      expect(r.ms).toBeLessThan(900);
      expect(r.out).toBe("");
    });

    it("the reboot launch runs the wait, then the dev server and startup commands, in the background", async () => {
      const src = await fs.readFile(initSh, "utf8");
      expect(src).toContain('if [ -f "$SETUP_MARKER" ]; then ( pb_wait_secrets; start_dev_server; run_startup_commands ) & fi');
    });
  });

  describe("guest hostname from the pod name", () => {
    async function sanitize(name: string): Promise<string> {
      const src = await fs.readFile(initSh, "utf8");
      const after = src.split(">>> podway:pod-hostname")[1];
      expect(after, "sentinel-delimited pod-hostname block must exist").toBeTruthy();
      const block = after.slice(after.indexOf("\n") + 1).split("<<< podway:pod-hostname")[0];
      // run the block's sanitiser only (skip the `hostname` call, which needs root)
      const line = block.split("\n").find((l) => l.startsWith("POD_HOSTNAME="));
      expect(line, "sanitiser line must exist").toBeTruthy();
      const out = execFileSync("bash", ["-c", `POD_NAME_RAW=${JSON.stringify(name)}; ${line}; printf '%s' "$POD_HOSTNAME"`]);
      return out.toString();
    }

    it("makes an RFC-1123 hostname out of a human pod name", async () => {
      expect(await sanitize("byo test")).toBe("byo-test");
      expect(await sanitize("My First Pod!")).toBe("my-first-pod");
      expect(await sanitize("UPPER_Case--Name")).toBe("upper-case-name");
    });

    it("yields nothing for a nameless pod, so the slug is left alone", async () => {
      expect(await sanitize("")).toBe("");
      expect(await sanitize("   ")).toBe("");
      expect(await sanitize("!!!")).toBe("");
    });

    it("caps the length (hostnames are bounded)", async () => {
      expect((await sanitize("x".repeat(200))).length).toBe(63);
    });
  });

  describe("codex standalone build seeding", () => {
    async function runSeed(dir: string, agent: string) {
      const src = await fs.readFile(initSh, "utf8");
      const after = src.split(">>> podway:codex-standalone-seed")[1];
      expect(after, "sentinel-delimited codex-standalone-seed block must exist").toBeTruthy();
      const block = after.slice(after.indexOf("\n") + 1).split("<<< podway:codex-standalone-seed")[0];
      // stage a fake standalone tree with an ABSOLUTE `current` symlink (as the installer makes)
      const srcTree = path.join(dir, "src", "standalone");
      const rel = "0.145.0-x86_64-unknown-linux-musl";
      await fs.mkdir(path.join(srcTree, "releases", rel, "bin"), { recursive: true });
      await fs.writeFile(path.join(srcTree, "releases", rel, "bin", "codex"), "#!/bin/sh\n");
      await fs.chmod(path.join(srcTree, "releases", rel, "bin", "codex"), 0o755);
      await fs.symlink(path.join(srcTree, "releases", rel), path.join(srcTree, "current")); // absolute
      await fs.symlink("bin/codex", path.join(srcTree, "releases", rel, "codex")); // current/codex -> bin/codex
      const dst = path.join(dir, "dst", "standalone");
      const script = path.join(dir, "run-block.sh");
      await fs.writeFile(script, `#!/usr/bin/env bash\nset -u\n${block}\n`);
      execFileSync("bash", [script], {
        env: {
          ...process.env,
          CODEX_SA_AGENT: agent,
          CODEX_SA_SRC: srcTree,
          CODEX_SA_DST: dst,
          CODEX_SA_OWNER: os.userInfo().username,
        },
      });
      return dst;
    }
    const exists = (p: string) => fs.access(p).then(() => true).catch(() => false);

    it("copies the standalone tree and makes `current` resolve after the move (codex)", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-sa-"));
      try {
        const dst = await runSeed(dir, "codex");
        // current/codex resolves (via current -> releases/<ver>, then -> bin/codex)
        expect(await exists(path.join(dst, "current", "codex"))).toBe(true);
        const cur = await fs.readlink(path.join(dst, "current"));
        expect(cur.startsWith("/"), "current must be RELATIVE so it survives the move").toBe(false);
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });

    it("REPAIRS a damaged release already on the volume (GTM, 2026-09-25) — no nested copy", async () => {
      // GTM: releases/<ver>/bin/ was gone and codex-package.json empty, so current/codex dangled and
      // Codex remote control refused ("image too old") even after an Update. The seed saw the broken
      // link but `cp -a SRC DST` onto an EXISTING dir copied INTO it (DST/standalone), and the pin
      // only checked that the release DIRECTORY existed — so nothing ever repaired it.
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-sa-"));
      try {
        const rel = "0.145.0-x86_64-unknown-linux-musl";
        const dst = path.join(dir, "dst", "standalone");
        await fs.mkdir(path.join(dst, "releases", rel, "codex-resources"), { recursive: true });
        await fs.writeFile(path.join(dst, "releases", rel, "codex-package.json"), "");
        await fs.symlink("bin/codex", path.join(dst, "releases", rel, "codex")); // dangling: no bin/
        await fs.symlink(`releases/${rel}`, path.join(dst, "current"));
        await runSeed(dir, "codex");
        await fs.access(path.join(dst, "current", "codex"), fsConstants.X_OK); // throws if still broken
        expect(await exists(path.join(dst, "standalone")), "no nested DST/standalone copy").toBe(false);
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });

    it("does nothing for a non-codex pod", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-sa-"));
      try {
        const dst = await runSeed(dir, "claude-code");
        expect(await exists(dst)).toBe(false);
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });
  });

  /**
   * A Codex pod gets none of its env's skills unless they're copied into ~/.codex/skills
   * (Codex never reads the Claude layer). Verified on codex-cli 0.145.0 that a dropped-in
   * skill dir is auto-discovered and Claude's frontmatter is tolerated, so translation is a
   * plain per-dir copy — this runs the real block against temp dirs.
   */
  describe("codex skills translation", () => {
    async function runTranslate(dir: string, agent: string) {
      const src = await fs.readFile(refreshLib, "utf8");
      const after = src.split(">>> podway:codex-skills-translate")[1];
      expect(after, "sentinel-delimited codex-skills-translate block must exist").toBeTruthy();
      const block = after.slice(after.indexOf("\n") + 1).split("<<< podway:codex-skills-translate")[0];
      const script = path.join(dir, "run-block.sh");
      await fs.writeFile(script, `#!/usr/bin/env bash\nset -u\n${block}\n`);
      execFileSync("bash", [script], {
        env: {
          ...process.env,
          CODEX_SKILLS_AGENT: agent,
          CODEX_SKILLS_SRC: path.join(dir, "src"),
          CODEX_SKILLS_DEST: path.join(dir, "dest"),
          CODEX_SKILLS_OWNER: os.userInfo().username, // no dev:dev in the sandbox
        },
      });
    }
    const exists = (p: string) =>
      fs.access(p).then(() => true).catch(() => false);

    async function seedSrc(dir: string) {
      // one env skill (with a support file) + codex's reserved built-in
      await fs.mkdir(path.join(dir, "src", "ship-feature", "references"), { recursive: true });
      await fs.writeFile(path.join(dir, "src", "ship-feature", "SKILL.md"), "---\nname: ship-feature\n---\n");
      await fs.writeFile(path.join(dir, "src", "ship-feature", "references", "guide.md"), "notes");
      await fs.mkdir(path.join(dir, "src", ".system", "skill-creator"), { recursive: true });
      await fs.writeFile(path.join(dir, "src", ".system", "skill-creator", "SKILL.md"), "builtin");
    }

    it("runs on EVERY boot, not only inside the first-boot seed", async () => {
      // Seed-only meant a codex added at RUNTIME never got the env's skills, and a reboot
      // did not heal it (the seed marker already existed). The translation must therefore be
      // invoked from a call site OUTSIDE the `already seeded` guard — same property AGENTS.md
      // assembly already has.
      const src = await fs.readFile(initSh, "utf8");
      expect(src).toMatch(/^translate_codex_skills\(\)\s*\{/m); // defined as a function
      const seedGuard = src.indexOf('if [ -f "$MARKER" ]; then');
      const callSites = [...src.matchAll(/^\s*translate_codex_skills\s*$/gm)].map((m) => m.index ?? 0);
      expect(callSites.length).toBeGreaterThanOrEqual(2); // seed + every-boot
      expect(callSites.some((i) => i > seedGuard)).toBe(true);
      // The every-boot call must not itself be nested in the seed's run-once branch.
      const lastCall = callSites[callSites.length - 1]!;
      expect(src.slice(lastCall - 400, lastCall)).not.toContain("already seeded");
    });

    it("copies env skills (with support files) into ~/.codex/skills for a codex pod", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-cxsk-"));
      try {
        await seedSrc(dir);
        await runTranslate(dir, "codex");
        expect(await exists(path.join(dir, "dest", "ship-feature", "SKILL.md"))).toBe(true);
        expect(await exists(path.join(dir, "dest", "ship-feature", "references", "guide.md"))).toBe(true);
        // codex's reserved .system built-ins are never shadowed
        expect(await exists(path.join(dir, "dest", ".system"))).toBe(false);
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });

    it("does nothing for a non-codex (claude) pod", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-cxsk-"));
      try {
        await seedSrc(dir);
        await runTranslate(dir, "claude-code");
        expect(await exists(path.join(dir, "dest"))).toBe(false);
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });
  });

  it("CLI prints the preview URL and env from a pod-spec, hardcoding nothing", async () => {
    const spec = path.join(os.tmpdir(), `podway-spec-${Date.now()}.json`);
    await fs.writeFile(
      spec,
      JSON.stringify({
        slug: "brave-otter-4f2a",
        previewUrl: "https://brave-otter-4f2a.podway.site",
        envName: "nextjs-starter",
        agents: { claude: {} },
        network: { policy: "full" },
      }),
    );
    try {
      const run = (args: string[]) =>
        execFileSync("bash", [cli, ...args], { env: { ...process.env, PODWAY_SPEC: spec } })
          .toString();
      const info = run(["info"]);
      expect(info).toContain("brave-otter-4f2a");
      expect(info).toContain("nextjs-starter");
      expect(info).toContain("https://brave-otter-4f2a.podway.site");
      // Literacy: info must surface the relay egress + the wider CLI, so an agent that
      // reaches here (the rules point it at `podway info`) learns the tools exist.
      expect(info).toContain("relay:");
      expect(info).toContain("PODWAY_RELAY_PROXY");
      expect(info).toMatch(/tools:.*podway msg/);
      // The built-in Postgres (init.sh starts it every boot) must be discoverable, or an
      // agent installs a second one.
      expect(info).toMatch(/db:\s+postgres on localhost:5432.*~\/\.pgdata.*'app'.*DATABASE_URL/);
      expect(run(["preview"]).trim()).toBe("https://brave-otter-4f2a.podway.site");
    } finally {
      await fs.rm(spec, { force: true });
    }
  });
});

/**
 * Runtime-literacy content guard: the always-loaded rules must name the capabilities an
 * agent is otherwise liable to reinvent (runtime-literacy-v0 spec). The specific trigger
 * — an agent restoring tailscale for egress while the podway relay ran — is why the relay
 * MUST be named in the always-in-context layer, not just an on-demand skill.
 */
describe("runtime-rules.md names the podway capability surface", () => {
  const rules = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "pod-base", "runtime-rules.md"),
    "utf8",
  );
  it("names the relay as the sanctioned egress and warns off tailscale/VPN", () => {
    expect(rules).toContain("PODWAY_RELAY_PROXY");
    expect(rules).toContain("podway relay status");
    expect(rules).toMatch(/tailscale/i);
    expect(rules).toMatch(/not evasion|opposite of/i); // the reconciliation with the no-evasion rule
  });
  it("names inter-pod messaging, fetch, and the secrets command", () => {
    expect(rules).toContain("podway msg");
    expect(rules).toContain("podway fetch get");
    expect(rules).toContain("podway secrets");
  });
  // Moving a project in: an agent asked for 20 env vars key-by-key (one chat message each) when the
  // owner could have pasted their whole .env once. The rule must name the batch ask + the per-host export.
  it("moving a project in: find every env name, ONE message, one paste, host config translated", () => {
    expect(rules).toContain("Moving an existing project in? Ask for ALL its settings at once");
    expect(rules).toContain("ONE message, no per-key requests");
    // ogo.co.il dev (2026-10-29) used `dev stop` (a pause) to serve its own production build on :3000.
    expect(rules).toContain("Serving a production build instead of the dev server");
    expect(rules).toContain("`podway dev disable` — lasting, survives reboots");
    // A pod agent told its owner custom domains might not exist (2026-10-28) — they do, in the cockpit.
    expect(rules).toContain("The owner's own domain");
    expect(rules).toContain("`/domain`");
    expect(rules).toContain("?tab=secrets");
    expect(rules).toContain("vercel env pull .env.production --environment=production");
    expect(rules).toContain("netlify env:list --plain");
    expect(rules).toContain("heroku config --shell");
    expect(rules).toMatch(/Railway.*Raw Editor/);
    expect(rules).toMatch(/Fly.*can't be read back/);
    expect(rules).toMatch(/never key-by-key/i);
    expect(rules).toContain("NEXTAUTH_URL");
    expect(rules).toMatch(/vercel\.json.*crons.*podway schedule/);
    expect(rules).toMatch(/Procfile.*podway startup/);
  });
});

/**
 * A codex SECONDARY agent must be configured too.
 *
 * Three init.sh blocks answer "which agent is this pod's codex?" and they had
 * drifted: the standalone RC binary used ANY declared agent, while the skills copy
 * and the AGENTS.md assembly used agents[0]. So every `agents: [claude-code, codex]`
 * pod — byo-project and nextjs-starter, i.e. everything we ship with two agents —
 * ran codex with no skills and none of the podway runtime rules, including
 * confirm-before-outbound. These pin the DEFAULT derivation from the spec, with no
 * explicit override, because the override is what the old tests supplied and the
 * default is what was wrong.
 */
describe("codex config reaches a codex SECONDARY agent", () => {
  async function block(marker: string): Promise<string> {
    // codex-skills-translate + codex-agents-rules now live in refresh-common.sh (shared with
    // podway-refresh); init.sh sources + calls them.
    const src = await fs.readFile(refreshLib, "utf8");
    const after = src.split(`>>> podway:${marker}`)[1];
    expect(after, `sentinel block ${marker} must exist`).toBeTruthy();
    return after!.slice(after!.indexOf("\n") + 1).split(`<<< podway:${marker}`)[0]!;
  }
  async function spec(dir: string, agents: string[]): Promise<string> {
    const p = path.join(dir, "pod-spec.json");
    await fs.writeFile(p, JSON.stringify({ agents }));
    return p;
  }

  async function runSkills(dir: string, agents: string[]): Promise<boolean> {
    await fs.mkdir(path.join(dir, "src", "demo"), { recursive: true });
    await fs.writeFile(path.join(dir, "src", "demo", "SKILL.md"), "x");
    execFileSync("bash", ["-c", await block("codex-skills-translate")], {
      env: {
        ...process.env,
        PODWAY_SPEC: await spec(dir, agents),
        CODEX_SKILLS_SRC: path.join(dir, "src"),
        CODEX_SKILLS_DEST: path.join(dir, "dest"),
        CODEX_SKILLS_OWNER: os.userInfo().username,
      },
    });
    return fs
      .stat(path.join(dir, "dest", "demo", "SKILL.md"))
      .then(() => true)
      .catch(() => false);
  }

  it("copies skills when codex is declared but NOT primary", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "codex-sec-"));
    expect(await runSkills(dir, ["claude-code", "codex"])).toBe(true);
  });

  it("still copies nothing for a claude-only pod", async () => {
    // The fix must not turn every pod into a codex pod — that would ship codex
    // config to pods that cannot run it.
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "codex-sec-"));
    expect(await runSkills(dir, ["claude-code"])).toBe(false);
  });

  it("writes the AGENTS.md rules block when codex is declared but NOT primary", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "codex-sec-"));
    const raw = await block("codex-agents-rules");
    const heredoc = raw.split("<<'PY'")[1]!;
    const py = heredoc.slice(heredoc.indexOf("\n") + 1).split("\nPY")[0]!;
    const script = path.join(dir, "agents.py");
    await fs.writeFile(script, py);
    const runtime = path.join(dir, "runtime-rules.md");
    await fs.writeFile(runtime, "UNIVERSAL: confirm before outbound.");
    const rulesDir = path.join(dir, "rules");
    await fs.mkdir(rulesDir, { recursive: true });
    const dst = path.join(dir, "AGENTS.md");
    // PODWAY_AGENT deliberately NOT set — the spec is the only signal, which is
    // exactly the path that was broken.
    execFileSync("python3", [script], {
      env: {
        ...process.env,
        PODWAY_SPEC: await spec(dir, ["claude-code", "codex"]),
        PODWAY_CODEX_AGENTS: dst,
        PODWAY_RUNTIME_RULES: runtime,
        PODWAY_ENV_RULES_DIR: rulesDir,
      },
    });
    const out = await fs.readFile(dst, "utf8").catch(() => null);
    expect(out, "codex secondary must still get the podway rules block").toBeTruthy();
    expect(out).toContain("confirm before outbound");
  });
});

// Regression guard (2026-08-18): init.sh sources refresh-common.sh under `set -e`, so the Incus
// payload MUST ship every file podway-init needs, or every pod fails to boot. A boot-breaking image
// shipped once because make-payload.sh's copy list didn't include refresh-common.sh / podway-refresh
// (they were only in the Dockerfile). This asserts the packaging list covers what init.sh sources.
describe("pod-base packaging ships what init.sh needs", () => {
  it("make-payload.sh copies every file podway-init sources at boot", async () => {
    const init = await fs.readFile(initSh, "utf8");
    const payload = await fs.readFile(path.join(podBase, "../../../scripts/incus/make-payload.sh"), "utf8");
    // Files init.sh `. `-sources from /usr/local/bin (the ones a missing copy would brick boot on).
    const sourced = [...init.matchAll(/^\s*\.\s+\/usr\/local\/bin\/([\w.-]+)/gm)].map((m) => m[1]);
    expect(sourced, "init.sh should source at least refresh-common.sh").toContain("refresh-common.sh");
    for (const f of sourced) {
      expect(
        payload.includes(`/usr/local/bin/${f}`),
        `make-payload.sh must stage /usr/local/bin/${f} (init.sh sources it under set -e)`,
      ).toBe(true);
    }
    // podway-refresh is the on-demand entry the control plane execs — ship it too.
    expect(payload).toContain("podway-refresh");
  });
});

/** codex-first-class 1.2/1.3: the hold switch decides whether ANY agent keeps the relentless mechanism. */
describe("relentless gate follows the hold switch", () => {
  async function gate(hold: boolean | null, githubRepo?: string) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "relgate-"));
    const home = path.join(dir, "home"), etc = path.join(dir, "etc");
    const planted = [
      path.join(etc, "rules", "relentless.md"), path.join(etc, "skills", "relentless", "SKILL.md"),
      path.join(home, ".claude", "skills", "relentless", "SKILL.md"), path.join(home, ".codex", "skills", "relentless", "SKILL.md"),
      path.join(home, "work", ".claude", "rules", "relentless.md"),
    ];
    const kept = path.join(home, ".codex", "skills", "handoff", "SKILL.md");
    for (const f of [...planted, kept]) { await fs.mkdir(path.dirname(f), { recursive: true }); await fs.writeFile(f, "x"); }
    const spec = path.join(dir, "spec.json");
    await fs.writeFile(spec, JSON.stringify({ ...(hold === null ? {} : { relentless: { hold, wake: false } }), ...(githubRepo ? { githubRepo } : {}) }));
    const src = await fs.readFile(refreshLib, "utf8");
    const block = src.split(">>> podway:relentless-gate")[1].split("\n").slice(1).join("\n").split("# <<< podway:relentless-gate")[0];
    const out = execFileSync("bash", ["-c", `f(){\n${block}\n}; f; echo "$PODWAY_RELENTLESS"`], {
      encoding: "utf8", env: { ...process.env, PODWAY_SPEC: spec, PB_HOME: home, PB_ETC_CLAUDE: etc },
    }).trim();
    const exists = async (f: string) => fs.access(f).then(() => true, () => false);
    return { mode: out, left: await Promise.all(planted.map(exists)), keptOther: await exists(kept) };
  }

  it("OFF (and absent) removes every relentless copy, and only those", async () => {
    for (const hold of [false, null]) {
      const r = await gate(hold);
      expect(r.mode).toBe("off");
      expect(r.left).toEqual([false, false, false, false, false]);
      expect(r.keptOther).toBe(true);
    }
  });
  it("OFF on a BYO pod (own GitHub repo) NEVER touches ~/work — those are the user's tracked files", async () => {
    // The podway repo itself tracks .claude/skills/relentless; the gate deleted it on podway dev (2026-10-05).
    const r = await gate(false, "velsa/podway");
    expect(r.mode).toBe("off");
    expect(r.left).toEqual([false, false, false, false, true]); // ~/work/.claude/rules/relentless.md kept
  });
  it("ON keeps them", async () => {
    const r = await gate(true);
    expect(r.mode).toBe("on");
    expect(r.left).toEqual([true, true, true, true, true]);
  });
  it("OFF strips the marked section from the runtime rules (CLAUDE.md)", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "relrules-"));
    const src = await fs.readFile(refreshLib, "utf8");
    const after = src.split(">>> podway:runtime-rules-refresh")[1];
    const block = after.slice(after.indexOf("\n") + 1).split("<<< podway:runtime-rules-refresh")[0];
    const rules = path.join(dir, "rules.md");
    await fs.writeFile(rules, "# Rules\nkeep me\n<!-- podway:relentless -->\n## Always go\nbe relentless\n<!-- /podway:relentless -->\n");
    const script = path.join(dir, "run.sh");
    await fs.writeFile(script, `#!/usr/bin/env bash\nset -u\n${block}\n`);
    const run = (mode: string) => {
      execFileSync("bash", [script], { env: { ...process.env, PODWAY_RELENTLESS: mode, RULES_SRC: rules,
        CLAUDE_MD: path.join(dir, mode, "CLAUDE.md"), RULES_MARKER: path.join(dir, mode, ".h"), RULES_OWNER: os.userInfo().username } });
      return readFileSync(path.join(dir, mode, "CLAUDE.md"), "utf8");
    };
    expect(run("off")).not.toContain("be relentless");
    expect(run("off")).toContain("keep me");
    expect(run("on")).toContain("be relentless");
  });
});

// "Sign in through your pod" (agent-credentials: remote sign-in, 2026-11-01). Policy check: the
// package list is install-script text with nothing to invoke here — the runtime proof is the image
// build's own `google-chrome --version && command -v Xvfb && command -v x11vnc` line.
describe("remote sign-in browser packages", () => {
  const prov = () => fs.readFile(path.resolve(podBase, "../../../scripts/incus/provision-pod-base.sh"), "utf8");
  const df = () => fs.readFile(path.join(podBase, "Dockerfile"), "utf8");
  it("bakes real Google Chrome stable, Xvfb and x11vnc in BOTH the Incus image and the Dockerfile", async () => {
    for (const src of [await prov(), await df()]) {
      expect(src).toContain("https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb");
      expect(src).toMatch(/apt-get install -y[^\n]*--no-install-recommends xvfb x11vnc/);
    }
    expect(await prov()).toContain("google-chrome --version && command -v Xvfb && command -v x11vnc");
  });
  it("bakes a normal desktop font set (Latin/Greek/Cyrillic + other scripts, metric-compatible Arial/Times, colour emoji) in BOTH", async () => {
    for (const src of [await prov(), await df()])
      expect(src).toMatch(/apt-get install -y[^\n]*--no-install-recommends xvfb x11vnc fonts-liberation fonts-noto-core fonts-noto-color-emoji/);
  });
  it("does NOT pull Debian's novnc/websockify (~600 MB of Python)", async () => {
    for (const src of [await prov(), await df()]) expect(src).not.toMatch(/apt-get install[^\n]*\b(novnc|websockify)\b/);
  });
});
