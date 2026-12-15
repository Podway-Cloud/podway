import { describe, it, expect, afterEach, vi } from "vitest";
import { PtySession } from "../src/session.js";
import { extractLinks } from "../src/signals.js";

const sessions: PtySession[] = [];
function track(s: PtySession) {
  sessions.push(s);
  return s;
}
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.killSession();
});

/** A new session whose shell is up (its prompt drew), so what the test types reaches bash. */
async function ready(s: PtySession): Promise<PtySession> {
  await waitFor(s, "$ ");
  return s;
}

const uniq = () => `pbtest_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

// The CI runners sit at a low CPU weight next to live pod VMs (box-ci-runner-capacity), so a PTY round
// trip that takes 50 ms here can stall for seconds there: "timeout waiting for marker_persist; got: ''"
// (2026-11-17) was a whole process tree starved for >5 s, not a lost write. Wait on the CONDITION with a
// deadline that is generous on CI, never on a fixed sleep.
const WAIT_MS = process.env.CI ? 30_000 : 5_000;

/** Collect output until it contains `needle` or times out. */
function waitFor(s: PtySession, needle: string, ms = WAIT_MS): Promise<string> {
  return new Promise((resolve, reject) => {
    let buf = "";
    const off = s.onData((d) => {
      buf += d;
      if (buf.includes(needle)) {
        off();
        resolve(buf);
      }
    });
    setTimeout(() => {
      off();
      reject(new Error(`timeout waiting for "${needle}"; got: ${buf.slice(-200)}`));
    }, ms);
  });
}

describe("PtySession (real PTY + tmux)", () => {
  it("round-trips input and output (8.1)", async () => {
    const s = await ready(track(new PtySession({ sessionName: uniq(), bootCommand: "bash --norc" })));
    s.write("echo pod_hi_123\n");
    const out = await waitFor(s, "pod_hi_123");
    expect(out).toContain("pod_hi_123");
  });

  it("passes OSC 8 hyperlinks through to the web terminal (tmux -T hyperlinks)", async () => {
    // Claude Code marks its sign-in URL with OSC 8 — the exact URL, whatever the screen width.
    // tmux drops the mark unless the client declares the feature (2026-10-22, ogo.co.il dev).
    const s = await ready(track(new PtySession({ sessionName: uniq(), bootCommand: "bash --norc" })));
    s.write("printf '\\e]8;;https://example.com/osc8-FULL-url\\e\\\\tap me\\e]8;;\\e\\\\\\n'\n");
    const out = await waitFor(s, "https://example.com/osc8-FULL-url\x1b\\");
    expect(out).toMatch(/\x1b\]8;[^;]*;https:\/\/example\.com\/osc8-FULL-url/);
  });

  it("resets idle on activity (8.6)", async () => {
    const s = track(new PtySession({ sessionName: uniq(), bootCommand: "bash --norc" }));
    // Idle accrues from the last OUTPUT (the shell printing its prompt), NOT from
    // construction — so sleeping a fixed 500ms does not guarantee 500ms of idle. On a
    // loaded CI runner the prompt can land >100ms in, which made this read 390 and fail a
    // >= 400 assertion about behaviour that was perfectly correct. Wait for idle to
    // actually accumulate instead of assuming the clock.
    const deadline = Date.now() + WAIT_MS;
    while (s.idleMs() < 400 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    const before = s.idleMs();
    expect(before).toBeGreaterThanOrEqual(400);
    s.write("echo x\n");
    // Read it in the same tick: input alone resets idle. A sleep here let a CI stall add seconds (6038 > 423).
    expect(s.idleMs()).toBeLessThan(before);
  });

  it("a resize after the PTY exited is a no-op, never an uncaught ioctl EBADF (2026-11-17 CI)", async () => {
    const s = track(new PtySession({ sessionName: uniq(), bootCommand: "true" })); // the shell exits at once
    await new Promise<void>((r) => s.onExit(() => r()));
    expect(() => s.resize(100, 30)).not.toThrow();
  });

  it("reconnect re-attaches to the same tmux session (8.3)", async () => {
    const name = uniq();
    const s1 = await ready(track(new PtySession({ sessionName: name, bootCommand: "bash --norc" })));
    s1.write("echo marker_persist\n");
    await waitFor(s1, "marker_persist");
    s1.dispose(); // detach, do NOT kill the tmux session

    // New attach to the same session sees prior scrollback.
    const s2 = track(new PtySession({ sessionName: name }));
    await waitFor(s2, "marker_persist"); // the re-attach redraws the pane, prior output included
    const links = await extractLinks(name); // uses capture-pane on the same session
    expect(links).toBeInstanceOf(Array);
    // capture the buffer directly to assert persistence
    const { execFileSync } = await import("node:child_process");
    const buf = execFileSync("tmux", ["capture-pane", "-pJ", "-S", "-200", "-t", name]).toString();
    expect(buf).toContain("marker_persist");
  });

  it("recovers a wrapped URL whole via capture-pane -J (8.5)", async () => {
    const name = uniq();
    const s = await ready(track(new PtySession({ sessionName: name, cols: 40, rows: 10, bootCommand: "bash --norc" })));
    const url = "https://example.com/oauth/authorize?code=" + "a".repeat(80) + "&state=xyz";
    s.write(`printf '%s\\n' "${url}"\n`);
    // Poll the pane until the URL is there (a fixed 500 ms sleep was the old wait).
    await vi.waitFor(async () => expect(await extractLinks(name)).toContain(url), { timeout: WAIT_MS, interval: 50 });
  });

  it("rejoins a TUI-drawn URL split across separate full-width rows (8.5b)", async () => {
    // TUIs (e.g. the Claude login box) print long URLs as SEPARATE rows, each
    // exactly pane-width — tmux never "wrapped" them, so -J can't join. Emulate
    // with printf of hard newline-separated full-width segments at cols=40.
    const name = uniq();
    const s = await ready(track(new PtySession({ sessionName: name, cols: 40, rows: 12, bootCommand: "bash --norc" })));
    const head = "https://claude.com/cai/oauth/authorize?c"; // 40 chars: fills the row
    const mid = "ode=true&client_id=9d1c250a-e61b-44d9-88"; // 40 chars
    const tail = "ed&code_challenge=abc123&state=xyz"; // short tail row
    const full = head + mid + tail;
    s.write(`printf '%s\\n' "${head}" "${mid}" "${tail}"\n`);
    await vi.waitFor(async () => expect(await extractLinks(name)).toContain(full), { timeout: WAIT_MS, interval: 50 });
    const links = await extractLinks(name);
    // the truncated first-row fragment must NOT be offered alongside it
    expect(links).not.toContain(head);
  });

  it("rejoins a URL whose TUI slices are JUST SHORT of the pane width (velsa 2026-08-25)", async () => {
    // The real /login bug: claude slices the OAuth URL at ~2 chars short of the pane, so the OLD
    // width-gated rejoin (`line.length >= paneWidth - 1`) never fired and the trailing `&state=…` was
    // dropped — the URL never completed and the wizard hung on "Getting the sign-in link…". These
    // sub-full-width slices (40 chars in a 44-col pane) MUST still rejoin.
    const name = uniq();
    const s = await ready(track(new PtySession({ sessionName: name, cols: 44, rows: 12, bootCommand: "bash --norc" })));
    const s1 = "https://claude.com/cai/oauth/authorize?c"; // 40 chars, pane is 44
    const s2 = "ode=true&client_id=9d1c250a&response_typ"; // 40 chars
    const s3 = "e=code&code_challenge_method=S256&state=abcXYZ"; // short tail carrying &state=
    const full = s1 + s2 + s3;
    s.write(`printf '%s\\n' "${s1}" "${s2}" "${s3}"\n`);
    await vi.waitFor(async () => expect(await extractLinks(name)).toContain(full), { timeout: WAIT_MS, interval: 50 });
    const links = await extractLinks(name);
    expect(links).not.toContain(s1);
  });
});

describe("scrollPane — tmux history scroll-back (real tmux)", () => {
  it("scrolls into older output, reports it, and returns to live", async () => {
    const { scrollPane } = await import("../src/signals.js");
    const { execFile } = await import("node:child_process");
    const name = uniq();
    const s = await ready(track(new PtySession({ sessionName: name, cols: 60, rows: 10, bootCommand: "bash --norc" })));
    s.write("for i in $(seq 1 200); do echo line-$i; done\n");
    await waitFor(s, "line-200");
    // How far back the copy-mode view is (lines above live); "" when live.
    const pos = () =>
      new Promise<string>((res) => execFile("tmux", ["display", "-p", "-t", name, "#{scroll_position}"], (_e, o) => res(String(o).trim())));
    expect(await scrollPane(name, 50)).toBe(true); // in history now
    expect(await pos()).toBe("50");
    expect(await scrollPane(name, -10)).toBe(true); // still back, a bit newer
    expect(await pos()).toBe("40");
    expect(await scrollPane(name, 0)).toBe(false); // live again
    expect(await pos()).toBe("");
    expect(await scrollPane(name, 0)).toBe(false); // already live: harmless
  });
});
