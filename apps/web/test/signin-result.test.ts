import { describe, it, expect, vi, beforeEach } from "vitest";

const capture = vi.fn();
const captureException = vi.fn();
vi.mock("posthog-js", () => ({ default: { capture, captureException } }));
const { trackSigninResult } = await import("@/lib/track");

describe("trackSigninResult — the Claude sign-in outcome (owner, 2026-11-05)", () => {
  beforeEach(() => {
    capture.mockClear();
    captureException.mockClear();
  });

  it("a success is one claude_signin_result event with the plan, and no error report", () => {
    trackSigninResult("success", { agent: "claude", plan: "max" });
    expect(capture).toHaveBeenCalledWith("claude_signin_result", { result: "success", agent: "claude", plan: "max" });
    expect(captureException).not.toHaveBeenCalled();
  });

  it("a failure carries its reason AND goes to error capture (a caught error never reaches capture_exceptions)", () => {
    trackSigninResult("fail", { agent: "claude", reason: "send", error: "pod not running" });
    expect(capture).toHaveBeenCalledWith("claude_signin_result", { result: "fail", agent: "claude", reason: "send", error: "pod not running" });
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(String(captureException.mock.calls[0]![0])).toContain("send");
  });

  it("never throws, even when PostHog does", () => {
    capture.mockImplementationOnce(() => {
      throw new Error("blocked");
    });
    captureException.mockImplementationOnce(() => {
      throw new Error("blocked");
    });
    expect(() => trackSigninResult("fail", { agent: "claude", reason: "timeout" })).not.toThrow();
  });
});
