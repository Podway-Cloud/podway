import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync, chmodSync, copyFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * OpenClaw ships with the owner-approved SAFE DEFAULTS (2026-11-16): owner-only Telegram, every tool in a
 * no-network Docker sandbox, elevated tools off, exec denied, skill/plugin installs blocked, gateway token
 * auth, API-key models only. bin/configure.sh writes them through the OpenClaw CLI; this runs the REAL
 * script against a fake `docker` that records every CLI call, then checks the config it would write.
 */
const ENV = path.resolve(__dirname, "../../../environments/openclaw");

const FAKE_DOCKER = `#!/usr/bin/env bash
if [ "$1" = image ]; then exit 0; fi
if [ "$1" = build ]; then echo build >> "$FAKE_LOG.build"; exit 0; fi
if [ "$1" = compose ] && [ "$2" = ps ]; then exit 0; fi
if [ "$1" = compose ] && [ "$2" = run ]; then
  while [ "$1" != dist/index.js ]; do shift; done; shift
  if [ "$1" = config ] && [ "$2" = get ]; then exit 1; fi
  node -e 'console.log(JSON.stringify(process.argv.slice(1)))' -- "$@" >> "$FAKE_LOG"; exit 0
fi
exit 0
`;

type Op = { path: string; value: unknown };

function configure(env: Record<string, string>, opts: { reuse?: string; keep?: boolean } = {}) {
  const dir = opts.reuse ?? mkdtempSync(path.join(os.tmpdir(), "openclaw-cfg-"));
  try {
    mkdirSync(path.join(dir, "bin"), { recursive: true });
    copyFileSync(path.join(ENV, "bin/configure.sh"), path.join(dir, "bin/configure.sh"));
    copyFileSync(path.join(ENV, "sandbox.Dockerfile"), path.join(dir, "sandbox.Dockerfile"));
    writeFileSync(path.join(dir, ".env"), "OPENCLAW_IMAGE=ghcr.io/openclaw/openclaw:2026.11.3\n");
    const fake = path.join(dir, "fakebin");
    mkdirSync(fake, { recursive: true });
    writeFileSync(path.join(fake, "docker"), FAKE_DOCKER);
    writeFileSync(path.join(fake, "podway"), '#!/bin/sh\n[ "$1" = preview ] && echo https://brave-owl-1a2b.podway.site\n');
    chmodSync(path.join(fake, "docker"), 0o755);
    chmodSync(path.join(fake, "podway"), 0o755);
    const log = path.join(dir, "calls.log");
    const base = { ...process.env } as Record<string, string>;
    for (const k of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_OWNER_ID", "OPENROUTER_API_KEY", "OPENAI_API_KEY", "OPENCLAW_ANTHROPIC_API_KEY", "GEMINI_API_KEY"]) delete base[k];
    const out = execFileSync("bash", [path.join(dir, "bin/configure.sh")], {
      env: { ...base, PATH: `${fake}:${process.env.PATH}`, APP_ADMIN_DIR: dir, FAKE_LOG: log, HOME: dir, ...env },
      encoding: "utf8",
    });
    const calls = (existsSync(log) ? readFileSync(log, "utf8") : "").split("\n").filter(Boolean).map((l) => JSON.parse(l) as string[]);
    const ops: Op[] = calls.filter((c) => c[0] === "config" && c[1] === "set").flatMap((c) => JSON.parse(c[3]) as Op[]);
    const cfg = Object.fromEntries(ops.map((o) => [o.path, o.value]));
    const agentsMd = path.join(dir, "data/state/workspace/AGENTS.md");
    const note = existsSync(agentsMd) ? readFileSync(agentsMd, "utf8") : "";
    return { out, calls, cfg, note, dir };
  } finally {
    if (!opts.keep) rmSync(dir, { recursive: true, force: true });
  }
}

const OWNER = { TELEGRAM_BOT_TOKEN: "123456:fake-token-for-test", TELEGRAM_OWNER_ID: "987654321", OPENROUTER_API_KEY: "sk-or-fake" };

describe("openclaw safe defaults (bin/configure.sh)", () => {
  it("writes every owner-approved safe default", () => {
    const { cfg } = configure(OWNER);
    expect(cfg["gateway.auth.mode"]).toBe("token");
    expect(cfg["gateway.bind"]).toBe("lan");
    expect(cfg["gateway.controlUi.allowedOrigins"]).toEqual(["https://brave-owl-1a2b.podway.site"]);
    expect(cfg["gateway.auth.rateLimit"]).toMatchObject({ maxAttempts: 10 });
    expect(cfg["gateway.nodes.pairing.sshVerify"]).toBe(false);
    expect(cfg["agents.defaults.sandbox.mode"]).toBe("all");
    expect(cfg["agents.defaults.sandbox.scope"]).toBe("session");
    expect(cfg["agents.defaults.sandbox.workspaceAccess"]).toBe("none");
    expect(cfg["agents.defaults.sandbox.docker.network"]).toBe("none");
    expect(cfg["agents.defaults.sandbox.docker.readOnlyRoot"]).toBe(true);
    expect(cfg["agents.defaults.sandbox.docker.capDrop"]).toEqual(["ALL"]);
    expect(cfg["tools.elevated.enabled"]).toBe(false);
    expect(cfg["tools.exec.security"]).toBe("deny");
    // Enabled with NO exec command = every skill/plugin install is blocked (upstream: fails closed).
    expect(cfg["security.installPolicy.enabled"]).toBe(true);
    expect(Object.keys(cfg).some((k) => k.startsWith("security.installPolicy.exec"))).toBe(false);
  });

  it("makes Telegram owner-only: allowlist of the owner's numeric ID, groups blocked, owner commands", () => {
    const { cfg, calls } = configure(OWNER);
    expect(cfg["channels.telegram.dmPolicy"]).toBe("allowlist");
    expect(cfg["channels.telegram.allowFrom"]).toEqual(["987654321"]);
    expect(cfg["channels.telegram.groupPolicy"]).toBe("allowlist");
    expect(cfg["commands.ownerAllowFrom"]).toEqual(["telegram:987654321"]);
    expect(Object.keys(cfg).some((k) => k.startsWith("channels.telegram.groups"))).toBe(false);
    // The bot token stays in the environment (--use-env), never on the command line / in the config.
    const add = calls.find((c) => c[0] === "channels" && c[1] === "add")!;
    expect(add).toContain("--use-env");
    expect(JSON.stringify(calls)).not.toContain("fake-token-for-test");
  });

  it("uses an API key by reference, never the Claude subscription route", () => {
    const { calls } = configure(OWNER);
    const onboard = calls.find((c) => c[0] === "onboard")!;
    expect(onboard).toEqual(expect.arrayContaining(["--auth-choice", "openrouter-api-key", "--secret-input-mode", "ref", "--gateway-auth", "token"]));
    expect(JSON.stringify(calls)).not.toMatch(/setup-token|claude-cli|sk-or-fake/);
  });

  it("leaves Telegram off without the owner's ID, and with a non-numeric ID (setup still finishes)", () => {
    const { cfg } = configure({ TELEGRAM_BOT_TOKEN: "123456:fake" });
    expect(Object.keys(cfg).some((k) => k.startsWith("channels.telegram"))).toBe(false);
    expect(cfg["agents.defaults.sandbox.mode"]).toBe("all");
    const bad = configure({ TELEGRAM_BOT_TOKEN: "123456:fake", TELEGRAM_OWNER_ID: "@someone" });
    expect(Object.keys(bad.cfg).some((k) => k.startsWith("channels.telegram"))).toBe(false);
    expect(bad.cfg["agents.defaults.sandbox.mode"]).toBe("all"); // the rest of the safe config is written
  });
});

describe("openclaw web tools + Podway note (bin/configure.sh)", () => {
  it("enables gateway-side web tools with the private-network block ON; code stays offline", () => {
    const { cfg } = configure(OWNER);
    expect(cfg["tools.web.fetch.enabled"]).toBe(true);
    // The whole policy object is rewritten each run: no allowedHostnames / private-network opt-in survives.
    expect(cfg["tools.web.fetch.ssrfPolicy"]).toEqual({ dangerouslyAllowPrivateNetwork: false });
    expect(cfg["tools.web.fetch.useTrustedEnvProxy"]).toBe(false);
    expect(cfg["tools.sandbox.tools.alsoAllow"]).toEqual(["web_fetch", "web_search", "automations"]);
    expect(cfg["agents.defaults.sandbox.docker.network"]).toBe("none");
    expect(cfg["tools.exec.security"]).toBe("deny");
  });

  it("turns on Gemini web_search by env reference only when GEMINI_API_KEY is set", () => {
    const { cfg, calls } = configure({ ...OWNER, GEMINI_API_KEY: "AIza-fake-gemini" });
    expect(cfg["tools.web.search.enabled"]).toBe(true);
    expect(cfg["tools.web.search.provider"]).toBe("gemini");
    expect(cfg["plugins.entries.google.config.webSearch.apiKey"]).toEqual({ source: "env", provider: "default", id: "GEMINI_API_KEY" });
    expect(JSON.stringify(calls)).not.toContain("AIza-fake-gemini");
    expect(cfg["tools.web.fetch.ssrfPolicy"]).toEqual({ dangerouslyAllowPrivateNetwork: false });
    expect(cfg["agents.defaults.sandbox.docker.network"]).toBe("none");
  });

  it("keeps web_search off (no provider, no key ref) without GEMINI_API_KEY", () => {
    const { cfg, out } = configure(OWNER);
    expect(cfg["tools.web.search.enabled"]).toBe(false);
    expect(cfg["tools.web.search.provider"]).toBeUndefined();
    expect(cfg["plugins.entries.google.config.webSearch.apiKey"]).toBeUndefined();
    expect(out).toContain("search=off");
  });

  it("writes the Podway note into AGENTS.md once, and keeps the owner's edits on a re-run", () => {
    const first = configure(OWNER, { keep: true });
    try {
      expect(first.note).toContain("You run on Podway (podway.io)");
      expect(first.note).toMatch(/ask Claude in the Podway dashboard or the Claude app/);
      expect(first.note).toMatch(/web_search works when your owner has set a search key/);
      writeFileSync(path.join(first.dir, "data/state/workspace/AGENTS.md"), "# my own rules\n");
      const again = configure(OWNER, { reuse: first.dir, keep: true });
      expect(again.note).toBe("# my own rules\n");
    } finally {
      rmSync(first.dir, { recursive: true, force: true });
    }
  });
});

describe("openclaw first run (bin/configure.sh)", () => {
  // The BOOTSTRAP.md ritual needs workspace access our sandbox never gives (workspaceAccess none), so the
  // owner's first /start got "setup is still pending" (test:2, 2026-11-17). It must be off and cleaned up.
  it("skips OpenClaw's first-run ritual without loosening the sandbox, and removes seeded BOOTSTRAP.md copies", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "openclaw-cfg-"));
    try {
      const seeded = ["data/state/workspace", "data/state/sandboxes/workspace-abc"];
      for (const d of seeded) {
        mkdirSync(path.join(dir, d), { recursive: true });
        writeFileSync(path.join(dir, d, "BOOTSTRAP.md"), "# BOOTSTRAP.md - Birth Sequence\n");
      }
      const { cfg } = configure(OWNER, { reuse: dir, keep: true });
      expect(cfg["agents.defaults.skipBootstrap"]).toBe(true);
      expect(cfg["agents.defaults.sandbox.workspaceAccess"]).toBe("none");
      for (const d of seeded) expect(existsSync(path.join(dir, d, "BOOTSTRAP.md"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("tells the agent to answer the first hello with what it can do, once (owner edits stick)", () => {
    const first = configure(OWNER, { keep: true });
    try {
      expect(first.note).toContain("## First hello (Podway)");
      expect(first.note).toMatch(/never tell the owner it is unfinished or pending/);
      expect(first.note).toMatch(/sends \/start/);
      writeFileSync(path.join(first.dir, "data/state/workspace/AGENTS.md"), "# my own rules\n");
      expect(configure(OWNER, { reuse: first.dir, keep: true }).note).toBe("# my own rules\n");
    } finally {
      rmSync(first.dir, { recursive: true, force: true });
    }
  });
});

describe("openclaw compose + podway.yaml", () => {
  const compose = readFileSync(path.join(ENV, "compose.yaml"), "utf8");
  const spec = readFileSync(path.join(ENV, "podway.yaml"), "utf8");

  it("has no Claude subscription/session variables and needs the gateway token to start", () => {
    expect(compose).not.toMatch(/^\s+CLAUDE_\w+:/m);
    expect(compose).toMatch(/OPENCLAW_GATEWAY_TOKEN: \$\{OPENCLAW_GATEWAY_TOKEN:\?/);
    expect(compose).toMatch(/ports: \[ "3000:18789" \]/);
    expect(compose.match(/^\s+ports:.*$/gm)).toEqual([`    ports: [ "3000:18789" ]`]);
  });

  it("asks for the bot token and owner ID at launch, generates the gateway token, keeps the preview private", () => {
    expect(spec).toMatch(/- key: TELEGRAM_BOT_TOKEN\n(\s+\w+: .*\n)*?\s+required: true/);
    expect(spec).toMatch(/- key: TELEGRAM_OWNER_ID\n(\s+\w+: .*\n)*?\s+required: true/);
    expect(spec).toMatch(/- key: OPENCLAW_GATEWAY_TOKEN\n(\s+\w+: .*\n)*?\s+generate: true/);
    expect(spec).toMatch(/^preview: private$/m);
  });

  it("names the compose project openclaw, the same project app-admin.sh and configure.sh address", () => {
    // Without it, `docker compose` in ~/work is project "work" and every exec says the service is not running.
    expect(compose).toMatch(/^name: openclaw$/m);
    expect(readFileSync(path.join(ENV, "app.manifest"), "utf8")).toMatch(/^APP_PROJECT=openclaw$/m);
    expect(readFileSync(path.join(ENV, "bin/configure.sh"), "utf8")).toMatch(/^export COMPOSE_PROJECT_NAME=openclaw$/m);
  });

  it("kickoff: every compose command names the project; first-browser approval; no in-app Update now", () => {
    const kickoff = spec.slice(spec.indexOf("kickoff: |"));
    expect(kickoff).toMatch(/docker compose -p openclaw /);
    // The one bare mention allowed is the "never `docker compose pull`" rule.
    expect(kickoff.match(/docker compose (?!-p openclaw |pull`).*/g)).toBeNull();
    expect(kickoff).toContain("Approve this browser");
    expect(kickoff).toContain("cd ~/work && docker compose -p openclaw exec openclaw-gateway node dist/index.js devices approve <REQUEST_ID>");
    expect(kickoff).toMatch(/FIRST browser/);
    expect(kickoff).toContain("Settings > Devices > Approve");
    expect(kickoff).toMatch(/Do NOT use OpenClaw's own "Update now" button/);
  });

  it("offers GEMINI_API_KEY as an optional launch secret and passes it to the gateway by reference", () => {
    const gem = spec.match(/- key: GEMINI_API_KEY\n((\s{4}\w+: .*\n)*)/);
    expect(gem?.[1]).toContain("url: https://aistudio.google.com/apikey");
    expect(gem?.[1]).not.toMatch(/required: true|generate: true/);
    expect(compose).toMatch(/^\s+GEMINI_API_KEY: \$\{GEMINI_API_KEY:-\}$/m);
  });
});

/**
 * male-zebra-5d96 (2026-12-01): a pod-agent restart re-ran setup while the first was still going, two
 * configure.sh runs raced on OpenClaw's state lease, both died, and setup started the gateway anyway. With
 * no gateway.mode OpenClaw exits 0 on every start, so `restart: unless-stopped` looped it 2300 times.
 */
describe("openclaw never starts a gateway it could not configure", () => {
  it("serializes concurrent configure.sh runs (no two OpenClaw CLI calls at once)", async () => {
    const { spawn } = await import("node:child_process");
    const dir = mkdtempSync(path.join(os.tmpdir(), "openclaw-race-"));
    try {
      mkdirSync(path.join(dir, "bin"), { recursive: true });
      copyFileSync(path.join(ENV, "bin/configure.sh"), path.join(dir, "bin/configure.sh"));
      writeFileSync(path.join(dir, ".env"), "OPENCLAW_IMAGE=x\n");
      const fake = path.join(dir, "fakebin");
      mkdirSync(fake);
      // Each CLI call logs B(egin) ... E(nd) with a pause in between; overlapping runs interleave as "BB".
      writeFileSync(path.join(fake, "docker"), `#!/usr/bin/env bash
if [ "$1" = compose ] && [ "$2" = run ]; then echo B >> "$FAKE_LOG"; sleep 0.2; echo E >> "$FAKE_LOG"; exit 0; fi
exit 0
`);
      writeFileSync(path.join(fake, "podway"), "#!/bin/sh\n");
      chmodSync(path.join(fake, "docker"), 0o755);
      chmodSync(path.join(fake, "podway"), 0o755);
      const log = path.join(dir, "calls.log");
      const env = { ...process.env, PATH: `${fake}:${process.env.PATH}`, APP_ADMIN_DIR: dir, FAKE_LOG: log, HOME: dir, OPENROUTER_API_KEY: "sk-or-fake" };
      const run = () => new Promise<number>((res) => spawn("bash", [path.join(dir, "bin/configure.sh")], { env, stdio: "ignore" }).on("exit", (c) => res(c ?? 1)));
      const codes = await Promise.all([run(), run()]);
      expect(codes).toEqual([0, 0]);
      const seq = readFileSync(log, "utf8").replace(/\n/g, "");
      expect(seq.length).toBeGreaterThan(4);
      expect(seq).toMatch(/^(BE)+$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("setup deploys the gateway only when configure.sh succeeded", () => {
    const yaml = readFileSync(path.join(ENV, "podway.yaml"), "utf8");
    const setup = yaml.split("\nsetup:\n")[1].split("\nkickoff:")[0];
    // The real setup steps that run configure.sh or deploy, in order, as init.sh joins them.
    const cmd = setup.split("\n").filter((l) => /^\s*- .*(bin\/configure\.sh|app-admin\.sh deploy)/.test(l) && !l.includes("chmod"))
      .map((l) => l.replace(/^\s*-\s*/, "")).join("\n");
    expect(cmd).toContain("bin/configure.sh");
    const dir = mkdtempSync(path.join(os.tmpdir(), "openclaw-setup-"));
    try {
      mkdirSync(path.join(dir, "bin"));
      const runSetup = (configureExit: number) => {
        writeFileSync(path.join(dir, "bin/configure.sh"), `#!/bin/sh\nexit ${configureExit}\n`);
        writeFileSync(path.join(dir, "bin/app-admin.sh"), `#!/bin/sh\necho "$1" >> "${dir}/deployed"\n`);
        chmodSync(path.join(dir, "bin/configure.sh"), 0o755);
        chmodSync(path.join(dir, "bin/app-admin.sh"), 0o755);
        rmSync(path.join(dir, "deployed"), { force: true });
        // init.sh runs the setup steps joined by newlines in one shell, without `set -e`.
        try { execFileSync("bash", ["-c", cmd], { cwd: dir }); } catch { /* exit code checked below */ }
        return existsSync(path.join(dir, "deployed"));
      };
      expect(runSetup(1)).toBe(false);
      expect(runSetup(0)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
