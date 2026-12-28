import { describe, it, expect } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync, copyFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse } from "yaml";

/** Hermes Agent runs commands, so what its container can reach, and who can talk to it, is the safety line. */
const ENV = path.resolve(__dirname, "../../../environments/hermes-agent");
const compose = parse(readFileSync(path.join(ENV, "compose.yaml"), "utf8"));
const hermes = compose.services.hermes;

/** Runs the REAL configure.sh against a fake docker that records the settings it is given. */
function configure(env: Record<string, string>, dotenv = "") {
  const dir = mkdtempSync(path.join(os.tmpdir(), "hermes-cfg-"));
  try {
    mkdirSync(path.join(dir, "bin"));
    mkdirSync(path.join(dir, "fake"));
    copyFileSync(path.join(ENV, "bin/configure.sh"), path.join(dir, "bin/configure.sh"));
    writeFileSync(path.join(dir, ".env"), `HERMES_IMAGE=x:1\n${dotenv}`);
    writeFileSync(path.join(dir, "fake/docker"), `#!/bin/sh\n[ "$2" = run ] && { echo "$@" > "${dir}/run.args"; cat > "${dir}/run.py"; }\nexit 0\n`, { mode: 0o755 });
    writeFileSync(path.join(dir, "fake/podway"), "#!/bin/sh\necho https://brave-owl-1a2b.podway.site\n", { mode: 0o755 });
    const r = spawnSync("bash", [path.join(dir, "bin/configure.sh")], {
      env: { PATH: `${dir}/fake:/usr/bin:/bin`, HOME: dir, APP_ADMIN_DIR: dir, ...env },
      encoding: "utf8",
    });
    return { code: r.status, out: r.stdout, err: r.stderr, args: readFileSync(path.join(dir, "run.args"), "utf8"), py: readFileSync(path.join(dir, "run.py"), "utf8") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("hermes-agent safe defaults", () => {
  it("gives the container its own data folder and nothing else of the pod", () => {
    expect(hermes.volumes).toEqual(["./data:/opt/data"]);
    expect(hermes.privileged).toBeUndefined();
    expect(hermes.network_mode).toBeUndefined();
    expect(hermes.security_opt).toContain("no-new-privileges:true");
    expect(hermes.ports).toEqual(["3000:9120"]);
  });

  it("refuses to start without a password, and keeps the pod agent's Anthropic key out", () => {
    expect(hermes.environment.HERMES_DASHBOARD_BASIC_AUTH_PASSWORD).toMatch(/^\$\{ADMIN_PASSWORD:\?/);
    expect(hermes.environment.ANTHROPIC_API_KEY).toBe("${HERMES_ANTHROPIC_API_KEY:-}");
    const env = parse(readFileSync(path.join(ENV, "podway.yaml"), "utf8"));
    expect(env.preview).toBe("private");
    expect(env.secrets.find((s: { key: string }) => s.key === "ADMIN_PASSWORD")).toMatchObject({ generate: true, signIn: { user: "admin" } });
    expect(env.secrets.filter((s: { required?: boolean }) => s.required)).toEqual([]);
  });

  it("answers only the owner on Telegram", () => {
    expect(hermes.environment.TELEGRAM_ALLOWED_USERS).toBe("${TELEGRAM_OWNER_ID:-}");
    const token = { TELEGRAM_BOT_TOKEN: "1:fake" };
    expect(configure({ ...token, TELEGRAM_OWNER_ID: "987654321" }).out).toContain("telegram=owner-only");
    const bad = configure({ ...token, TELEGRAM_OWNER_ID: "@me" });
    expect(bad.code).toBe(0);
    expect(bad.out).toContain("telegram=nobody");
    expect(bad.err).toContain("numeric Telegram user ID");
    expect(bad.py).toContain('cfg["unauthorized_dm_behavior"] = "ignore"');
  });

  it("uses the preview as the one address, or the owner's domain when set", () => {
    expect(configure({}).args).toContain("PUBLIC_URL=https://brave-owl-1a2b.podway.site ");
    expect(configure({}, "HERMES_PUBLIC_URL=https://ai.example.com/\n").args).toContain("PUBLIC_URL=https://ai.example.com ");
  });
});

describe("init.sh: app containers cannot reach the pod-agent", () => {
  const src = readFileSync(path.resolve(__dirname, "../../provider/pod-base/init.sh"), "utf8");
  const block = src.slice(src.indexOf("# ---- App containers never reach"), src.indexOf("# Agent-led onboarding:"));
  const run = (exists: boolean) => {
    const fake = `iptables() { [ "$1" = -C ] && return ${exists ? 0 : 1}; echo "4 $*"; }; ip6tables() { [ "$1" = -C ] && return ${exists ? 0 : 1}; echo "6 $*"; };`;
    return execFileSync("bash", ["-euc", fake + block], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
  };
  it("drops port 8080 from every Docker bridge, once", () => {
    expect(run(false)).toEqual(["4", "4", "6", "6"].map((v, i) => `${v} -I INPUT -i ${i % 2 ? "br-+" : "docker0"} -p tcp --dport 8080 -j DROP`));
    expect(run(true)).toEqual([]);
  });
});
