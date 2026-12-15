import { describe, it, expect, vi } from "vitest";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.stubGlobal("React", React); // the test transform compiles JSX with the classic runtime
const { BlogBody } = await import("@/components/blog-body");
const { COMPARE_PIKAPODS } = await import("@/lib/compare-pikapods");

// /compare/pikapods follows the content rulebook (docs/runbooks/content-rulebook.md) like a blog post.
const body = COMPARE_PIKAPODS.body({ apps: 42, smallApps: 16 });
const text = renderToStaticMarkup(React.createElement(BlogBody, { body })).replace(/<[^>]+>/g, " ");

describe("/compare/pikapods copy", () => {
  it("leads with the bolded answer and renders clean (no stray markdown)", () => {
    expect(body.startsWith("**PikaPods is the cheaper host.")).toBe(true);
    expect(text).not.toMatch(/\*\*|`/);
  });

  it("puts the catalog counts and prices from the repo into the table", () => {
    expect(text).toContain("From $4/month, $7 for 16 of the 42 apps.");
    expect(text).toContain("42 apps");
  });

  it("keeps the rulebook's never-claims out: no em dashes, no self-service restore, no hosting provider", () => {
    expect(text).not.toContain("—");
    expect(text).not.toMatch(/restore it yourself|self-service restore/i);
    expect(text).not.toMatch(/\b(OVH|Hetzner|Fly\.io|Incus|AWS|DigitalOcean)\b/i);
    expect(text).toMatch(/restores on request/);
  });

  it("stays inside a decision post's 600-word limit (the approved text is ~375; never pad it)", () => {
    const words = text.split(/\s+/).filter(Boolean).length;
    expect(words).toBeLessThanOrEqual(600);
  });
});
