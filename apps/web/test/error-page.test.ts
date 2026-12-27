import { describe, it, expect, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("posthog-js", () => ({ default: {} }));

/** "Try again" (React's reset) asks for the same missing file, so it did nothing in 10 presses (25 Dec 2026). */
describe("error page", () => {
  const html = async (message: string) =>
    renderToStaticMarkup(createElement((await import("@/app/error")).default, { error: new Error(message), reset: () => undefined }));

  it("a page file that is gone after a deploy offers Reload, not Try again", async () => {
    const h = await html("Loading chunk 4821 failed.\n(error: https://podway.io/_next/static/chunks/4821.js)");
    expect(h).toContain("Podway was updated");
    expect(h).not.toContain("Try again");
  });
  it("any other error keeps Try again", async () => {
    expect(await html("x is undefined")).toContain("Try again");
  });
});
