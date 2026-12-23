import { describe, it, expect, vi } from "vitest";

const ph = vi.hoisted(() => ({ capture: vi.fn(), flush: vi.fn(async () => undefined) }));
vi.mock("@/lib/posthog-server", () => ({ getPostHogClient: () => ph }));

import { trackBotCheck } from "@/lib/auth";

describe("signin_bot_check event", () => {
  it("carries the outcome and nothing about the person", async () => {
    trackBotCheck("missing");
    expect(ph.capture.mock.calls).toEqual([
      [{ distinctId: "signin", event: "signin_bot_check", properties: { outcome: "missing", $process_person_profile: false } }],
    ]);
  });

  it("a broken analytics client never breaks the sign-in", async () => {
    ph.capture.mockImplementationOnce(() => {
      throw new Error("posthog down");
    });
    expect(() => trackBotCheck("passed")).not.toThrow();
  });
});
