import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  bootCommandForAgent,
  loginCommandFor,
  claudeBinPath,
  headlessCommandForAgent,
  loginCommandFor,
  kickoffCommandForAgent,
  credentialsPathForAgent,
  sanitizeSessionName,
  KICKOFF_PATH,
  DEFAULT_PERMISSION_MODE,
  RESERVED_ANTHROPIC_KEY,
  RESERVED_OPENAI_KEY,
  RESERVED_CLAUDE_OAUTH_TOKEN,
  normalizeAgentAuth,
  podNameFromSpec,
} from "../src/boot.js";

/** The commands run inside tmux via bash — they must PARSE, not just contain
 * the right substrings (an apostrophe in the kickoff trigger once broke the
 * single-quote wrapper and every pod booted straight to "[exited]"). */
function expectValidShell(cmd: string): void {
  expect(() => execFileSync("bash", ["-nc", cmd])).not.toThrow();
}

describe("boot commands", () => {
  it("every generated command is valid shell (regression: quoting)", () => {
    for (const agent of ["claude-code", "codex"]) {
      expectValidShell(bootCommandForAgent(agent));
      expectValidShell(kickoffCommandForAgent(agent));
      expectValidShell(bootCommandForAgent(agent, "bypassPermissions"));
      expectValidShell(kickoffCommandForAgent(agent, "bypassPermissions"));
    }
  });

  it("claude launches prompt-free — the GREETER owns remote control + the trigger", () => {
    const claude = bootCommandForAgent("claude-code");
    // No launch flag, no shell send-keys, no positional prompt: remote control
    // + the kickoff trigger moved to the pod-agent greeter (greeter.ts), which
    // waits for real readiness and verifies every submit.
    expect(claude).not.toContain("--remote-control");
    expect(claude).not.toContain("send-keys");
    expect(claude).not.toContain(`"Time to get started."`);
    expect(claude).toContain(`--append-system-prompt-file ${KICKOFF_PATH}`);
    expect(claude).not.toContain(`claude "$(cat ${KICKOFF_PATH})"`); // that's codex's form
    // codex still carries the kickoff as a positional (no hidden-prompt flag exists);
    // the substance lives in AGENTS.md.
    expect(kickoffCommandForAgent("codex")).toContain(`"$(cat ${KICKOFF_PATH})"`);
  });

  it("claude --continue self-heals to a fresh session on fast-fail (no crash-loop)", () => {
    // A stale/foreign transcript makes `--continue` exit fast → without the fallback the pod
    // crash-loops to a dead shell (live 2026-08-20). The __cl wrapper retries fresh once.
    const claude = bootCommandForAgent("claude-code");
    expect(claude).toContain("__cl()");
    expect(claude).toContain("could not resume; starting a fresh session");
    // codex has its OWN resume path (`resume --last` with a file-test guard); no __cl wrapper.
    expect(bootCommandForAgent("codex")).not.toContain("__cl()");
  });

  it("sanitizeSessionName strips single quotes/newlines and caps length", () => {
    expect(sanitizeSessionName("bob's pod\nline")).toBe("bob s pod line");
    expect(sanitizeSessionName("")).toBe("podway pod");
    expect(sanitizeSessionName(undefined)).toBe("podway pod");
    expect(sanitizeSessionName("x".repeat(100)).length).toBe(60);
  });

  it("boot: unauthenticated claude runs the login flow", () => {
    const cmd = bootCommandForAgent("claude-code");
    expect(cmd).toContain("| head -1) /login");
    expect(cmd).toContain(credentialsPathForAgent("claude-code"));
  });

  it("claude launches with the app's ANTHROPIC_API_KEY stripped from its env", () => {
    // An env (e.g. doc-qa) injects ANTHROPIC_API_KEY for the built app; it must
    // not hijack the agent with the "use this API key?" prompt. Both /login and
    // the authed launch run under `env -u`.
    const boot = bootCommandForAgent("claude-code");
    expect(boot).toContain("env -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN $(command -v /usr/local/bin/claude /usr/bin/claude claude | head -1) /login");
    // The authed launch carries $C (the --continue switch, resolved at boot).
    expect(boot).toContain("env -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN $(command -v /usr/local/bin/claude /usr/bin/claude claude | head -1) $C --permission-mode");
    // codex strips its OWN app key (OPENAI_*), not the anthropic vars.
    const codexBoot = bootCommandForAgent("codex");
    expect(codexBoot).not.toContain("env -u ANTHROPIC_API_KEY");
    expect(codexBoot).toContain("env -u OPENAI_API_KEY");
  });

  // A cold restart (image update, crash) must come back with the conversation,
  // not an empty session — seen live 2026-07-17. `claude --continue` resumes the
  // most recent conversation for the cwd, but ERRORS when there is none, so it is
  // only passed when a transcript exists.
  it("resumes the prior conversation on a cold restart, and only when one exists", () => {
    for (const cmd of [bootCommandForAgent("claude-code"), kickoffCommandForAgent("claude-code")]) {
      // Derived from pwd (not hardcoded) — Claude stores transcripts per directory.
      expect(cmd).toContain('D="$HOME/.claude/projects/$(pwd | sed "s|/|-|g")"');
      expect(cmd).toContain('if ls "$D"/*.jsonl >/dev/null 2>&1; then C=--continue; else C=; fi');
      expect(cmd).toContain("| head -1) $C --permission-mode");
      // The whole command rides inside bash -lc '...' — expectValidShell (above)
      // already guards the quoting for every agent.
      expectValidShell(cmd);
    }
  });

  it("boot: authenticated branch drives the kickoff via system prompt (not a visible turn)", () => {
    const cmd = bootCommandForAgent("claude-code");
    expect(cmd).toContain(`--append-system-prompt-file ${KICKOFF_PATH}`);
    expect(cmd).toContain(`--permission-mode ${DEFAULT_PERMISSION_MODE}`);
    expect(cmd).toContain(`[ -s ${KICKOFF_PATH} ]`);
    // the kickoff file content must NOT be inlined as the user message
    expect(cmd).not.toContain(`claude "$(cat ${KICKOFF_PATH})"`);
  });

  it("kickoff command always runs the agent (used post-login by the respawn)", () => {
    const cmd = kickoffCommandForAgent("claude-code");
    expect(cmd).not.toContain("/login");
    expect(cmd).toContain(`--append-system-prompt-file ${KICKOFF_PATH}`);
    expect(cmd).toContain("exec bash");
  });

  it("claude bypassPermissions uses --dangerously-skip-permissions, NOT the gated --permission-mode", () => {
    // `--permission-mode bypassPermissions` shows an interactive accept gate on every
    // launch that seeding bypassPermissionsModeAccepted does NOT suppress — the pod
    // got stuck at it (wasteful-lamprey-d109, 2026-07-25). The flag enters the same
    // mode with no gate.
    for (const cmd of [
      kickoffCommandForAgent("claude-code", "bypassPermissions"),
      bootCommandForAgent("claude-code", "bypassPermissions"),
    ]) {
      expect(cmd).toContain("--dangerously-skip-permissions");
      expect(cmd).not.toContain("--permission-mode bypassPermissions");
    }
    // A non-bypass mode still uses the normal flag (no accidental over-bypass).
    expect(kickoffCommandForAgent("claude-code", "acceptEdits")).toContain(
      "--permission-mode acceptEdits",
    );
  });

  it("codex starts from the image's binary, never a stale ~/.npm-global copy first on PATH", () => {
    // test:2 (2026-11-04): an old `npm i -g @openai/codex` (0.149) in ~/.npm-global/bin — first on
    // PATH — hid the image's 0.166, so the agent ran a retired default model and answered nothing.
    const fake = mkdtempSync(path.join(os.tmpdir(), "stale-codex-"));
    writeFileSync(path.join(fake, "codex"), "#!/bin/sh\necho STALE\n", { mode: 0o755 });
    const image = ["/usr/local/bin/codex", "/usr/bin/codex"].find((p) => existsSync(p)) ?? path.join(fake, "codex");
    for (const cmd of [
      bootCommandForAgent("codex"),
      bootCommandForAgent("codex", DEFAULT_PERMISSION_MODE, "api-key"),
      kickoffCommandForAgent("codex"),
      headlessCommandForAgent("codex"),
      loginCommandFor("codex"),
    ]) {
      expect(cmd).toContain("/usr/local/bin/codex /usr/bin/codex codex");
      expect(cmd).not.toMatch(/(^|[;&|(' ])codex (resume|exec|login|-)/); // no bare PATH lookup
    }
    // The resolver itself, on a PATH where the stale copy comes first:
    const got = execFileSync("bash", ["-c", 'printf %s "$(command -v /usr/local/bin/codex /usr/bin/codex codex | head -1)"'], {
      env: { PATH: `${fake}:/usr/bin:/bin` }, encoding: "utf8",
    });
    expect(got).toBe(image);
  });

  it("claude starts from the image's binary, never a stale ~/.npm-global copy first on PATH", () => {
    // Same trap as codex (test:2, 2026-11-04): ~/.npm-global/bin is first on PATH.
    for (const cmd of [
      bootCommandForAgent("claude-code"),
      bootCommandForAgent("claude-code", DEFAULT_PERMISSION_MODE, "api-key"),
      bootCommandForAgent("claude-code", DEFAULT_PERMISSION_MODE, "setup-token"),
      kickoffCommandForAgent("claude-code"),
      headlessCommandForAgent("claude-code"),
      headlessCommandForAgent("claude-code", DEFAULT_PERMISSION_MODE, "setup-token"),
      loginCommandFor("claude-code"),
    ]) {
      expect(cmd).toContain("/usr/local/bin/claude /usr/bin/claude claude | head -1)");
      expect(cmd).not.toMatch(/(^|[;&|(' ])claude (-|\/|"|\$)/); // no bare PATH lookup
    }
    // A direct spawn (remote sign-in) resolves the same way, in JS.
    expect(claudeBinPath()).toBe(["/usr/local/bin/claude", "/usr/bin/claude"].find((p) => existsSync(p)) ?? "claude"); // PODWAY_CLAUDE_BIN unset here
  });

  it("codex agents get codex commands and codex credentials", () => {
    // Browser login by default (owner, 2026-11-10): no browser on the pod, ended after 15 min; the owner
    // pastes the failed page's address back (/agent/input → codex-callback). Device code is the fallback.
    expect(bootCommandForAgent("codex")).toContain("BROWSER=true timeout --foreground 900 ");
    expect(bootCommandForAgent("codex")).toContain('CODEX_HOME="$D" BROWSER=true'); // a scratch home, never the live one
    expect(loginCommandFor("codex", "device")).toContain(" login --device-auth");
    expect(credentialsPathForAgent("codex")).toContain(".codex/auth.json");
    expect(kickoffCommandForAgent("codex")).toContain(`"$(cat ${KICKOFF_PATH})"`);
  });

  it("codex never opens an interactive UPDATE gate on a pod", () => {
    // codex greets with "Update available! … Press enter to continue" and WAITS.
    // Nobody is at the keyboard on a pod, so the agent never starts and remote
    // control never comes up — the pod looks alive and does nothing (live find,
    // cheerful-donkey-6bc4, 2026-07-29).
    for (const cmd of [bootCommandForAgent("codex"), kickoffCommandForAgent("codex")]) {
      expect(cmd).toContain("check_for_update_on_startup=false");
    }
  });

  it("codex RESUMES its prior session on restart, and only starts fresh when there is none", () => {
    // Every restart used to start a brand-new codex session and re-run the kickoff:
    // the pod came back with no memory of its work, and the owner's Codex app filled
    // with identical sessions — one per restart (12 on one pod, verified in its
    // state DB, 2026-07-29). Claude already resumed; codex now does too.
    const boot = bootCommandForAgent("codex");
    expect(boot).toContain("resume --last");
    // The choice is made by TESTING FOR A SESSION, not by running resume and
    // reading its exit code: that guesswork meant any resume failure fell through
    // to a FRESH session + kickoff, which is how one pod reached 14 identical
    // sessions titled by the kickoff prompt.
    expect(boot).toContain(".codex/sessions");
    expect(boot.indexOf("resume --last")).toBeLessThan(boot.indexOf(KICKOFF_PATH));
    // and the fresh-start fallback survives
    expect(boot).toContain(`"$(cat ${KICKOFF_PATH})"`);
  });

  it("codex runs unattended — no approval prompt can strand it", () => {
    // A pod has NOBODY at the keyboard, so any interactive approval is a permanent stall,
    // not a safety net: watched live 2026-08-09, a codex pod woke on an agent message,
    // composed the reply, then sat forever on "Would you like to run `podway msg reply`?
    // 1. Yes". Held at `on-request` until AGENTS.md literacy was VERIFIED to load in an
    // authed session (it now is — the agent recites the confirm-before-outbound rule from
    // memory), so the rule that actually governs outbound actions is in context.
    for (const mode of ["bypassPermissions", "acceptEdits"]) {
      const cmd = kickoffCommandForAgent("codex", mode);
      expect(cmd).toContain("--dangerously-bypass-approvals-and-sandbox");
      // `never` would remove the prompt but ALSO escalation, so legitimate work outside
      // ~/work would silently fail instead of asking — a different way to strand a pod.
      expect(cmd).not.toContain("--ask-for-approval on-request");
      expect(cmd).not.toContain("--sandbox workspace-write");
    }
  });

  describe("api-key mode (BYO key, no /login)", () => {
    it("every api-key command is valid shell", () => {
      for (const agent of ["claude-code", "codex"]) {
        expectValidShell(bootCommandForAgent(agent, DEFAULT_PERMISSION_MODE, "api-key"));
        expectValidShell(kickoffCommandForAgent(agent, DEFAULT_PERMISSION_MODE, "api-key"));
      }
    });

    it("claude runs ON the BYO key (set for the process) and NEVER logs in", () => {
      const boot = bootCommandForAgent("claude-code", DEFAULT_PERMISSION_MODE, "api-key");
      // Sets the real key from the reserved secret, for this process only…
      expect(boot).toContain(`env ANTHROPIC_API_KEY="$${RESERVED_ANTHROPIC_KEY}" $(command -v /usr/local/bin/claude /usr/bin/claude claude | head -1)`);
      // …and does NOT strip it (the subscription behavior) or run /login.
      expect(boot).not.toContain("env -u ANTHROPIC_API_KEY");
      expect(boot).not.toContain("/login");
      expect(boot).not.toContain(credentialsPathForAgent("claude-code"));
      // Still resumes + carries the kickoff.
      expect(boot).toContain("C=--continue");
      expect(boot).toContain(`--append-system-prompt-file ${KICKOFF_PATH}`);
    });

    it("codex runs on the BYO OPENAI key and never device-logs-in", () => {
      const boot = bootCommandForAgent("codex", DEFAULT_PERMISSION_MODE, "api-key");
      expect(boot).toContain(`env OPENAI_API_KEY="$${RESERVED_OPENAI_KEY}" $(command -v /usr/local/bin/codex`);
      expect(boot).not.toContain("env -u OPENAI_API_KEY");
      expect(boot).not.toContain("login --device-auth");
      expect(boot).toContain("resume --last"); // resume still works
    });

    it("subscription mode is unchanged (the default)", () => {
      const boot = bootCommandForAgent("claude-code");
      expect(boot).toContain("env -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN $(command -v /usr/local/bin/claude /usr/bin/claude claude | head -1)");
      expect(boot).toContain("| head -1) /login");
      expect(boot).not.toContain(RESERVED_ANTHROPIC_KEY);
    });
  });

  describe("podNameFromSpec — the fresh display name a rename writes", () => {
    it("returns the trimmed podName when present", () => {
      expect(podNameFromSpec('{"podName":"test:1","slug":"christian-dormouse"}')).toBe("test:1");
      expect(podNameFromSpec('{"podName":"  podway first10  "}')).toBe("podway first10");
    });
    it("returns null for a blank, missing, or non-string podName", () => {
      expect(podNameFromSpec('{"podName":""}')).toBeNull();
      expect(podNameFromSpec('{"podName":"   "}')).toBeNull();
      expect(podNameFromSpec('{"slug":"x"}')).toBeNull();
      expect(podNameFromSpec('{"podName":123}')).toBeNull();
    });
    it("returns null (never throws) on unparseable JSON", () => {
      expect(podNameFromSpec("not json")).toBeNull();
      expect(podNameFromSpec("")).toBeNull();
    });
  });

  describe("setup-token mode (1-year OAuth token, no /login)", () => {
    // The regression that stranded test:2: readAgentAuth only recognized "api-key", so a
    // setup-token spec collapsed to "subscription" and the pod booted into `claude /login`,
    // sitting at a sign-in screen while its valid token went unused (2026-08-30).
    it("normalizeAgentAuth keeps setup-token (and api-key); everything else → subscription", () => {
      expect(normalizeAgentAuth("setup-token")).toBe("setup-token");
      expect(normalizeAgentAuth("api-key")).toBe("api-key");
      expect(normalizeAgentAuth("subscription")).toBe("subscription");
      expect(normalizeAgentAuth("nonsense")).toBe("subscription");
      expect(normalizeAgentAuth(undefined)).toBe("subscription");
      expect(normalizeAgentAuth(null)).toBe("subscription");
    });

    it("every setup-token command is valid shell", () => {
      expectValidShell(bootCommandForAgent("claude-code", DEFAULT_PERMISSION_MODE, "setup-token"));
      expectValidShell(kickoffCommandForAgent("claude-code", DEFAULT_PERMISSION_MODE, "setup-token"));
    });

    it("claude runs ON the 1-year OAuth token and NEVER logs in or gates on a creds file", () => {
      const boot = bootCommandForAgent("claude-code", DEFAULT_PERMISSION_MODE, "setup-token");
      expect(boot).toContain(`env CLAUDE_CODE_OAUTH_TOKEN="$${RESERVED_CLAUDE_OAUTH_TOKEN}" $(command -v /usr/local/bin/claude /usr/bin/claude claude | head -1)`);
      expect(boot).not.toContain("/login");
      // The subscription greeter gates on the creds file (`if [ -f …credentials.json ]`); a
      // setup-token pod must NOT — that gate is exactly what dropped it into /login.
      expect(boot).not.toContain(credentialsPathForAgent("claude-code"));
    });
  });

  it("agent launch does not wait for a setup that failed, and still waits for a running one", () => {
    const cmd = kickoffCommandForAgent("claude-code");
    const wait = cmd.slice(cmd.indexOf("if [ -f ~/.podway-setup-running ]"), cmd.indexOf("done; fi") + "done; fi".length);
    const home = mkdtempSync(path.join(os.tmpdir(), "pa-wait-"));
    // `sleep` ends the loop at once with a trace, so "waits" is observable without waiting.
    const run = () => execFileSync("bash", ["-c", `sleep() { echo WAITED; exit 0; }; ${wait}`], { env: { ...process.env, HOME: home }, encoding: "utf8" });
    writeFileSync(path.join(home, ".podway-setup-running"), "");
    expect(run()).toContain("WAITED");
    writeFileSync(path.join(home, ".podway-setup-failed"), "");
    expect(run()).toBe("");
  });

  it("agent launch waits for env setup to finish (never opens a half-copied ~/work)", () => {
    // Both the pre-authed boot and the post-login respawn gate on the marker so
    // the agent can't start while init.sh is still copying the prebuilt template.
    for (const cmd of [bootCommandForAgent("claude-code"), kickoffCommandForAgent("claude-code")]) {
      expect(cmd).toContain("~/.podway-setup-running");
      expect(cmd).toContain("~/.podway-setup-done");
    }
    // The login flow itself must NOT block on setup — setup runs in parallel with
    // the user typing credentials; the post-login respawn is what waits.
    const boot = bootCommandForAgent("claude-code");
    const loginIdx = boot.indexOf("| head -1) /login");
    const waitIdx = boot.indexOf("~/.podway-setup-running");
    expect(loginIdx).toBeGreaterThan(waitIdx); // wait is in the authed branch, before login branch
  });
});
