import { describe, it, expect, vi } from "vitest";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// The test transform uses the classic JSX runtime (React.createElement), so expose React globally.
(globalThis as { React?: unknown }).React = React;
vi.mock("@/lib/clipboard", () => ({ copyText: vi.fn() }));
const { ConnectAgent, STILL_WAITING_AFTER_MS, readClipboardCode, codexLinkError } = await import("@/components/connect-agent");

const claude = (over: Record<string, unknown> = {}) =>
  renderToStaticMarkup(
    createElement(ConnectAgent, {
      agent: "claude", authUrl: "https://claude.ai/oauth?x=1", waitingSeconds: 0, linkOpened: false,
      onOpenLink: () => {}, code: "", onCode: () => {}, onSubmit: () => {}, submitting: false, submitted: false,
      ...over,
    } as never),
  );

// Two steps in place (owner-approved redesign, 2026-11-10): "Sign in with Claude ↗", then once that was
// tapped, "Paste the code from Claude" with a Paste button and a typed fallback.
describe("ConnectAgent (Claude)", () => {
  it("step 1: one Sign in button to the link, three short lines, the plan, and the Team help", () => {
    const html = claude();
    for (const t of ["Step 1 of 2", "Connect Claude", "Ask in plain words, and Claude does the work on your pod. You need a Claude", "Pro or Max", "Sign in with Claude",
      "Sign in and tap Authorize", "Copy the code Claude shows", "Come back to this tab and paste it", "Other ways to connect", "Claude Team / Enterprise"])
      expect(html).toContain(t);
    expect(html).toContain('href="https://claude.ai/oauth?x=1"');
    expect(html).not.toContain("Paste the code from Claude");
  });
  it("step 2 replaces step 1 once the link was opened: title, typed fallback, and Open Claude again", () => {
    const html = claude({ linkOpened: true });
    for (const t of ["Step 2 of 2", "Paste the code from Claude", "Claude shows the code after you tap Authorize. Copy it, then paste it here.", "Paste the code here", "No code yet? Open Claude again"])
      expect(html).toContain(t);
    expect(html).not.toContain("Sign in with Claude");
    // The small Connect button appears only once something is typed.
    expect(html).not.toMatch(/>Connect<\/button>/);
    expect(claude({ linkOpened: true, code: "abc" })).toMatch(/>Connect<\/button>/);
  });
  it("reconnect: titled Sign in to Claude again, no step count, and the session warning", () => {
    const html = claude({ context: "reconnect" });
    expect(html).toContain("Sign in to Claude again");
    expect(html).not.toContain("Step 1 of 2");
    expect(html).toContain("All running tasks are interrupted");
    expect(html).toContain("Uses your Claude");
    expect(html).not.toContain("Ask in plain words");
    expect(claude({ context: "reconnect", linkOpened: true })).not.toContain("Step 2 of 2");
  });
  it("a code that never reached the pod says why and what to do — never silent (Android, 2026-10-15)", () => {
    const html = claude({ linkOpened: true, sendError: "the pod must be running to sign an agent in" });
    expect(html).toContain('data-reason="send"');
    expect(html).toContain("Couldn’t send the code to your pod: the pod must be running to sign an agent in");
    expect(claude({ linkOpened: true })).not.toContain('data-reason="send"');
  });
  it("says so when a code was rejected, expired or never answered, with one next step", () => {
    const retry = { onRetryLink: () => {} };
    expect(claude({ linkOpened: true, rejected: "pod", ...retry })).toContain("Claude did not accept that code");
    expect(claude({ linkOpened: true, rejected: "expired", ...retry })).toContain("That link expired");
    const timeout = claude({ linkOpened: true, rejected: "timeout", ...retry });
    expect(timeout).toContain("That didn’t connect");
    expect(timeout).toContain("Get a new link");
    expect(claude({ linkOpened: true, rejected: false })).not.toContain("paste-result");
  });
  it("offers a new link only when the caller can get one (the reconnect wizard)", () => {
    expect(claude({ onNewLink: () => {} })).toContain("Get a new one");
    expect(claude()).not.toContain("Get a new one");
  });
  it("shows a clear sent state after the code went to the pod", () => {
    expect(claude({ linkOpened: true, submitted: true })).toContain("Code sent. Connecting Claude");
  });
  it("never offers Codex in set-up: Codex is added from the cockpit later (owner, 2026-11-10)", () => {
    expect(claude()).not.toContain("Codex");
    expect(claude({ linkOpened: true })).not.toContain("Codex");
  });
  it("waits for the link with a counter", () => {
    expect(claude({ authUrl: null, waitingSeconds: 7 })).toContain("Getting your sign-in link");
  });
});

describe("readClipboardCode (Paste code)", () => {
  it("reads and trims the code", async () => {
    expect(await readClipboardCode({ readText: async () => "  abc#123\n" })).toEqual({ ok: true, code: "abc#123" });
  });
  it("reports a denied read (permission, in-app browser)", async () => {
    expect(await readClipboardCode({ readText: async () => { throw new Error("NotAllowedError"); } })).toEqual({ ok: false, reason: "denied" });
  });
  it("reports an empty clipboard", async () => {
    expect(await readClipboardCode({ readText: async () => "   " })).toEqual({ ok: false, reason: "empty" });
  });
  it("reports a missing clipboard API", async () => {
    expect(await readClipboardCode(undefined)).toEqual({ ok: false, reason: "missing" });
    expect(await readClipboardCode({} as never)).toEqual({ ok: false, reason: "missing" });
  });
});

describe("ConnectAgent (Codex)", () => {
  it("shows the device code, the OpenAI link, and that the page continues by itself", () => {
    const html = renderToStaticMarkup(createElement(ConnectAgent, { agent: "codex", deviceCode: "ABCD-1234", waitingSeconds: 0 }));
    expect(html).toContain("ABCD-1234");
    expect(html).toContain("https://auth.openai.com/codex/device");
    expect(html).toContain("continues by itself");
  });
  // The #1 Codex stall (2026-11-09): "Device code login" is off in ChatGPT, so the CLI polls silently.
  it("tells first-timers to turn on Device code login, with OpenAI's how-to link; Claude never sees it", () => {
    const html = renderToStaticMarkup(createElement(ConnectAgent, { agent: "codex", deviceCode: "HINT-0001" }));
    expect(html).toContain('data-hint="device-code-login"');
    expect(html).toContain("Device code login");
    expect(html).toContain("your admin turns it on");
    expect(html).toContain('href="https://developers.openai.com/codex/auth"');
    expect(html).toContain('href="https://chatgpt.com/#settings/Security"');
    expect(claude()).not.toContain("Device code login");
  });
  it("after 3 min on one code, says check the setting and get a new code; a new code restarts the wait", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-11-09T10:00:00Z"));
      const render = (deviceCode: string, onNewLink?: () => void) =>
        renderToStaticMarkup(createElement(ConnectAgent, { agent: "codex", deviceCode, onNewLink }));
      expect(render("WAIT-0001")).not.toContain("Still waiting?");
      vi.advanceTimersByTime(STILL_WAITING_AFTER_MS - 1000);
      expect(render("WAIT-0001")).not.toContain("Still waiting?");
      vi.advanceTimersByTime(1000);
      const late = render("WAIT-0001", () => {});
      expect(late).toContain("Still waiting? Check that Device code login is on, then get a new code.");
      expect(late).toContain("Get a new code");
      expect(render("WAIT-0001")).not.toContain("Get a new code"); // no action without onNewLink
      expect(render("WAIT-0002")).not.toContain("Still waiting?");
    } finally {
      vi.useRealTimers();
    }
  });
});

// Codex "Paste the link" (owner, 2026-11-10): the same two steps, ChatGPT words, the "With a link" / "With a code" switch.
describe("ConnectAgent (Codex Paste the link)", () => {
  const codex = (over: Record<string, unknown> = {}) =>
    renderToStaticMarkup(
      createElement(ConnectAgent, {
        agent: "codex",
        deviceCode: null,
        browser: {
          authUrl: "https://auth.openai.com/oauth/authorize?code_challenge=a&state=b", linkOpened: false, onOpenLink: () => {},
          code: "", onCode: () => {}, onSubmit: () => {}, submitting: false, submitted: false, onUseCode: () => {}, ...over,
        },
      } as never),
    );
  it("step 1 says the page that does not load is expected and offers the code fallback", () => {
    const h = codex();
    expect(h).toContain("Connect ChatGPT");
    expect(h).toContain("Sign in with ChatGPT");
    expect(h).toContain("The next page will show an error — that’s normal.");
    expect(h).toContain("127.0.0.1:1455/auth/callback?code=…");
    expect(h).toContain("127.0.0.1 refused to connect.");
    expect(h).toMatch(/role="radiogroup" aria-label="How to sign in to ChatGPT"/);
    expect(h).toMatch(/role="radio" aria-checked="true"[^>]*>.*?With a link/);
    expect(h).toMatch(/role="img" aria-label="Example of the error page/);
    // The button sits inside the warning card, so ChatGPT can't be opened without seeing it.
    expect(h).toMatch(/data-testid="codex-heads-up"[\s\S]*Sign in with ChatGPT[\s\S]*<\/section>/);
    expect(h).toContain("With a code");
    expect(h).not.toContain("Use a code instead");
    expect(h).not.toContain('data-hint="device-code-login"'); // the setting step is only on the code side
  });
  it("step 2 asks for the link and explains how to copy it; a refused link gets owner words", () => {
    const h = codex({ linkOpened: true, sendError: "expired" });
    expect(h).toContain("Paste the link");
    expect(h).toContain("How do I copy it?");
    expect(h).toContain("That link is old — sign in again.");
    expect(codexLinkError("state_mismatch")).toMatch(/isn’t the link/);
    expect(codexLinkError("boom")).toBeNull();
  });
});


// Senkat, 2026-11-10: a 3-character paste went to Claude as the sign-in code.
describe("notAClaudeCode", () => {
  it("flags a paste far too short to be a Claude code, and passes a real-length one", async () => {
    const { notAClaudeCode } = await import("@/components/connect-agent");
    expect(notAClaudeCode(" abc ")).toBe(true);
    expect(notAClaudeCode("")).toBe(true);
    expect(notAClaudeCode("e2e-auth-code-123")).toBe(false);
    expect(notAClaudeCode("x".repeat(90) + "#state")).toBe(false);
  });
});
