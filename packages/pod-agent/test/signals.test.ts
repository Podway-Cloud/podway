import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseWindowList, targetForWindows, linksFromPaneText, reconnectLanded, credentialPlan, isCompleteAuthUrl } from "../src/signals.js";

describe("reconnectLanded — a reconnect landed only when the hard expiry moved forward", () => {
  const now = Date.now();
  const DAY = 24 * 60 * 60 * 1000;

  it("a fresh ~30d login over an expiring ~6d one HAS landed", () => {
    expect(reconnectLanded(now + 6 * DAY, now + 30 * DAY)).toBe(true);
  });

  it("a routine access-token refresh (same hard expiry) has NOT landed — the mtime-bump false positive", () => {
    // This is the exact bug: the file was rewritten (mtime bumped) but refreshTokenExpiresAt did not move.
    expect(reconnectLanded(now + 6 * DAY, now + 6 * DAY)).toBe(false);
    // Even a tiny forward nudge under the margin does not count as a new login.
    expect(reconnectLanded(now + 6 * DAY, now + 6 * DAY + 60_000)).toBe(false);
  });

  it("no live credential yet = still in progress (never retire the window)", () => {
    expect(reconnectLanded(now + 6 * DAY, null)).toBe(false);
  });

  it("no PRIOR login (first sign-in) = any credential is the new one", () => {
    expect(reconnectLanded(null, now + 30 * DAY)).toBe(true);
  });
});

describe("parseWindowList (cheap-tabs)", () => {
  it("parses tmux list-windows output into sorted RawWindows", () => {
    // exactly the shape `tmux list-windows -F WINDOW_FORMAT` produced in Exp 1
    const out = "0\tclaude\t0\n2\tshell\t1\n1\tcodex\t0\n";
    expect(parseWindowList(out)).toEqual([
      { index: 0, name: "claude", active: false },
      { index: 1, name: "codex", active: false },
      { index: 2, name: "shell", active: true },
    ]);
  });

  it("marks the active window", () => {
    const ws = parseWindowList("0\tmain\t1\n");
    expect(ws).toHaveLength(1);
    expect(ws[0].active).toBe(true);
  });

  it("is empty-safe and drops blank/garbage lines", () => {
    expect(parseWindowList("")).toEqual([]);
    expect(parseWindowList("\n\n")).toEqual([]);
    expect(parseWindowList("notanumber\tx\t1\n0\tok\t0")).toEqual([
      { index: 0, name: "ok", active: false },
    ]);
  });

  it("tolerates an empty window name", () => {
    expect(parseWindowList("3\t\t0")).toEqual([{ index: 3, name: "", active: false }]);
  });
});

describe("targetForWindows (agent-window targeting)", () => {
  it("targets the lowest-index window — the agent's — regardless of which is active", () => {
    // user switched to the shell (index 2 active); the agent is still window 0
    const windows = parseWindowList("0\tclaude\t0\n1\tcodex\t0\n2\tshell\t1\n");
    expect(targetForWindows("main", windows)).toBe("main:0");
  });

  it("respects a non-zero base index", () => {
    expect(targetForWindows("main", parseWindowList("1\tclaude\t1\n2\tshell\t0"))).toBe("main:1");
  });

  it("falls back to the bare session when there are no windows (single-window boot)", () => {
    expect(targetForWindows("main", [])).toBe("main");
  });
});

import { codexActivityFromDisk } from "../src/signals.js";
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("codexActivityFromDisk (rollout-mtime activity)", () => {
  const seed = (ageMs: number | null): string => {
    const root = mkdtempSync(join(tmpdir(), "codex-sess-"));
    if (ageMs !== null) {
      const day = join(root, "2026", "08", "16");
      mkdirSync(day, { recursive: true });
      const f = join(day, "rollout-2026-08-16T10-00-00-abc.jsonl");
      writeFileSync(f, '{"type":"message"}\n');
      const when = (NOW - ageMs) / 1000;
      utimesSync(f, when, when); // set mtime to NOW - ageMs
    }
    return root;
  };
  const NOW = 1_760_000_000_000;

  it("fresh rollout (written seconds ago) → busy", () => {
    expect(codexActivityFromDisk(NOW, seed(5_000))).toBe("busy");
  });
  it("stale rollout (minutes ago) → idle", () => {
    expect(codexActivityFromDisk(NOW, seed(5 * 60_000))).toBe("idle");
  });
  it("no rollout at all → null (Codex present but hasn't run)", () => {
    expect(codexActivityFromDisk(NOW, seed(null))).toBeNull();
  });
})

import { lastAgentActivityMs } from "../src/signals.js";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("lastAgentActivityMs — honest 'last active' from transcript entries", () => {
  function claudeTranscript(root: string, name: string, lines: object[]): void {
    const dir = join(root, "proj");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  }

  it("returns ms since the NEWEST transcript entry (tool calls count), across files", () => {
    const root = mkdtempSync(join(tmpdir(), "pa-claude-"));
    const now = 1_000_000_000_000;
    // session A: last entry is a tool_result 5 min ago
    claudeTranscript(root, "a.jsonl", [
      { type: "user", timestamp: new Date(now - 3600_000).toISOString() },
      { type: "tool_result", timestamp: new Date(now - 300_000).toISOString() },
    ]);
    // session B (older): last entry 2h ago
    claudeTranscript(root, "b.jsonl", [
      { type: "assistant", timestamp: new Date(now - 2 * 3600_000).toISOString() },
    ]);
    const ms = lastAgentActivityMs(now, root, join(root, "no-codex"));
    expect(ms).toBe(300_000); // the 5-min-ago tool result is newest
  });

  it("returns null when there are no transcripts", () => {
    const root = mkdtempSync(join(tmpdir(), "pa-empty-"));
    expect(lastAgentActivityMs(Date.now(), join(root, "none"), join(root, "none2"))).toBeNull();
  });
});

import { SETUP_FAILED_PROGRESS, setupFailedOnDisk, setupProgressFromDisk } from "../src/signals.js";

describe("setupProgressFromDisk (add-deploy-progress reader)", () => {
  function seedHome(opts: {
    running?: boolean;
    done?: boolean;
    progressFile?: string;
    setupLog?: string;
  }): string {
    const home = mkdtempSync(join(tmpdir(), "pa-home-"));
    if (opts.running) writeFileSync(join(home, ".podway-setup-running"), "");
    if (opts.done) writeFileSync(join(home, ".podway-setup-done"), "");
    if (opts.progressFile !== undefined) writeFileSync(join(home, ".podway-progress"), opts.progressFile);
    if (opts.setupLog !== undefined) writeFileSync(join(home, ".podway-setup.log"), opts.setupLog);
    return home;
  }

  it("setup not started at all → null (no marker files)", () => {
    const home = seedHome({});
    expect(setupProgressFromDisk(home)).toBeNull();
  });

  it("running, marker present in ~/.podway-progress → that value", () => {
    const home = seedHome({ running: true, progressFile: "Pulling n8n…" });
    expect(setupProgressFromDisk(home)).toBe("Pulling n8n…");
  });

  it("running, only the setup log has a podway-progress line → the LAST one", () => {
    const home = seedHome({
      running: true,
      setupLog:
        "some other setup output\n" +
        "podway-progress: Pulling n8n…\n" +
        "docker: layer abc123 pulled\n" +
        "podway-progress: Starting the database…\n",
    });
    expect(setupProgressFromDisk(home)).toBe("Starting the database…");
  });

  it("~/.podway-progress wins over the log tail when both exist", () => {
    const home = seedHome({
      running: true,
      progressFile: "n8n is live",
      setupLog: "podway-progress: Pulling n8n…\n",
    });
    expect(setupProgressFromDisk(home)).toBe("n8n is live");
  });

  it("setup done → null even if a marker is still present", () => {
    const home = seedHome({ running: true, done: true, progressFile: "Pulling n8n…" });
    expect(setupProgressFromDisk(home)).toBeNull();
  });

  it("setup failed → says so instead of the stale last milestone; a later success clears it", () => {
    const home = seedHome({ running: true, progressFile: "ghost is live" });
    writeFileSync(join(home, ".podway-setup-failed"), "");
    expect(setupProgressFromDisk(home)).toBe(SETUP_FAILED_PROGRESS);
    expect(setupFailedOnDisk(home)).toBe("failed");
    writeFileSync(join(home, ".podway-setup-failed"), "app-answers\n");
    expect(setupFailedOnDisk(home)).toBe("app-answers");
    expect(setupProgressFromDisk(home)).toBeNull(); // the app runs; the health issue keeps the warning
    writeFileSync(join(home, ".podway-setup-done"), "");
    expect(setupProgressFromDisk(home)).toBeNull();
    expect(setupFailedOnDisk(home)).toBeNull();
  });

  it("setup running but no marker emitted at all → null (env opted out)", () => {
    const home = seedHome({ running: true });
    expect(setupProgressFromDisk(home)).toBeNull();
  });

  it("sanitizes control characters and caps length, like the provider-side healthz sanitizer", () => {
    // Built from char codes at runtime (never typed as a literal control byte in this source
    // file): a couple of embedded newlines plus enough filler to exceed the 300-char cap.
    const nl = String.fromCharCode(10);
    const dirty = "Pulling n8n" + nl + "next line" + nl + "x".repeat(400);
    const home = seedHome({ running: true, progressFile: dirty });
    const out = setupProgressFromDisk(home);
    expect(out).not.toBeNull();
    expect(out!.length).toBeLessThanOrEqual(300);
    for (let i = 0; i < out!.length; i++) expect(out!.charCodeAt(i)).toBeGreaterThanOrEqual(32);
  });

  it("an empty ~/.podway-progress file falls back to the log tail", () => {
    const home = seedHome({
      running: true,
      progressFile: "   ",
      setupLog: "podway-progress: Starting the database…\n",
    });
    expect(setupProgressFromDisk(home)).toBe("Starting the database…");
  });
});

describe("linksFromPaneText — rejoining a wrapped sign-in URL", () => {
  // The claude /login TUI slices the OAuth URL across rows, and `tmux capture-pane -J` PRESERVES
  // trailing spaces — so the LAST row, being short, arrives padded out to the pane width. Captured
  // verbatim from test:1 on 2026-09-06, where the state row was len=79 with a six-space tail.
  const pane = [
    "   Browser didn't open? Use the url below to sign in (c to copy)",
    "https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88",
    "ed-5944d1962f5e&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.co",
    "m%2Foauth%2Fcode%2Fcallback&scope=org%3Acreate_api_key+user%3Aprofile+user%3Ainf",
    "erence+user%3Asessions%3Aclaude_code+user%3Amcp_servers+user%3Afile_upload&code_",
    "challenge=IKdykiwh23npyo1eW9f9Pxinr5B3n3jG6L1ZiNMpZaI&code_challenge_method=S256",
    "&state=kypLQIWClQz_wIstf7t0bhS_AzE4UqpAfykkb7FHhms      ",
    "   Paste code here if prompted >",
  ].join("\n");

  it("keeps the trailing &state= even though its row is space-padded", () => {
    const [url] = linksFromPaneText(pane).filter((u) => u.includes("oauth"));
    // state is the LAST param and the one OAuth rejects the URL without. Losing it is what left the
    // cockpit spinning on "Getting Claude's sign-in link..." and, in 2026-08-22, produced
    // "Missing state parameter".
    expect(url).toContain("&state=kypLQIWClQz_wIstf7t0bhS_AzE4UqpAfykkb7FHhms");
    expect(url).toContain("redirect_uri=");
    expect(url).not.toMatch(/\s/); // no padding smuggled into the URL itself
  });

  // ogo.co.il dev, 2026-11-22: the 80-col wrap split `state=` so the LAST row held only the tail of its
  // value, pure base64url with no `=` or `&`, padded by `-J`. It was dropped: the owner got a 26-char
  // state and Claude answered "Authorization failed · Invalid request format".
  const tailPane = [
    "https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88",
    "ed-5944d1962f5e&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.co",
    "m%2Foauth%2Fcode%2Fcallback&scope=org%3Acreate_api_key+user%3Aprofile+user%3Ainf",
    "erence+user%3Asessions%3Aclaude_code+user%3Amcp_servers+user%3Afile_upload+user%",
    "3Aplugins+user%3Aprivacy_consents%3Awrite&code_challenge=_E9B8De5O8FaPlkGFZhe8IS",
    "ANu6VZslAt2bbGwKK0IY&code_challenge_method=S256&state=oQ9LLRBSCxzEsqJc1l67QOoQ_g",
    "imVcoPYFpjlLv9AeM                         ",
    "",
    "   Paste code here if prompted >",
  ].join("\n");

  it("keeps a padded last row that is only the tail of the state value", () => {
    const [url] = linksFromPaneText(tailPane).filter((u) => u.includes("oauth"));
    expect(url).toMatch(/&state=oQ9LLRBSCxzEsqJc1l67QOoQ_gimVcoPYFpjlLv9AeM$/);
  });

  it("still never swallows a shell prompt after a URL that ends at the row edge", () => {
    const promptPane = ["https://example.com/a?b=c", "bash-5.2$ "].join("\n");
    expect(linksFromPaneText(promptPane)).toEqual(["https://example.com/a?b=c"]);
  });

  it("stops rejoining at a row that is not part of the URL", () => {
    const [url] = linksFromPaneText(pane).filter((u) => u.includes("oauth"));
    // The prompt line below the URL must never be swallowed.
    expect(url).not.toContain("Paste code here");
  });

  // Claude Code 2.1.x on a phone (ogo.co.il dev, 2026-10-22): 43-col pane, EVERY row of the box
  // indented 2 spaces, rows padded by `-J`. The indent stopped the rejoin after row 1.
  const CLAUDE_URL =
    "https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Ainference&code_challenge=mWMfPoJuC40KMQ_H-5iQZM2jj19Ge12MBXTyZFZHsi8&code_challenge_method=S256&state=-W72gnFI2VOrXkjbi6ECy6lOar056bZMdt3hEQI03gQ";
  const phoneRows = CLAUDE_URL.match(/.{1,39}/g)!.map((r) => ("  " + r).padEnd(43));

  it("rejoins the INDENTED phone-width URL whole", () => {
    const phonePane = ["   Browser didn't open? Use the(c to", "", ...phoneRows, "", "  Paste code here if prompted >"].join("\n");
    expect(linksFromPaneText(phonePane).filter((u) => u.includes("oauth"))).toEqual([CLAUDE_URL]);
  });

  it("reports NO url when the box cut it off with a scroll arrow (↓) — never a truncated one", () => {
    const cut = [...phoneRows.slice(0, 2), phoneRows[2].trimEnd().slice(0, 41) + "↓"];
    expect(linksFromPaneText(["", ...cut, ""].join("\n")).filter((u) => u.includes("oauth"))).toEqual([]);
  });
});

describe("credentialPlan — the Claude plan from ONE field of the credentials file", () => {
  it("reads claudeAiOauth.subscriptionType (lower-cased), null when absent or unreadable", () => {
    const dir = mkdtempSync(join(tmpdir(), "plan-"));
    const f = join(dir, ".credentials.json");
    writeFileSync(f, JSON.stringify({ claudeAiOauth: { accessToken: "sk-x", subscriptionType: "Team" } }));
    expect(credentialPlan(f)).toBe("team");
    writeFileSync(f, JSON.stringify({ claudeAiOauth: { accessToken: "sk-x" } }));
    expect(credentialPlan(f)).toBeNull();
    writeFileSync(f, "not json");
    expect(credentialPlan(f)).toBeNull();
    expect(credentialPlan(join(dir, "missing.json"))).toBeNull();
  });
});

describe("readTail — never load a whole transcript", () => {
  it("returns only the last bytes, from a line boundary; whole small files as-is", async () => {
    const { readTail } = await import("../src/signals.js");
    const dir = mkdtempSync(join(tmpdir(), "tail-"));
    const f = join(dir, "t.jsonl");
    const lines = Array.from({ length: 5000 }, (_, i) => JSON.stringify({ i, pad: "x".repeat(100) }));
    writeFileSync(f, lines.join("\n") + "\n");
    const tail = readTail(f, 64 * 1024);
    expect(tail.length).toBeLessThanOrEqual(64 * 1024);
    const got = tail.trim().split("\n");
    expect(() => got.map((l) => JSON.parse(l))).not.toThrow(); // no partial first line
    expect(JSON.parse(got.at(-1)!).i).toBe(4999);
    writeFileSync(f, "a\nb\n");
    expect(readTail(f, 64 * 1024)).toBe("a\nb\n");
    expect(readTail(join(dir, "missing"))).toBe("");
  });
});

describe("descendantsCpuMs — does a background job work or only wait?", () => {
  it("sums CPU of the whole subtree under the roots (fake /proc)", async () => {
    const { descendantsCpuMs } = await import("../src/signals.js");
    const proc = mkdtempSync(join(tmpdir(), "proc-"));
    // stat: pid (comm) state ppid … then u/s/cu/cs time at fields 14-17 (ticks of 10 ms).
    const stat = (pid: number, ppid: number, ticks: number) => {
      mkdirSync(join(proc, String(pid)));
      writeFileSync(join(proc, String(pid), "stat"), `${pid} (x y) S ${ppid} 0 0 0 0 0 0 0 0 0 ${ticks} 0 0 0 20 0`);
    };
    stat(100, 1, 999); // the Claude process (root) — not counted
    stat(200, 100, 5); // its background shell
    stat(300, 200, 7); // a child of that shell
    stat(400, 1, 50); // unrelated
    expect(descendantsCpuMs([100], proc)).toBe(120);
    expect(descendantsCpuMs([], proc)).toBeUndefined();
  });
  it("a real busy child shows CPU; a sleeping one ~none", async () => {
    const { descendantsCpuMs } = await import("../src/signals.js");
    const { spawn } = await import("node:child_process");
    const sleeper = spawn("sleep", ["30"]);
    const busy = spawn("sh", ["-c", "while :; do :; done"]);
    await new Promise((r) => setTimeout(r, 1500));
    // Both children hang under THIS process: the tree's CPU is the busy loop's.
    const treeMs = descendantsCpuMs([process.pid], "/proc");
    busy.kill();
    sleeper.kill();
    expect(treeMs).toBeGreaterThan(500);
    // The sleeper alone: its own stat has ~0 CPU.
    const only = spawn("sleep", ["30"]);
    await new Promise((r) => setTimeout(r, 500));
    const { readFileSync: rf } = await import("node:fs");
    const f = rf(`/proc/${only.pid}/stat`, "utf8");
    const t = f.slice(f.lastIndexOf(")") + 2).split(" ");
    only.kill();
    expect(Number(t[11]) + Number(t[12])).toBeLessThan(5);
  });
});

describe("isCompleteAuthUrl refuses a Claude link with a cut PKCE value (ogo.co.il dev, 2026-11-22)", () => {
  const base = "https://claude.com/cai/oauth/authorize?code=true&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&code_challenge=_E9B8De5O8FaPlkGFZhe8ISANu6VZslAt2bbGwKK0IY&code_challenge_method=S256&state=";
  it("accepts 43-char state and code_challenge, refuses a 26-char state", () => {
    expect(isCompleteAuthUrl(base + "oQ9LLRBSCxzEsqJc1l67QOoQ_gimVcoPYFpjlLv9AeM")).toBe(true);
    expect(isCompleteAuthUrl(base + "oQ9LLRBSCxzEsqJc1l67QOoQ_g")).toBe(false);
  });
  it("leaves non-Claude and non-oauth URLs alone", () => {
    expect(isCompleteAuthUrl("https://auth.openai.com/oauth/authorize?redirect_uri=x&state=short")).toBe(true);
    expect(isCompleteAuthUrl("https://claude.ai/code/session_abc")).toBe(true);
  });
});

describe("Claude Code 2.1.330's short sign-in link (canary pane, 2026-11-23)", () => {
  const LINK = "https://claude.ai/oauth/authorize?z-hjJSk9ymIuZTlyabMPKOhdP8mDlbiZhBfQJ9gm0oFzo";
  const pane = [
    "Welcome to Claude Code v2.1.330",
    "",
    " Browser didn't open? Use the URL below to sign in (c to copy)",
    "",
    LINK,
    "",
    " Paste code here if prompted",
  ].join("\n");
  const pick = (text: string) => linksFromPaneText(text).filter(isCompleteAuthUrl);
  it("accepts the exact pane's link as complete", () => {
    expect(pick(pane)).toEqual([LINK]);
  });
  it("refuses a cut token (shortened)", () => {
    expect(pick(pane.replace(LINK, LINK.slice(0, -6)))).toEqual([]);
    expect(isCompleteAuthUrl(LINK + "A")).toBe(false);
    expect(isCompleteAuthUrl(LINK.replace("z-hj", "z+hj"))).toBe(false);
  });
  it("rejoins the link when a phone-width pane wraps it, padded tail row included", () => {
    const wrapped = pane.replace(LINK, LINK.slice(0, 44) + "\n" + LINK.slice(44).padEnd(44));
    expect(pick(wrapped)).toEqual([LINK]);
  });
  it("refuses a wrapped link whose tail row has not painted yet", () => {
    expect(pick(pane.replace(LINK, LINK.slice(0, 44)))).toEqual([]);
  });
  it("refuses a token one char short (a cut tail row)", () => {
    expect(isCompleteAuthUrl(LINK.slice(0, -1))).toBe(false);
  });
});

import { firstOwnerTurnReader, ownerTurn } from "../src/signals.js";
import { appendFileSync } from "node:fs";

describe("firstOwnerTurnReader — the owner's first own message to the agent (activation funnel)", () => {
  const ts = (ms: number) => new Date(ms).toISOString();
  const claudeUser = (content: unknown, at: number, extra: object = {}) =>
    JSON.stringify({ type: "user", timestamp: ts(at), message: { role: "user", content }, ...extra }) + "\n";

  it("skips Podway's own turns: kickoff, resume, kickoff text, commands, tool results, [podway] notices, autopilot, meta", () => {
    const ignore = new Set(["Time to get started.", "Resuming — where are we?", "KICKOFF BODY"]);
    expect(ownerTurn(claudeUser("Time to get started.", 1), ignore)).toBeNull();
    expect(ownerTurn(claudeUser("Resuming — where are we?", 1), ignore)).toBeNull();
    expect(ownerTurn(claudeUser("<command-name>/remote-control</command-name>", 1), ignore)).toBeNull();
    expect(ownerTurn(claudeUser([{ type: "tool_result", content: "ok" }], 1), ignore)).toBeNull();
    expect(ownerTurn(claudeUser("[podway job] backup failed", 1), ignore)).toBeNull();
    expect(ownerTurn(claudeUser("next? (Autopilot: you have been idle)", 1), ignore)).toBeNull();
    expect(ownerTurn(claudeUser("hi", 1, { isMeta: true }), ignore)).toBeNull();
    expect(ownerTurn(claudeUser("hi", 1, { isSidechain: true }), ignore)).toBeNull();
    const codexKick = JSON.stringify({ timestamp: ts(1), type: "event_msg", payload: { type: "user_message", message: "KICKOFF BODY" } });
    expect(ownerTurn(codexKick, ignore)).toBeNull();
    expect(ownerTurn(claudeUser("Build me a todo app", 5), ignore)).toEqual({ text: "Build me a todo app", at: 5 });
    expect(ownerTurn(claudeUser([{ type: "text", text: "from the app" }], 6), ignore)?.text).toBe("from the app");
    const codexOwner = JSON.stringify({ timestamp: ts(7), type: "event_msg", payload: { type: "user_message", message: "fix it" } });
    expect(ownerTurn(codexOwner, ignore)).toEqual({ text: "fix it", at: 7 });
  });

  it("reads files incrementally and keeps the first turn once found", () => {
    const root = mkdtempSync(join(tmpdir(), "pa-first-"));
    const dir = join(root, "claude", "-home-dev-work");
    mkdirSync(dir, { recursive: true });
    const f = join(dir, "s.jsonl");
    const t0 = 1_000_000_000_000;
    writeFileSync(f, claudeUser("Time to get started.", t0) + JSON.stringify({ type: "assistant", timestamp: ts(t0 + 1) }) + "\n");
    const read = firstOwnerTurnReader(() => ["Time to get started."], join(root, "claude"), join(root, "codex"));
    expect(read()).toBeNull(); // only the kickoff so far
    appendFileSync(f, claudeUser("make the logo blue", t0 + 60_000));
    expect(read()).toBe(t0 + 60_000);
    appendFileSync(f, claudeUser("and bigger", t0 + 120_000));
    expect(read()).toBe(t0 + 60_000); // the FIRST turn never moves
  });
});
