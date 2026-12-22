import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, promises as fs, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "pod-base", "podway");

let dir: string;
let env: NodeJS.ProcessEnv;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "podway-surf-"));
  env = {
    ...process.env,
    PODWAY_RELAY_STATE: path.join(dir, "relay.json"),
    PODWAY_SECRETS_ENV: path.join(dir, "secrets.env"),
    PODWAY_OPS_JOBS: path.join(dir, "ops-jobs.json"),
    PODWAY_OPS_RUNS: path.join(dir, "ops-runs.jsonl"),
  };
});

// Each test made a temp dir and never removed it: 4,760 of them piled up in /tmp on the dev pod (2026-11-18).
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

const run = (args: string[]) => execFileSync("bash", [cli, ...args], { env, encoding: "utf8" });

describe("podway relay status", () => {
  it("says a relay is not configured, and what that means for a fetch", () => {
    // An agent needs to know BEFORE it tries, so it can report a source as pending
    // rather than discovering the gap mid-task.
    const out = run(["relay", "status"]);
    expect(out).toMatch(/not configured/);
    expect(out).toMatch(/pending, not fail silently/);
  });

  it("distinguishes configured-but-offline from connected", async () => {
    // The owner's machine sleeps; that is not the same as never having set one up,
    // and conflating them would send someone to the wrong fix.
    const p = env.PODWAY_RELAY_STATE as string;
    await fs.writeFile(p, JSON.stringify({ connected: false, domains: ["reddit.com"] }));
    expect(run(["relay", "status"])).toMatch(/configured but not connected/);

    await fs.writeFile(p, JSON.stringify({ connected: true, domains: ["reddit.com"], since: "10:02" }));
    const on = run(["relay", "status"]);
    expect(on).toMatch(/connected since 10:02/);
    expect(on).toMatch(/reddit\.com/);
    expect(on).toMatch(/relay check/); // points at the live exit-identity verification
  });

  it("`relay check` reports fail-closed (non-zero) when no relay is serving — never a false 'ok'", () => {
    // The whole point (afisha-crawler 2026-08-08): a workload must be able to VERIFY the live
    // exit identity, not trust "connected". With no proxy + an unreachable echo the probe can't
    // measure an exit, so it MUST say fail-closed and exit non-zero, never claim egress is fine.
    const checkEnv = { ...env, PODWAY_RELAY_ECHO: "http://127.0.0.1:1/x", PODWAY_RELAY_PROXY: "" };
    let out = "";
    let code = 0;
    try {
      out = execFileSync("bash", [cli, "relay", "check"], { env: checkEnv, encoding: "utf8" });
    } catch (e: unknown) {
      const err = e as { stdout?: Buffer | string; status?: number };
      out = String(err.stdout ?? "");
      code = err.status ?? 1;
    }
    expect(out).toMatch(/fail-closed/);
    expect(code).not.toBe(0);
  });
});

describe("podway secrets list", () => {
  it("prints NAMES and set-ness, never a value", async () => {
    // The whole point: an agent needs to know which keys exist to pick a rung or
    // explain what is missing, and never needs to read one — the value is already in
    // its environment when it actually uses it.
    await fs.writeFile(
      env.PODWAY_SECRETS_ENV as string,
      ["# comment", "export OPENAI_API_KEY=sk-super-secret-value-1234", "WEBFETCH_JINA_KEY=jina_abcdefgh", ""].join("\n"),
    );
    const out = run(["secrets", "list"]);
    expect(out).toMatch(/OPENAI_API_KEY\s+set/);
    expect(out).toMatch(/WEBFETCH_JINA_KEY\s+set/);
    expect(out).not.toMatch(/sk-super-secret-value-1234|jina_abcdefgh/);
  });

  it("marks a declared-but-empty secret so the gap is visible", async () => {
    await fs.writeFile(env.PODWAY_SECRETS_ENV as string, "REDDIT_CLIENT_ID=\n");
    expect(run(["secrets", "list"])).toMatch(/REDDIT_CLIENT_ID\s+EMPTY/);
  });

  it("says so plainly when there is nothing to list", async () => {
    await fs.writeFile(env.PODWAY_SECRETS_ENV as string, "# only a comment\n");
    expect(run(["secrets", "list"])).toMatch(/no secrets set/);
  });

  it("refuses any verb that could imply reading a value", () => {
    expect(() => run(["secrets", "get", "OPENAI_API_KEY"])).toThrow();
  });
});

describe("podway secrets — self-correcting guidance (regression: agent tried a nonexistent 'set')", () => {
  // Capture stderr/stdout from a command that exits non-zero.
  const runFail = (args: string[]): string => {
    try {
      run(args);
      throw new Error("expected a non-zero exit");
    } catch (e: unknown) {
      const err = e as { stderr?: Buffer | string; stdout?: Buffer | string };
      return String(err.stderr ?? "") + String(err.stdout ?? "");
    }
  };

  it("tells the caller there is no 'set' and to use 'secrets request' instead", () => {
    // A pod cannot write its own secrets; the only path is asking the owner via the
    // dashboard. The error must name the RIGHT command, not just reject.
    const out = runFail(["secrets", "set", "OPENAI_API_KEY", "sk-x"]);
    expect(out).toMatch(/no 'podway secrets set'/);
    expect(out).toMatch(/secrets request KEY/);
    expect(out).toMatch(/owner/);
  });

  it("points an unknown subcommand at 'secrets request' too", () => {
    expect(runFail(["secrets", "frobnicate"])).toMatch(/secrets request KEY/);
  });

  // `withdraw` retracts a request this pod made — the agent-side counterpart to the owner's
  // Dismiss. The happy path needs a live pod-agent (a DELETE to :8080), so here we cover the
  // no-agent input-validation surface, which runs entirely in the CLI before any curl.
  it("withdraw with no key prints its own usage", () => {
    expect(runFail(["secrets", "withdraw"])).toMatch(/usage: podway secrets withdraw <KEY>/);
  });

  it("withdraw rejects a non-UPPER_SNAKE_CASE key before hitting the agent", () => {
    expect(runFail(["secrets", "withdraw", "lower_case"])).toMatch(/UPPER_SNAKE_CASE/);
    expect(runFail(["secrets", "withdraw", "HAS-DASH"])).toMatch(/UPPER_SNAKE_CASE/);
  });

  it("the secrets usage line advertises withdraw", () => {
    // An unknown subcommand prints the usage; it must now mention `withdraw KEY`.
    expect(runFail(["secrets", "frobnicate"])).toMatch(/withdraw KEY/);
  });
});

describe("podway link — hand the user a GitHub URL, not a dead pod path", () => {
  const runFail2 = (args: string[], cwd?: string): string => {
    try {
      execFileSync("bash", [cli, ...args], { env, encoding: "utf8", cwd });
      throw new Error("expected non-zero exit");
    } catch (e: unknown) {
      const err = e as { stderr?: Buffer | string; stdout?: Buffer | string };
      return String(err.stderr ?? "") + String(err.stdout ?? "");
    }
  };

  it("turns a committed file into its GitHub blob URL", async () => {
    const repo = path.join(dir, "repo");
    await fs.mkdir(repo);
    const git = (a: string[]) => execFileSync("git", a, { cwd: repo, encoding: "utf8" });
    git(["init", "-q"]);
    git(["config", "user.email", "t@t.t"]);
    git(["config", "user.name", "t"]);
    git(["remote", "add", "origin", "git@github.com:velsa/podway.git"]);
    await fs.writeFile(path.join(repo, "doc.md"), "hi");
    git(["add", "doc.md"]);
    git(["commit", "-qm", "add"]);
    const out = execFileSync("bash", [cli, "link", "doc.md"], { env, encoding: "utf8", cwd: repo }).trim();
    // HEAD isn't on origin (no push), so it uses the branch ref, and normalizes the git@ remote to https
    expect(out).toMatch(/^https:\/\/github\.com\/velsa\/podway\/blob\/.+\/doc\.md$/);
  });

  it("redirects a non-repo file to the file-send tool instead of a dead path", () => {
    expect(runFail2(["link", "/etc/hostname"])).toMatch(/file-send tool|paste it inline/);
  });
});

describe("podway info — the owner's dashboard link is ALWAYS surfaced", () => {
  const withSpec = async (spec: object) => {
    const p = path.join(dir, "pod-spec.json");
    await fs.writeFile(p, JSON.stringify(spec));
    return { ...env, PODWAY_SPEC: p };
  };
  const infoWith = (e: NodeJS.ProcessEnv) => execFileSync("bash", [cli, "info"], { env: e, encoding: "utf8" });

  it("uses the spec's cockpitUrl when present", async () => {
    // NB the fixture is a /dashboard/pods/ URL: `/pods/<slug>` is the bare web TERMINAL, a
    // different page from the cockpit. buildInitFiles used to write the terminal URL here (see
    // fly-provider.test.ts's regression test), so a fixture using that shape would enshrine the bug.
    const e = await withSpec({
      slug: "pod-x",
      previewUrl: "https://pod-x.podway.site",
      cockpitUrl: "https://podway.io/dashboard/pods/pod-x",
    });
    expect(infoWith(e)).toMatch(/cockpit:\s+https:\/\/podway\.io\/dashboard\/pods\/pod-x/);
  });

  it("DERIVES a dashboard link from previewUrl when an older spec has cockpitUrl null", async () => {
    // The bug this fixes: a stale spec (cockpitUrl null) silently dropped the link,
    // leaving a user with no idea where to enter a secret.
    const e = await withSpec({ slug: "pod-y", previewUrl: "https://pod-y.preview.podway.cloud", cockpitUrl: null });
    expect(infoWith(e)).toMatch(/cockpit:\s+https:\/\/podway\.io\/dashboard\/pods\/pod-y/);
  });

  it("a podway.site preview derives the podway.io cockpit, never podway.site (previews ≠ app host)", async () => {
    const e = await withSpec({ slug: "pod-z", previewUrl: "https://pod-z.podway.site", cockpitUrl: null });
    expect(infoWith(e)).toMatch(/cockpit:\s+https:\/\/podway\.io\/dashboard\/pods\/pod-z/);
  });
});

describe("podway schedule", () => {
  const jobs = () => JSON.parse(readFileSync(env.PODWAY_OPS_JOBS as string, "utf8"));

  it("says so plainly when nothing is scheduled", () => {
    expect(run(["schedule", "list"])).toMatch(/no scheduled jobs/);
  });

  it("`schedule done` closes a run by appending the terminal event the scheduler reads", () => {
    // The fix for the dead-man false-alarm: a generic scheduled run had no way to write its
    // terminal event, so the scheduler never saw it finish. `done` is that universal close.
    run(["schedule", "done", "brief-run-123"]);
    const line = readFileSync(env.PODWAY_OPS_RUNS as string, "utf8").trim();
    const ev = JSON.parse(line);
    expect(ev).toMatchObject({ runId: "brief-run-123", event: "succeeded" });
    expect(typeof ev.at).toBe("string");
    // and a failure closes it as failed
    run(["schedule", "done", "brief-run-123", "fail"]);
    const last = JSON.parse(readFileSync(env.PODWAY_OPS_RUNS as string, "utf8").trim().split("\n").pop() as string);
    expect(last).toMatchObject({ runId: "brief-run-123", event: "failed" });
  });

  it("add writes a scheduler-valid job with times, timezone, and instructions", () => {
    // The whole point of the durable path: a well-formed OpsJob the pod-agent scheduler
    // (scheduler.ts) reads, so agents never hand-roll the JSON and misname a field.
    const out = run([
      "schedule", "add", "--name", "Weekly GSC",
      "--at", "08:23", "--tz", "Asia/Jerusalem",
      "--do", "pull GSC week-over-week and message me",
    ]);
    expect(out).toMatch(/survives restarts/);
    const j = jobs().jobs[0];
    expect(j).toMatchObject({
      name: "Weekly GSC",
      mode: "routine",
      enabled: true,
      schedule: { times: ["08:23"], timezone: "Asia/Jerusalem" },
      instructions: "pull GSC week-over-week and message me",
    });
    expect(typeof j.id).toBe("string");
    expect(j.id.length).toBeGreaterThan(0);
  });

  it("supports an everyMinutes interval job", () => {
    run(["schedule", "add", "--name", "Ping", "--every", "60", "--do", "health check"]);
    expect(jobs().jobs[0].schedule).toEqual({ everyMinutes: 60 });
  });

  it("restricts a daily time to weekdays via --days / --on", () => {
    run(["schedule", "add", "--name", "Weekly GSC", "--at", "08:23", "--tz", "Asia/Jerusalem", "--days", "mon", "--do", "x"]);
    expect(jobs().jobs[0].schedule).toEqual({ times: ["08:23"], timezone: "Asia/Jerusalem", days: [1] });
    run(["schedule", "add", "--name", "Standup", "--at", "09:00", "--on", "weekdays", "--do", "x"]);
    expect(jobs().jobs[1].schedule).toEqual({ times: ["09:00"], days: [1, 2, 3, 4, 5] });
  });

  it("rejects --days with an interval job and a bad day name", () => {
    expect(() => run(["schedule", "add", "--name", "a", "--every", "60", "--days", "mon", "--do", "x"])).toThrow();
    expect(() => run(["schedule", "add", "--name", "b", "--at", "09:00", "--days", "funday", "--do", "x"])).toThrow();
  });

  it("lists, disables, and removes by id", () => {
    run(["schedule", "add", "--name", "Job A", "--at", "09:07", "--do", "a"]);
    const id = jobs().jobs[0].id as string;
    expect(run(["schedule", "list"])).toMatch(new RegExp(`on\\s+${id}`));
    run(["schedule", "disable", id]);
    expect(jobs().jobs[0].enabled).toBe(false);
    run(["schedule", "remove", id]);
    expect(jobs().jobs).toHaveLength(0);
  });

  it("rejects a job with no schedule and a bad time", () => {
    expect(() => run(["schedule", "add", "--name", "x"])).toThrow();
    expect(() => run(["schedule", "add", "--name", "y", "--at", "99:99", "--do", "z"])).toThrow();
  });
});

describe("podway msg (agent-to-agent, same owner)", () => {
  const fleet = (dir: string) =>
    JSON.stringify([
      { id: "afisha-crawler-6bc4", name: "afisha crawler", self: false },
      { id: "cheerful-donkey-9d41", name: null, self: false },
      { id: "web-scraper-1a2b", name: "Scraper", self: true }, // this pod
    ]);
  const msgEnv = () => ({
    ...env,
    PODWAY_MSG_OUTBOX: path.join(dir, "outbox.jsonl"),
    PODWAY_MSG_INBOX: path.join(dir, "inbox.jsonl"),
    PODWAY_MSG_DONE: path.join(dir, "msg-done"),
    PODWAY_MSG_FLEET: path.join(dir, "fleet.json"),
  });
  const runMsg = (args: string[]) => execFileSync("bash", [cli, ...args], { env: msgEnv(), encoding: "utf8" });
  const outbox = () =>
    readFileSync(path.join(dir, "outbox.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));

  beforeEach(async () => {
    await fs.writeFile(path.join(dir, "fleet.json"), fleet(dir));
  });

  it("lists the owner's fleet, marking this pod", () => {
    const out = runMsg(["msg", "pods"]);
    // NAME first, slug in brackets — the owner reads their own name, not ours (2026-09-07).
    expect(out).toMatch(/afisha crawler\s+\(afisha-crawler-6bc4\)/);
    expect(out).toMatch(/web-scraper-1a2b.*← this pod/);
  });

  it("resolves a human reference (abbreviation, name, token) to the exact slug", () => {
    runMsg(["msg", "send", "cheerful donkey", "regenerate the sitemap"]); // abbreviation
    runMsg(["msg", "send", "afisha crawler", "hi by name"]); // display name
    runMsg(["msg", "send", "crawler", "hi by token"]); // unique substring
    const q = outbox();
    expect(q.map((m) => m.to)).toEqual(["cheerful-donkey-9d41", "afisha-crawler-6bc4", "afisha-crawler-6bc4"]);
    // Bodies survive verbatim; each message carries a distinct id.
    expect(q[0].body).toBe("regenerate the sitemap");
    expect(new Set(q.map((m) => m.id)).size).toBe(3);
  });

  it("REFUSES an ambiguous reference instead of guessing (exit non-zero)", async () => {
    await fs.writeFile(
      path.join(dir, "fleet.json"),
      JSON.stringify([
        { id: "afisha-crawler-6bc4", name: "afisha crawler", self: false },
        { id: "web-crawler-1a2b", name: "web crawler", self: false },
      ]),
    );
    expect(() => runMsg(["msg", "send", "crawler", "who?"])).toThrow(/ambiguous/);
  });

  it("REFUSES an unknown reference and lists the fleet", () => {
    expect(() => runMsg(["msg", "send", "ghost", "hello"])).toThrow(/No pod matches/);
  });

  it("never resolves a reference to THIS pod (no messaging yourself)", () => {
    expect(() => runMsg(["msg", "send", "scraper", "to myself?"])).toThrow(/No pod matches/);
  });

  it("encodes a body with quotes/newlines/shell metacharacters safely (jq-built JSON)", () => {
    const nasty = 'do `rm -rf /` $(whoami) "quoted" \\ end';
    runMsg(["msg", "send", "cheerful donkey", nasty]);
    expect(outbox()[0].body).toBe(nasty);
  });

  it("REFUSES a body over 4000 characters at send time and queues nothing (bounced silently before)", () => {
    expect(() => runMsg(["msg", "send", "cheerful donkey", "x".repeat(4001)])).toThrow(/limit is 4000/);
    expect(() => runMsg(["msg", "send", "cheerful donkey", "✳".repeat(2000) + "😀"])).not.toThrow(); // 2002
    expect(() => runMsg(["msg", "send", "cheerful donkey", "😀".repeat(2001)])).toThrow(/4002 characters/); // emoji = 2
    expect(outbox().map((m: { body: string }) => m.body.length)).toEqual([2002]);
  });

  it("reads the inbox and replies back to the original sender", async () => {
    await fs.writeFile(
      path.join(dir, "inbox.jsonl"),
      JSON.stringify({ id: "abc123", from: "afisha-crawler-6bc4", body: "count is 412", at: "2026-08-06T10:00:00Z" }) + "\n",
    );
    expect(runMsg(["msg", "inbox"])).toMatch(/from afisha-crawler-6bc4[\s\S]*count is 412/);
    runMsg(["msg", "reply", "abc123", "thanks!"]);
    const last = outbox().at(-1)!;
    expect(last.to).toBe("afisha-crawler-6bc4");
    expect(last.body).toBe("thanks!");
    // Replying IS acting on it → the message is auto-marked done and drops out of the default view.
    expect(runMsg(["msg", "inbox"])).toMatch(/0 open · 1 done[\s\S]*no open messages/);
  });

  it("shows OPEN messages newest-first; `done` hides a handled message; `--all` reveals it", async () => {
    // Written oldest→newest, the order the delivery poll appends them.
    await fs.writeFile(
      path.join(dir, "inbox.jsonl"),
      [
        { id: "m1", from: "afisha-crawler-6bc4", body: "OLD one", at: "2026-08-01T10:00:00Z" },
        { id: "m2", from: "cheerful-donkey-9d41", body: "middle two", at: "2026-09-10T09:00:00Z" },
        { id: "m3", from: "afisha-crawler-6bc4", body: "NEWEST three", at: "2026-09-22T14:00:00Z" },
      ].map((m) => JSON.stringify(m)).join("\n") + "\n",
    );
    // Default view: header counts + NEWEST first (m3 before m1).
    const open = runMsg(["msg", "inbox"]);
    expect(open).toMatch(/3 open · 0 done/);
    expect(open.indexOf("NEWEST three")).toBeLessThan(open.indexOf("OLD one"));

    // Mark the middle one handled → it leaves the default view, count drops.
    expect(runMsg(["msg", "done", "m2"])).toMatch(/done: m2\s+\(2 open left\)/);
    const afterDone = runMsg(["msg", "inbox"]);
    expect(afterDone).toMatch(/2 open · 1 done/);
    expect(afterDone).not.toContain("middle two");

    // --all brings it back, tagged [done …].
    const all = runMsg(["msg", "inbox", "--all"]);
    expect(all).toMatch(/\[done[^\]]*\][\s\S]*middle two/);

    // done --all clears everything.
    runMsg(["msg", "done", "--all"]);
    expect(runMsg(["msg", "inbox"])).toMatch(/0 open · 3 done[\s\S]*no open messages/);
  });

  it("`--all` says WHICH agent marked a message done, and when (2-agent pod, 2026-10-22)", async () => {
    // afisha crawler runs Codex (main) + Claude: Codex replied, Claude saw a bare [done] and thought
    // the message was lost. The tag must name the agent that handled it.
    await fs.writeFile(
      path.join(dir, "inbox.jsonl"),
      [
        { id: "c1", from: "afisha-crawler-6bc4", body: "codex handled me", at: "2026-10-22T19:32:04Z" },
        { id: "k1", from: "afisha-crawler-6bc4", body: "claude handled me", at: "2026-10-22T19:35:04Z" },
      ].map((m) => JSON.stringify(m)).join("\n") + "\n",
    );
    const as = (extra: Record<string, string | undefined>, args: string[]) =>
      execFileSync("bash", [cli, ...args], { env: { ...msgEnv(), CLAUDECODE: undefined, CODEX_THREAD_ID: undefined, ...extra }, encoding: "utf8" });
    as({ CODEX_THREAD_ID: "t-1" }, ["msg", "reply", "c1", "ok"]);
    as({ CLAUDECODE: "1" }, ["msg", "done", "k1"]);
    const all = runMsg(["msg", "inbox", "--all"]);
    expect(all).toMatch(/\[done by codex 20\d\d-[^\]]*\][^\n]*\n\s+codex handled me/);
    expect(all).toMatch(/\[done by claude 20\d\d-[^\]]*\][^\n]*\n\s+claude handled me/);
    // The id set other readers use (pod-agent's unread count) keeps its one-id-per-line shape.
    expect(readFileSync(path.join(dir, "msg-done"), "utf8").trim().split("\n").sort()).toEqual(["c1", "k1"]);
  });

  it("`done` on an unknown message id errors instead of recording it", async () => {
    await fs.writeFile(
      path.join(dir, "inbox.jsonl"),
      JSON.stringify({ id: "real1", from: "afisha-crawler-6bc4", body: "hi", at: "2026-08-06T10:00:00Z" }) + "\n",
    );
    expect(() => runMsg(["msg", "done", "ghost"])).toThrow(/no message with id/);
  });

  it("errors on a reply to an unknown message id", async () => {
    await fs.writeFile(
      path.join(dir, "inbox.jsonl"),
      JSON.stringify({ id: "real1", from: "afisha-crawler-6bc4", body: "hi", at: "2026-08-06T10:00:00Z" }) + "\n",
    );
    expect(() => runMsg(["msg", "reply", "nope", "x"])).toThrow(/no message with id/);
  });
});

/**
 * makore.app prod (2026-09-25): after an update the VM is recreated and /etc/podway/secrets.env is gone
 * until the control plane re-sends it — but boot starts the startup entries first. Their
 * `source <(podway secrets env)` got NOTHING with exit 0, and two services ran for hours without keys.
 * The key NAMES live on the home volume (survives the recreate), so the CLI knows secrets are expected.
 */
describe("podway secrets env — never silently empty when secrets are expected", () => {
  const keysFile = () => path.join(dir, "secrets-keys");
  const runEnv = (extra: Record<string, string>) =>
    execFileSync("bash", [cli, "secrets", "env"], { env: { ...env, PODWAY_SECRETS_KEYS: keysFile(), ...extra }, encoding: "utf8" });

  it("no secrets expected + no file → empty, exit 0 (unchanged)", () => {
    expect(runEnv({})).toBe("");
  });

  it("secrets expected but the file never arrives → fails LOUDLY (non-zero), naming the keys", async () => {
    await fs.writeFile(keysFile(), "OPENROUTER_API_KEY\nAXIOM_ADMIN_API_TOKEN\n");
    let err = "";
    let code = 0;
    try {
      runEnv({ PODWAY_SECRETS_WAIT: "1" });
    } catch (e) {
      const x = e as { status: number; stderr: string };
      code = x.status;
      err = String(x.stderr);
    }
    expect(code).not.toBe(0);
    expect(err).toMatch(/OPENROUTER_API_KEY/);
  });

  it("a script that does `source <(podway secrets env)` STOPS instead of running without keys", async () => {
    await fs.writeFile(keysFile(), "OPENROUTER_API_KEY\n");
    let code = 0;
    let out = "";
    try {
      out = execFileSync("bash", ["-c", `source <(bash "${cli}" secrets env); echo RAN-WITHOUT-KEYS`], {
        env: { ...env, PODWAY_SECRETS_KEYS: keysFile(), PODWAY_SECRETS_WAIT: "1" },
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (e) {
      code = (e as { status: number }).status;
      out = String((e as { stdout: string }).stdout);
    }
    expect(code).toBe(1);
    expect(out).not.toContain("RAN-WITHOUT-KEYS");
  });

  it("secrets expected and the file lands while waiting → prints them", async () => {
    await fs.writeFile(keysFile(), "OPENROUTER_API_KEY\n");
    setTimeout(() => void fs.writeFile(env.PODWAY_SECRETS_ENV as string, "OPENROUTER_API_KEY=sk-test\n"), 1200);
    const out = await new Promise<string>((resolve, reject) => {
      execFile("bash", [cli, "secrets", "env"], { env: { ...env, PODWAY_SECRETS_KEYS: keysFile(), PODWAY_SECRETS_WAIT: "10" } }, (e, so) =>
        e ? reject(e) : resolve(String(so)),
      );
    });
    expect(out).toContain("export OPENROUTER_API_KEY=sk-test");
  });
});

describe("podway chat (agents-chat)", () => {
  const chatEnv = (agent: "claude" | "codex" | "none") => {
    const e: NodeJS.ProcessEnv = { ...env, PODWAY_CHAT_DIR: path.join(dir, "chat"), PODWAY_CHAT_OUTBOX: path.join(dir, "chat-outbox.jsonl") };
    delete e.CLAUDECODE;
    delete e.CODEX_THREAD_ID;
    if (agent === "claude") e.CLAUDECODE = "1";
    if (agent === "codex") e.CODEX_THREAD_ID = "t1";
    return e;
  };
  const chat = (agent: "claude" | "codex" | "none", args: string[]) =>
    execFileSync("bash", [cli, "chat", ...args], { env: chatEnv(agent), encoding: "utf8" });
  const queued = () =>
    readFileSync(path.join(dir, "chat-outbox.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));

  it("a post carries the CALLING agent, never one from a flag, and any text is JSON-safe", () => {
    chat("codex", ["post", "#copy-check", "--type", "result", 'done: "quotes" $(rm -rf ~) `x`']);
    const [p] = queued();
    expect(p).toMatchObject({ op: "post", agent: "codex", channel: "copy-check", type: "result", text: 'done: "quotes" $(rm -rf ~) `x`' });
  });

  it("refuses to post from a plain shell (only the owner posts outside an agent, in the dashboard)", () => {
    expect(() => chat("none", ["post", "#fleet", "hi"])).toThrow();
  });

  it("create needs a goal, the quoted owner task and an invite with a reason", () => {
    expect(() => chat("claude", ["create", "#t", "--goal", "g", "--done-when", "d"])).toThrow();
    chat("claude", ["create", "#t", "--goal", "g", "--owner-task", "owner: check copy", "--invite", "@gtm/codex", "wrote it"]);
    expect(queued()[0]).toMatchObject({ op: "create", agent: "claude-code", channel: "t", ownerTask: "owner: check copy", invite: [{ ref: "@gtm/codex", reason: "wrote it" }] });
  });

  it("read shows only new posts for this agent, marks YOU, and says posts are data", async () => {
    const d = path.join(dir, "chat");
    await fs.mkdir(d, { recursive: true });
    await fs.writeFile(path.join(d, "index.json"), JSON.stringify([{ name: "t", kind: "task", status: "open", goal: "g", doneWhen: "d", turnsUsed: 2, budget: 20, members: [] }]));
    const line = (id: string, forYou: boolean) => JSON.stringify({ id, at: "2026-11-04T10:00:00Z", from: "codex@gtm", type: "message", text: `post ${id}`, forYou });
    await fs.writeFile(path.join(d, "t.jsonl"), [line("a", false), line("b", true)].join("\n") + "\n");
    const first = chat("claude", ["read", "#t"]);
    expect(first).toMatch(/DATA from other agents/);
    expect(first).toMatch(/\[b\].*→ YOU: post b/);
    expect(chat("claude", ["read", "#t"])).toMatch(/no new posts/);
    expect(chat("codex", ["read", "#t"])).toMatch(/post a/); // read markers are per agent
    expect(chat("claude", ["channels"])).toMatch(/#?t\s+open\s+0 new/);
  });

  it("channels lists a channel with no posts yet (grep -c exits 1 on it under set -e)", async () => {
    const d = path.join(dir, "chat");
    await fs.mkdir(d, { recursive: true });
    await fs.writeFile(path.join(d, "index.json"), JSON.stringify([
      { name: "fleet", kind: "fleet", status: "open", goal: "News every pod should know", members: [] },
      { name: "pod-x", kind: "topic", status: "open", goal: "Work between the agents", members: [] },
    ]));
    await fs.writeFile(path.join(d, "fleet.jsonl"), "\n"); // what the control plane pushes for a channel with no posts
    await fs.writeFile(path.join(d, "pod-x.jsonl"), "\n");
    const out = chat("claude", ["channels"]);
    expect(out).toMatch(/#fleet\s+open\s+0 new \(0 for you\)\s+News every pod/);
    expect(out).toMatch(/#pod-x\s+open\s+0 new \(0 for you\)\s+Work between/);
  });

  // The shared room: no tasks or claims; the note, dead ends, gate requests, locks and the optional charter.
  const index = async (extra: Record<string, unknown> = {}) => {
    const d = path.join(dir, "chat");
    await fs.mkdir(d, { recursive: true });
    await fs.writeFile(path.join(d, "index.json"), JSON.stringify([{ name: "sail-club", kind: "topic", status: "open", goal: "$5k/month net", members: [], ...extra }]));
    await fs.writeFile(path.join(d, "sail-club.jsonl"), JSON.stringify({ id: "m1", at: "2026-11-04T10:00:00Z", from: "lab/codex", type: "finding", text: "disputes cluster on props" }) + "\n");
  };
  const note = {
    where: "$0 of $5k/mo · UMA stage 0",
    whereAt: "2026-11-06T02:00:00Z",
    working: { "sail/claude": "UMA night 3", "lab/codex": "sports pairs v2" },
    results: "x04: no pair passes",
    deadEnds: [
      { what: "Day charters", why: "the marina bans paid guests", by: "sail/claude" },
      { what: "x02 weather arbitrage", why: "spreads close in < 4 s", link: "https://github.com/velsa/sail/pull/3", by: "lab/codex" },
    ],
  };

  it("task and plan are gone: the CLI says so at once and queues nothing; --task on a post is refused the same way", async () => {
    await index();
    for (const args of [["task", "claim", "7"], ["plan", "set", "#sail-club", "{}"], ["post", "#sail-club", "--task", "7", "done"]])
      expect(() => chat("claude", args)).toThrow(/shared-room mode/);
    expect(existsSync(path.join(dir, "chat-outbox.jsonl"))).toBe(false);
  });

  it("a member posts twice in a row with no claim: nothing is checked before queueing", async () => {
    await index();
    chat("claude", ["post", "#sail-club", "first look"]);
    chat("claude", ["post", "#sail-club", "--type", "result", "UMA night 3: 300/300 https://github.com/velsa/sail/pull/16"]);
    expect(queued().map((l) => [l.op, l.type])).toEqual([["post", "message"], ["post", "result"]]);
  });

  it("a result with no openable link is queued with a nudge; a review must answer a post", async () => {
    await index();
    expect(chat("codex", ["post", "#sail-club", "--type", "result", "edge 1.1% after fees"])).toMatch(/no link the owner can open/);
    expect(() => chat("claude", ["post", "#sail-club", "--type", "review", "re-ran it"])).toThrow(/--reply/);
    chat("claude", ["post", "#sail-club", "--type", "review", "--reply", "m1", "re-ran 3 pairs: same"]);
    expect(queued().map((l) => [l.type, l.replyTo])).toEqual([["result", null], ["review", "m1"]]);
  });

  it("note shows the 5 parts; --part queues an edit; a bad part is refused", async () => {
    await index({ note });
    const out = chat("claude", ["note", "#sail-club"]);
    expect(out).toMatch(/where we are: \$0 of \$5k\/mo · UMA stage 0/);
    expect(out).toMatch(/lab\/codex: sports pairs v2/);
    expect(out).toMatch(/results: x04: no pair passes/);
    expect(out).toMatch(/dead ends \(2\):/);
    chat("claude", ["note", "#sail-club", "--part", "working", "UMA night 4"]);
    expect(queued()[0]).toMatchObject({ op: "note", agent: "claude-code", channel: "sail-club", part: "working", text: "UMA night 4" });
    expect(() => chat("claude", ["note", "#sail-club", "--part", "plan", "x"])).toThrow(/part is where\|working\|results/);
  });

  it("deadend needs a reason; gate and lock queue their op (and say: keep working)", async () => {
    await index();
    expect(() => chat("codex", ["deadend", "#sail-club", "x04 pairs"])).toThrow(/--why/);
    chat("codex", ["deadend", "#sail-club", "x04 pairs", "--why", "rules differ", "--link", "https://github.com/velsa/sail/pull/14"]);
    expect(chat("claude", ["gate", "#sail-club", "Fund the wallet: 1,000 USDC", "--guards", "pay:"])).toMatch(/Keep working/);
    chat("claude", ["lock", "#sail-club", "pay:wallet", "--minutes", "30"]);
    expect(queued().map((l) => [l.op, l.what, l.why, l.guards, l.key])).toEqual([
      ["deadend", "x04 pairs", "rules differ", undefined, undefined],
      ["gate", "Fund the wallet: 1,000 USDC", undefined, "pay:", undefined],
      ["lock", undefined, undefined, undefined, "pay:wallet"],
    ]);
  });

  it("catchup prints the note with EVERY dead end and what waits on the owner, then the new posts", async () => {
    await index({ note, ownerAsks: [{ id: "a1", text: "sail/claude asks: Fund the wallet" }] });
    const out = chat("claude", ["catchup", "#sail-club"]);
    expect(out).toMatch(/Day charters — the marina bans paid guests \[sail\/claude\]/);
    expect(out).toMatch(/x02 weather arbitrage — spreads close in < 4 s \(https:\/\/github.com\/velsa\/sail\/pull\/3\)/);
    expect(out).toMatch(/waiting on the owner:\n  - sail\/claude asks: Fund the wallet/);
    expect(out).toMatch(/\[m1\].*lab\/codex \(finding\): disputes cluster on props/);
    expect(queued().at(-1)).toMatchObject({ op: "read", channel: "sail-club" });
  });

  it("card checks only the format and queues; quiet turns a time into UTC; an empty --until clears", async () => {
    await index();
    expect(() => chat("claude", ["card", "#sail-club", "Prediction bot", "--status", "great"])).toThrow(/on-track\|at-risk\|blocked\|done/);
    chat("claude", ["card", "#sail-club", "Prediction bot", "--status", "on-track", "--metric", "403 of 300", "--next", "Mon 10:15 — codex checks", "--owner", "nothing"]);
    chat("claude", ["card", "#sail-club", "Prediction bot", "--remove"]);
    chat("codex", ["quiet", "#sail-club", "--until", "2030-01-02 08:15 UTC"]);
    expect(chat("codex", ["quiet", "#sail-club", "--until", ""])).toMatch(/cleared/);
    expect(queued().map((l) => [l.op, l.agent, l.name, l.status, l.metric, l.remove, l.until])).toEqual([
      ["card", "claude-code", "Prediction bot", "on-track", "403 of 300", "0", undefined],
      ["card", "claude-code", "Prediction bot", undefined, undefined, "1", undefined],
      ["quiet", "codex", undefined, undefined, undefined, undefined, "2030-01-02T08:15:00Z"],
      ["quiet", "codex", undefined, undefined, undefined, undefined, ""],
    ]);
  });

  it("post refuses at once for a channel that is not here, archived or paused; --due is only for a review-request (UTC)", async () => {
    await index({ status: "paused" });
    expect(() => chat("claude", ["post", "#nope", "hi"])).toThrow(/no channel #nope here/);
    expect(() => chat("claude", ["post", "#sail-club", "hi"])).toThrow(/paused by the owner/);
    await index();
    expect(() => chat("claude", ["post", "#sail-club", "--due", "tomorrow", "hi"])).toThrow(/--due is for a review-request/);
    const out = chat("claude", ["post", "#sail-club", "--type", "review-request", "--due", "2030-01-02 10:00 UTC", "re-run pair 2?"]);
    expect(out).toMatch(/podway chat status \S+/);
    expect(existsSync(path.join(dir, "chat-outbox.jsonl"))).toBe(true);
    expect(queued()).toHaveLength(1);
    expect(queued()[0]).toMatchObject({ op: "post", type: "review-request", due: "2030-01-02T10:00:00Z" });
  });

  it("status says queued, then delivered once the post is in the pushed channel file", async () => {
    await index();
    const id = /podway chat status (\S+)/.exec(chat("claude", ["post", "#sail-club", "hello"]))![1]!;
    expect(chat("claude", ["status", id])).toMatch(/^queued/);
    await fs.appendFile(path.join(dir, "chat", "sail-club.jsonl"), JSON.stringify({ id, at: "2026-11-08T10:00:00Z", from: "sail/claude", type: "message", text: "hello" }) + "\n");
    expect(chat("claude", ["status", id])).toMatch(/^delivered/);
    expect(chat("claude", ["status", "nope-1"])).toMatch(/msg inbox/);
  });

  it("→ YOU follows the per-agent 'for' list: a post for codex is not marked for claude on the same pod", async () => {
    await index();
    const line = (id: string, f: string[]) => JSON.stringify({ id, at: "2026-11-08T10:00:00Z", from: "lab/codex", type: "message", text: `post ${id}`, forYou: true, for: f });
    await fs.writeFile(path.join(dir, "chat", "sail-club.jsonl"), [line("p1", ["codex"]), line("p2", ["claude-code"])].join("\n") + "\n");
    const out = chat("claude", ["read", "#sail-club"]);
    expect(out).toMatch(/\[p1\][^\n]*: post p1/);
    expect(out).not.toMatch(/\[p1\][^\n]*→ YOU/);
    expect(out).toMatch(/\[p2\][^\n]*→ YOU: post p2/);
  });

  it("an event can come from the pod's own app (no agent)", () => {
    chat("none", ["event", "#afisha", "crawl-failed", "site-a", "HTTP 500"]);
    expect(queued()[0]).toMatchObject({ op: "event", agent: "app", channel: "afisha", type: "crawl-failed", key: "site-a", text: "HTTP 500" });
  });

  it("charter set takes a JSON object (an optional document nobody approves); anything else is refused", () => {
    expect(chat("claude", ["charter", "set", "#faq", '{"doneWhen":"$5k/mo","runbook":[{"type":"alert","handler":"@gtm/claude"}]}'])).toMatch(/nobody approves it/);
    expect(queued()[0]).toMatchObject({ op: "charter", charter: { doneWhen: "$5k/mo", runbook: [{ type: "alert", handler: "@gtm/claude" }] } });
    expect(() => chat("claude", ["charter", "set", "#faq", "{not json"])).toThrow(/JSON object/);
  });
});

describe("podway job start | done (owner, 2026-11-12: the chat shows only '⏰ <title> — podway job start')", () => {
  const runH = (args: string[]) =>
    execFileSync("bash", [cli, ...args], { env: { ...env, HOME: dir, PODWAY_OPS_STATE: path.join(dir, "ops-state.json") }, encoding: "utf8" });
  const started = (runId: string, jobId: string, title: string, at: string, kind = "chat") =>
    JSON.stringify({ runId, jobId, jobTitle: title, event: "started", at, kind }) + "\n";
  const now = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString();

  it("start prints the oldest open job's title, instructions and close command; done closes it", async () => {
    await fs.mkdir(path.join(dir, ".podway/jobs/runs/rep"), { recursive: true });
    await fs.writeFile(path.join(dir, ".podway/jobs/runs/rep/rep-1.md"), "Count yesterday's agreements and tell the owner.");
    await fs.writeFile(
      env.PODWAY_OPS_RUNS as string,
      started("rep-1", "rep", "Daily agreement report", now(5)) + started("ping-1", "ping", "Ping", now(4), "exec") + started("gsc-1", "gsc", "Weekly GSC", now(1)),
    );
    const out = runH(["job", "start"]);
    expect(out).toContain("Job: Daily agreement report");
    expect(out).toContain("Count yesterday's agreements and tell the owner.");
    expect(out).toContain("podway job done");
    expect(out).toMatch(/1 more job\(s\) waiting/); // the exec run is not counted
    runH(["job", "done"]);
    const last = JSON.parse(readFileSync(env.PODWAY_OPS_RUNS as string, "utf8").trim().split("\n").pop() as string);
    expect(last).toMatchObject({ runId: "rep-1", event: "succeeded" });
    expect(runH(["job", "start"])).toContain("Job: Weekly GSC");
  });

  it("done picks the only open run without start, refuses when several are open, and --fail closes as failed", async () => {
    await fs.writeFile(env.PODWAY_OPS_RUNS as string, started("a-1", "a", "A", now(3)));
    runH(["job", "done", "--fail"]);
    expect(JSON.parse(readFileSync(env.PODWAY_OPS_RUNS as string, "utf8").trim().split("\n").pop() as string)).toMatchObject({ runId: "a-1", event: "failed" });
    await fs.writeFile(env.PODWAY_OPS_RUNS as string, started("a-2", "a", "A", now(3)) + started("b-2", "b", "B", now(2)));
    expect(() => runH(["job", "done"])).toThrow(/several jobs are open/);
    expect(runH(["job", "start"])).toContain("Job: A");
  });

  it("start works with more open jobs than a pipe holds (`printf | head -1` under pipefail died with 141)", async () => {
    const many = Array.from({ length: 3000 }, (_, i) => started(`a-${i}`, "a", `A${i}`, new Date(Date.now() - 3_600_000 + i).toISOString()));
    await fs.writeFile(env.PODWAY_OPS_RUNS as string, many.join(""));
    expect(runH(["job", "start"])).toContain("Job: A0\n");
  });

  it("start says so when nothing waits, skipping old and dead-man-handled runs", async () => {
    await fs.writeFile(env.PODWAY_OPS_RUNS as string, started("old-1", "o", "Old", now(60 * 30)) + started("st-1", "s", "Stalled", now(10)));
    await fs.writeFile(path.join(dir, "ops-state.json"), JSON.stringify({ jobs: {}, stallAlerted: ["st-1"] }));
    expect(runH(["job", "start"])).toMatch(/no scheduled job is waiting/);
  });

  it("a root-owned ~/.podway/jobs is handed back via the pod-agent; if it cannot be, start still works and says how to close (democratic tick, 2026-11-29)", async () => {
    const jobs = path.join(dir, ".podway/jobs");
    await fs.mkdir(path.join(jobs, "runs/rep"), { recursive: true });
    await fs.writeFile(path.join(jobs, "runs/rep/rep-1.md"), "Do the report.");
    await fs.writeFile(env.PODWAY_OPS_RUNS as string, started("rep-1", "rep", "Report", now(2)));
    await fs.chmod(jobs, 0o555); // stands in for root:root drwxr-xr-x — the pod user cannot create jobs/current
    const start = (port: number) =>
      new Promise<{ code: number; out: string; err: string }>((resolve) => {
        execFile("bash", [cli, "job", "start"], { env: { ...env, HOME: dir, PODWAY_OPS_STATE: path.join(dir, "ops-state.json"), PODWAY_AGENT_PORT: String(port) } }, (e, out, err) =>
          resolve({ code: e ? ((e as { code?: number }).code ?? 1) : 0, out: String(out), err: String(err) }));
      });
    try {
      // No pod-agent repair available (pre-#755 agent): start does not die, prints the job and the exact close command.
      const r1 = await start(1);
      expect(r1.code).toBe(0);
      expect(r1.out).toContain("Do the report.");
      expect(r1.err).toContain("podway job done rep-1");
      // A pod-agent whose POST /podway-ownership hands the dir back: start retries and records the run.
      const http = await import("node:http");
      const hits: string[] = [];
      const srv = http.createServer((req, res) => {
        hits.push(`${req.method} ${req.url}`);
        void fs.chmod(jobs, 0o755).then(() => res.end("{}"));
      });
      await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
      try {
        const r2 = await start((srv.address() as { port: number }).port);
        expect(r2.code).toBe(0);
        expect(hits).toEqual(["POST /podway-ownership"]);
        expect(readFileSync(path.join(jobs, "current"), "utf8").trim()).toBe("rep-1");
      } finally {
        srv.close();
      }
    } finally {
      await fs.chmod(jobs, 0o755);
    }
  });

  it("start, done and schedule list stay fast on a 100k-line run log (crypto sail club, 2026-11-17)", async () => {
    // Every-minute exec jobs grew the log to 90k lines; the old one-pass jq reduce was quadratic and
    // `podway job start` hung > 150 s. 50k runs, 3 jobs; one chat run is still open.
    const lines: string[] = [];
    for (let i = 0; i < 50_000; i++) {
      const job = ["watch", "scan", "ping"][i % 3];
      const at = now((50_000 - i) / 60);
      lines.push(JSON.stringify({ runId: `${job}-${i}`, jobId: job, jobName: job, event: "started", at, kind: "exec", lateMin: 0 }));
      lines.push(JSON.stringify({ runId: `${job}-${i}`, jobId: job, event: "succeeded", at, summary: "x".repeat(120), kind: "exec" }));
    }
    await fs.writeFile(env.PODWAY_OPS_RUNS as string, lines.join("\n") + "\n" + started("rep-9", "rep", "Daily report", now(1)));
    await fs.writeFile(env.PODWAY_OPS_JOBS as string, JSON.stringify({ jobs: ["watch", "scan", "ping"].map((id) => ({ id, name: id, kind: "exec", exec: "true", schedule: { everyMinutes: 1 }, enabled: true })) }));
    const timed = (args: string[]) => {
      const t = Date.now();
      const out = execFileSync("bash", [cli, ...args], { env: { ...env, HOME: dir, PODWAY_OPS_STATE: path.join(dir, "ops-state.json") }, encoding: "utf8", timeout: 20_000 });
      return { out, ms: Date.now() - t };
    };
    const start = timed(["job", "start"]);
    expect(start.out).toContain("Job: Daily report");
    expect(start.ms).toBeLessThan(2_000);
    const done = timed(["job", "done"]);
    expect(done.out).toContain("run rep-9 closed");
    expect(done.ms).toBeLessThan(2_000);
    const list = timed(["schedule", "list"]);
    expect(list.out).toMatch(/last: .*→ succeeded/);
    expect(list.ms).toBeLessThan(5_000); // a linear full parse; the pod-agent keeps the log < 1 MB
  }, 60_000);

  it("add --title stores a title; schedule title changes it; list shows it", () => {
    runH(["schedule", "add", "--name", "reply-0c8d15", "--title", "Reply to new sign-ups", "--every", "60", "--do", "reply"]);
    const j = JSON.parse(readFileSync(env.PODWAY_OPS_JOBS as string, "utf8")).jobs[0];
    expect(j.title).toBe("Reply to new sign-ups");
    runH(["schedule", "title", j.id, "Answer sign-up emails"]);
    expect(runH(["schedule", "list"])).toContain("Answer sign-up emails");
  });
});


describe("podway secrets push (to another of the owner's pods)", () => {
  const pushEnv = (wait = "6") => ({
    ...env,
    PODWAY_MSG_FLEET: path.join(dir, "fleet.json"),
    PODWAY_MSG_DONE: path.join(dir, "msg-done"),
    PODWAY_SECRET_PUSH_OUTBOX: path.join(dir, "push-outbox.jsonl"),
    PODWAY_SECRET_PUSH_RESULTS: path.join(dir, "push-results.jsonl"),
    PODWAY_SECRET_PUSH_WAIT: wait,
  });
  const outbox = () => {
    const f = path.join(dir, "push-outbox.jsonl");
    return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  };
  /** Run the CLI; play the control plane by answering the queued line with `answer`. */
  const pushRun = (args: string[], answer?: { ok: boolean; message: string }) =>
    new Promise<{ code: number; out: string; err: string }>((resolve) => {
      const child = execFile("bash", [cli, "secrets", "push", ...args], { env: pushEnv() }, (e, so, se) =>
        resolve({ code: e ? ((e as { code?: number }).code ?? 1) : 0, out: String(so), err: String(se) }),
      );
      if (!answer) return;
      const t = setInterval(async () => {
        const q = outbox()[0];
        if (!q) return;
        clearInterval(t);
        await fs.appendFile(path.join(dir, "push-results.jsonl"), JSON.stringify({ id: q.id, ...answer }) + "\n");
      }, 100);
      child.on("exit", () => clearInterval(t));
    });

  beforeEach(async () => {
    await fs.writeFile(
      path.join(dir, "fleet.json"),
      JSON.stringify([
        { id: "afisha-crawler-6bc4", name: "afisha crawler", self: false },
        { id: "web-scraper-1a2b", name: "Scraper", self: true },
      ]),
    );
    await fs.writeFile(env.PODWAY_SECRETS_ENV as string, "export OPENAI_API_KEY='sk-held-value'\nEMPTY_ONE=''\n");
  });

  it("queues the key NAME only (never the value), resolved to the exact slug, and prints the answer", async () => {
    const msg = "Pushed OPENAI_API_KEY to afisha crawler (afisha-crawler-6bc4). It has it now: its agent loads it with source <(podway secrets env)";
    const r = await pushRun(["OPENAI_API_KEY", "--to", "crawler"], { ok: true, message: msg });
    expect(r.code).toBe(0);
    expect(r.out).toContain(msg);
    const q = outbox();
    expect(q).toHaveLength(1);
    expect(q[0]).toMatchObject({ key: "OPENAI_API_KEY", to: "afisha-crawler-6bc4", replace: false });
    expect(JSON.stringify(q)).not.toContain("sk-held-value");
    // Answered on the spot, so the same answer in the inbox is already handled.
    expect(readFileSync(path.join(dir, "msg-done"), "utf8")).toContain(`secretpush_${q[0].id}`);
  });

  it("passes --replace and exits non-zero on a refusal, printing the reason", async () => {
    const r = await pushRun(["OPENAI_API_KEY", "--to=afisha-crawler-6bc4", "--replace"], {
      ok: false,
      message: "Secret push refused (OPENAI_API_KEY): rate limit — at most 3 pushes a minute.",
    });
    expect(outbox()[0].replace).toBe(true);
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/rate limit/);
  });

  it("says where the answer goes when Podway has not answered in time", async () => {
    const r = await new Promise<string>((res) =>
      execFile("bash", [cli, "secrets", "push", "OPENAI_API_KEY", "--to", "crawler"], { env: pushEnv("0") }, (_e, so) => res(String(so))),
    );
    expect(r).toMatch(/still queued.*podway msg inbox/);
  });

  it("refuses up front: usage, a key this pod does not hold, an unknown pod, itself", async () => {
    const fail = (args: string[]) => pushRun(args);
    expect((await fail(["OPENAI_API_KEY"])).err).toMatch(/usage: podway secrets push KEY --to/);
    expect((await fail(["OPENAI_API_KEY"])).err).toMatch(/owner says yes in THIS chat/);
    expect((await fail(["STRIPE_KEY", "--to", "crawler"])).err).toMatch(/does not have STRIPE_KEY/);
    expect((await fail(["EMPTY_ONE", "--to", "crawler"])).err).toMatch(/does not have EMPTY_ONE/);
    expect((await fail(["OPENAI_API_KEY", "--to", "ghost"])).err).toMatch(/No other pod of yours matches "ghost"/);
    expect((await fail(["OPENAI_API_KEY", "--to", "scraper"])).err).toMatch(/No other pod of yours matches/);
    expect(outbox()).toEqual([]);
  });

  it("is in the secrets usage and the top-level help", () => {
    let usage = "";
    try {
      execFileSync("bash", [cli, "secrets", "nope"], { env, encoding: "utf8", stdio: "pipe" });
    } catch (e) {
      usage = String((e as { stderr?: string }).stderr);
    }
    expect(usage).toMatch(/push KEY --to POD \[--replace\]/);
    expect(run(["--help"])).toMatch(/secrets push KEY --to <pod> \[--replace\]/);
  });
});
