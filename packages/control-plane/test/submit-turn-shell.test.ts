import { describe, it, expect } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { submitTurnShell } from "../src/agent-messaging.js";

const run = promisify(execFile);

/** A fake `tmux`: the pane is a file. `send-keys -l` types into the draft (unless DROP=1), Enter submits it. */
async function fakeTmux(drop: boolean): Promise<{ dir: string; pane: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tmux-"));
  const pane = path.join(dir, "pane");
  await fs.writeFile(pane, "› [podway] Agents chat: 1 new post (an OLD wake)\n  Worked for 31s\n\n› ");
  await fs.writeFile(
    path.join(dir, "tmux"),
    `#!/bin/bash
P='${pane}'
case "$1" in
  capture-pane) cat "$P" ;;
  send-keys) if [ "$4" = -l ]; then [ "${drop ? 1 : 0}" = 1 ] || printf %s "$6" >> "$P"
             else printf '\\n  Working…\\n\\n› ' >> "$P"; fi ;;
esac
`,
    { mode: 0o755 },
  );
  return { dir, pane };
}

async function submit(dir: string): Promise<string> {
  const T = "[podway] Agents chat: 1 new post for you in #sail-club.";
  const { stdout } = await run("bash", ["-c", `T='${T}'; FRAG="$(printf %s "$T" | cut -c1-24)"\n${submitTurnShell("1")}`], {
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
  });
  return stdout.trim();
}

/** Codex on crypto sail club (2026-11-09): a long turn folds into a paste chip, and the FIRST Enter only adds a
 *  new line; the second one sends. A file named "sent" marks a real submit. */
async function fakeCodexPaste(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tmux-"));
  const pane = path.join(dir, "pane");
  await fs.writeFile(pane, "› [podway] Agents chat: 1 new post (an OLD wake)\n\n› Ask Codex to do anything");
  await fs.writeFile(
    path.join(dir, "tmux"),
    `#!/bin/bash
D='${dir}'; P="$D/pane"
case "$1" in
  capture-pane) cat "$P" ;;
  send-keys) if [ "$4" = -l ]; then printf '\\n\\n› [Pasted Content 1018 chars] tail of the turn' > "$P"
             elif [ -f "$D/newline" ]; then printf '\\n\\n› Ask Codex to do anything' > "$P"; touch "$D/sent"
             else printf '\\n' >> "$P"; touch "$D/newline"; fi ;;
esac
`,
    { mode: 0o755 },
  );
  return dir;
}

/** A [podway] wake already sits in the box (podway dev, 2026-11-11: 30 piled up). `sendable` = Enter sends it. */
async function fakeStuck(sendable: boolean): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tmux-"));
  await fs.writeFile(path.join(dir, "pane"), "● old output\n─────\n❯ [podway] 2 new messages from your pods: podway msg inbox\n─────");
  await fs.writeFile(
    path.join(dir, "tmux"),
    `#!/bin/bash
D='${dir}'; P="$D/pane"
case "$1" in
  capture-pane) cat "$P" ;;
  send-keys) if [ "$4" = -l ]; then touch "$D/typed"; printf '● x\\n─────\\n❯ %s\\n─────' "$6" > "$P"
             elif [ "${sendable ? 1 : 0}" = 1 ]; then printf '● sent\\n─────\\n❯ \\n─────' > "$P"; echo x >> "$D/sent"; fi ;;
esac
`,
    { mode: 0o755 },
  );
  return dir;
}

/** An idle Claude with feedback drafts (podway dev, 2026-11-13): the card holds Enter until one Escape. */
async function fakeFeedbackCard(busy: boolean): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tmux-"));
  const card = "│ ✻ Bug report drafted: x │\n│ 1 to review · 2 to send · 0 to dismiss │\n";
  const foot = busy ? "  ⏵⏵ bypass permissions on · esc to interrupt" : "  ⏵⏵ bypass permissions on · 2 feedback drafts";
  await fs.writeFile(path.join(dir, "pane"), `${card}─────\n❯ \n─────\n${foot}`);
  await fs.writeFile(
    path.join(dir, "tmux"),
    `#!/bin/bash
D='${dir}'; P="$D/pane"
case "$1" in
  capture-pane) cat "$P" ;;
  send-keys) if [ "$4" = -l ]; then printf '${card}─────\\n❯ %s\\n─────\\n${foot}' "$6" > "$P"
             elif [ "$4" = Escape ]; then touch "$D/esc"
             elif [ -f "$D/esc" ]; then printf '─────\\n❯ \\n─────\\n${foot}' > "$P"; touch "$D/sent"; fi ;;
esac
`,
    { mode: 0o755 },
  );
  return dir;
}

describe("submitTurnShell", () => {
  it("an idle Claude's feedback-draft card gets one Escape, then the wake sends", async () => {
    const dir = await fakeFeedbackCard(false);
    expect(await submit(dir)).toBe("SUBMIT:1");
    await expect(fs.access(path.join(dir, "sent"))).resolves.toBeUndefined();
  });

  it("never presses Escape during a turn (it would interrupt it)", async () => {
    const dir = await fakeFeedbackCard(true);
    await submit(dir);
    await expect(fs.access(path.join(dir, "esc"))).rejects.toThrow();
  });

  it("never types on top of a [podway] line: Enter sends the waiting one first, then the new one", async () => {
    const dir = await fakeStuck(true);
    expect(await submit(dir)).toBe("SUBMIT:1");
    expect((await fs.readFile(path.join(dir, "sent"), "utf8")).trim().split("\n")).toHaveLength(2);
  });

  it("a [podway] line that will not send: no new typing, report not sent (the next poll retries)", async () => {
    const dir = await fakeStuck(false);
    expect(await submit(dir)).toBe("SUBMIT:0");
    await expect(fs.access(path.join(dir, "typed"))).rejects.toThrow();
  });
  it("keeps pressing Enter while the turn sits in a paste chip, until it is really sent", async () => {
    const dir = await fakeCodexPaste();
    expect(await submit(dir)).toBe("SUBMIT:1");
    await expect(fs.access(path.join(dir, "sent"))).resolves.toBeUndefined();
  });

  it("reports SUBMIT:1 when the turn reached the box and left it on Enter", async () => {
    const { dir } = await fakeTmux(false);
    expect(await submit(dir)).toBe("SUBMIT:1");
  });

  it("reports SUBMIT:0 when the text never reached the box (an empty box is not a submit)", async () => {
    const { dir } = await fakeTmux(true);
    expect(await submit(dir)).toBe("SUBMIT:0");
  });
});
