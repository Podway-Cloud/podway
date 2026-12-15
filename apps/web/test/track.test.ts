import { describe, expect, it, vi } from "vitest";

vi.mock("posthog-js", () => ({
  default: { capture: vi.fn(() => { throw new Error("posthog not initialised"); }) },
}));

const { track } = await import("@/lib/track");
const posthog = (await import("posthog-js")).default;

/**
 * Every client capture in this app sits immediately BEFORE the real work — sign-in, launch,
 * suspend, delete. An unguarded throw there does not lose a metric, it loses the user's
 * action, and the UI just looks like it ignored the click.
 */
describe("track()", () => {
  it("swallows a throwing analytics client so the caller's next line still runs", () => {
    let actionRan = false;
    expect(() => {
      track("pod_suspended", { pod_id: "x" });
      actionRan = true;
    }).not.toThrow();
    expect(actionRan).toBe(true);
  });

  // A same-tab navigating click (blog CTA) drops the batch queue: it must go out now, by sendBeacon.
  it("beacon: sends instantly by sendBeacon; other callers keep the default batching", () => {
    const capture = vi.mocked(posthog.capture);
    capture.mockClear();
    track("blog_cta_click", { slug: "x" }, { beacon: true });
    track("pod_suspended", { pod_id: "x" });
    expect(capture.mock.calls[0]![2]).toEqual({ send_instantly: true, transport: "sendBeacon" });
    expect(capture.mock.calls[1]).toHaveLength(2);
  });
});
