import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * init.sh's first-boot setup, RUN for real: the spec block at the top, the envName read, and the whole
 * background setup phase, with /etc/podway, /home/dev, /opt/env-templates and /run moved into a temp dir and
 * `su - dev -c` / chown stubbed. From 11 user pods, 2026-12-18..21: setup ran on half a spec, a failed
 * step counted as done, and nothing was ever tried again.
 */
const src = readFileSync(path.resolve(__dirname, "../pod-base/init.sh"), "utf8");
const between = (a: string, b?: string) => {
  const i = src.indexOf(a);
  expect(i, `init.sh must contain: ${a}`).toBeGreaterThan(-1);
  const j = b ? src.indexOf(b, i) : src.length;
  expect(j).toBeGreaterThan(i);
  return src.slice(i, j);
};

let root: string;
const p = (...s: string[]) => path.join(root, ...s);
const has = (f: string) => existsSync(p("home", f));
const log = () => readFileSync(p("home/.podway-setup.log"), "utf8");
const spec = (setup: string[]) => JSON.stringify({ envName: "app", setup });
const push = (s: string) => writeFileSync(p("etc/pod-spec.json"), s);

/** One podway-init run. `midRun` is shell that runs after the spec block, before anything else reads the spec. */
function init(midRun = ""): string {
  const script = [
    "set -e",
    'su() { bash -c "$4"; }; start_dev_server() { :; }; run_startup_commands() { :; }',
    between("# --- Final cleanup of the 2026-09 rename", "# The idempotent, hash-guarded config-refresh"),
    midRun,
    src.match(/^ENV_NAME=.*$/m)![0],
    between("pb_wait_secrets() {", 'if [ -f "$SETUP_MARKER" ]; then ( pb_wait_secrets'),
    between("# One setup at a time."),
    "wait",
  ]
    .join("\n")
    // One pass: the temp dir itself may sit under /home/dev.
    .replace(/\/etc\/podway|\/home\/dev|\/opt\/env-templates|\/run\//g, (m) =>
      ({ "/etc/podway": p("etc"), "/home/dev": p("home"), "/opt/env-templates": p("templates") })[m] ?? `${p("run")}/`,
    );
  return execFileSync("bash", ["-c", script], {
    encoding: "utf8",
    env: { ...process.env, BASH_ENV: "", HOME: p("home"), PB_SETUP_PAUSE: "0", PATH: `${p("bin")}:${process.env.PATH}` },
  });
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "init-setup-"));
  for (const d of ["etc", "home/work", "templates/app/bin", "run", "bin"]) mkdirSync(p(d), { recursive: true });
  writeFileSync(p("templates/app/bin/app-admin.sh"), "#!/bin/sh\necho engine\n");
  writeFileSync(p("templates/app/compose.yaml"), "from: template\n");
  // Never touch the real systemd of the machine the test runs on.
  // chown is a file, not a shell function: init.sh also runs it through `find -exec`, and CI has no `dev` user.
  for (const f of ["busctl", "chown"]) writeFileSync(p("bin", f), "#!/bin/sh\n", { mode: 0o755 });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("one init run decides from one snapshot of the pod-spec", () => {
  const steps = ["chmod +x bin/app-admin.sh", "bin/app-admin.sh"];

  it("a spec pushed in the middle of a run that began without one starts no setup; the next run does it all", () => {
    init(`printf '%s' '${spec(steps)}' > /etc/podway/pod-spec.json`);
    expect(has(".podway-setup-running")).toBe(false);
    expect(has(".podway-setup-done")).toBe(false);
    init(); // the provider's post-push restart
    expect(log()).toContain("copying prebuilt template app");
    expect(log()).toContain("engine");
    expect(has(".podway-setup-done")).toBe(true);
  });

  it("a half-written spec is waited for, and never replaces the backup", () => {
    const whole = spec(steps);
    push(whole.slice(0, 20));
    writeFileSync(p("whole"), whole);
    execFileSync("bash", ["-c", `(sleep 1; cat "${p("whole")}" > "${p("etc/pod-spec.json")}") >/dev/null 2>&1 &`]);
    init();
    expect(has(".podway-setup-done")).toBe(true);
    expect(log()).toContain("engine");
    expect(readFileSync(p("home/.podway-pod-spec.json"), "utf8")).toBe(whole);
  });

  it("an image update (no live spec) still runs from the backup", () => {
    writeFileSync(p("home/.podway-pod-spec.json"), spec(steps));
    init();
    expect(has(".podway-setup-done")).toBe(true);
    expect(existsSync(p("etc/pod-spec.json"))).toBe(true);
  });

  it("init.sh reads the live file only to take the snapshot", () => {
    // Policy check (source scan): a later read of the live file is the bug itself, wherever it is added.
    const code = src.split("\n").filter((l) => !l.trimStart().startsWith("#") && l.includes("/etc/podway/pod-spec.json"));
    expect(code).toEqual(['SPEC_LIVE="${PB_SPEC_LIVE:-/etc/podway/pod-spec.json}"']);
  });
});

describe("a failed setup whose app was fixed by hand", () => {
  // The admin step of a real app: the owner changed the password, so it fails and STOPS the app.
  const steps = ["echo ran >> steps", "echo stopped > app-state; false"];
  function app(http: string, container: string) {
    push(spec(steps));
    writeFileSync(p("home/work/app.manifest"), "APP_PROJECT=t\nAPP_SERVICE=app\nAPP_HEALTH_RETRIES=5\n");
    writeFileSync(p("home/.podway-setup-running"), "");
    writeFileSync(p("home/.podway-setup-failed"), "");
    writeFileSync(p("http"), http);
    // Answers the codes in `http` one by one, then the last one for ever.
    writeFileSync(p("bin/curl"), `#!/bin/sh\nhead -1 ${p("http")} | tr -d '\\n'; [ $(wc -l < ${p("http")}) -lt 2 ] || sed -i 1d ${p("http")}\n`);
    writeFileSync(p("bin/docker"), `#!/bin/sh\ncase "$*" in *"ps -q"*) printf '${container}' ;; esac\n`);
    writeFileSync(p("bin/sleep"), "#!/bin/sh\n");
    for (const f of ["curl", "docker", "sleep"]) chmodSync(p("bin", f), 0o755);
  }

  it("is left running at every start, with the warning kept", () => {
    app("000\n502\n200\n", "abc"); // still starting after the reboot, then it answers
    init();
    init();
    expect(existsSync(p("home/work/steps"))).toBe(false);
    expect(existsSync(p("home/work/app-state"))).toBe(false);
    expect(readFileSync(p("home/.podway-setup-failed"), "utf8")).toBe("app-answers\n");
    expect(has(".podway-setup-done")).toBe(false); // an answer does not prove the admin is the owner's
  });

  it("an app that setup stopped (no container runs) is set up again", () => {
    app("000\n", "");
    init();
    expect(readFileSync(p("home/work/steps"), "utf8")).toContain("ran");
    expect(readFileSync(p("home/.podway-setup-failed"), "utf8")).toBe("");
  });
});

describe("a failed setup is tried again and never counts as done", () => {
  /** A step that fails until it has run `n` times. */
  const failsUntil = (n: number) => `echo x >> tries; [ "$(wc -l < tries)" -ge ${n} ]`;
  const tries = () => readFileSync(p("home/work/tries"), "utf8").trim().split("\n").length;

  it("runs ALL steps again until they pass, within the same run", () => {
    push(spec(["echo deploy >> order", failsUntil(3)]));
    init();
    expect(tries()).toBe(3);
    expect(readFileSync(p("home/work/order"), "utf8")).toBe("deploy\ndeploy\ndeploy\n");
    expect(has(".podway-setup-done")).toBe(true);
    expect(has(".podway-setup-failed")).toBe(false);
    expect(log()).toMatch(/setup complete/);
  });

  it("gives up after 3 runs: failed marker, no done marker, no 'setup complete'", () => {
    push(spec([failsUntil(99)]));
    init();
    expect(tries()).toBe(3);
    expect(has(".podway-setup-failed")).toBe(true);
    expect(has(".podway-setup-done")).toBe(false);
    expect(log()).toMatch(/setup FAILED/);
    expect(log()).not.toMatch(/setup complete/);
  });

  it("a failed middle step counts, and the steps after it still run (they close an open app)", () => {
    // Open WebUI: the deploy failed, the `… || true` step after it hid that.
    push(spec(["false", "echo closed >> after || true"]));
    init();
    expect(has(".podway-setup-failed")).toBe(true);
    expect(has(".podway-setup-done")).toBe(false);
    expect(readFileSync(p("home/work/after"), "utf8")).toContain("closed");
  });

  it("the next start retries, keeps .env and edited files, and a success is final", () => {
    push(spec(["[ -f .env ] || echo SECRET=$RANDOM$RANDOM > .env", failsUntil(4)]));
    init();
    expect(has(".podway-setup-failed")).toBe(true);
    const secret = readFileSync(p("home/work/.env"), "utf8");
    writeFileSync(p("home/work/compose.yaml"), "from: owner\n");
    init();
    expect(has(".podway-setup-done")).toBe(true);
    expect(has(".podway-setup-failed")).toBe(false);
    expect(readFileSync(p("home/work/.env"), "utf8")).toBe(secret);
    expect(readFileSync(p("home/work/compose.yaml"), "utf8")).toBe("from: owner\n");
    init();
    expect(tries()).toBe(4); // done = never again
  });
});
