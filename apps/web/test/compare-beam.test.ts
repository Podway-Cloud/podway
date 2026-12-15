import { describe, it, expect, vi } from "vitest";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.stubGlobal("React", React); // the test transform compiles JSX with the classic runtime
const { BlogBody } = await import("@/components/blog-body");
const { COMPARE_BEAM } = await import("@/lib/compare-beam");
const { FREE_OFFER } = await import("@/lib/free-offer");

// /compare/beam ships GTM's owner-approved text word for word (2026-12-06) and follows the content rulebook.
const html = renderToStaticMarkup(React.createElement(BlogBody, { body: COMPARE_BEAM.body }));
const text = html.replace(/<[^>]+>/g, " ");

describe("/compare/beam copy", () => {
  it("leads with GTM's plain answer and renders clean (no stray markdown)", () => {
    expect(COMPARE_BEAM.body.startsWith("Beam and Podway both give Claude Code a cloud computer that stays on.")).toBe(true);
    expect(text).not.toMatch(/\*\*|`|###/);
    expect(html).toContain("<code>beam</code>");
  });

  it("walks the first ten minutes as numbered steps (6 on Beam, 3 on Podway)", () => {
    const lists = [...html.matchAll(/<ol[^>]*>([\s\S]*?)<\/ol>/g)].map((m) => (m[1]!.match(/<li>/g) ?? []).length);
    expect(lists).toEqual([6, 3]);
  });

  it("has the 5 approved table rows (no GPU row), prices from POD_TIERS, and the free offer", () => {
    expect((html.match(/<tbody>[\s\S]*<\/tbody>/)?.[0].match(/<tr/g) ?? []).length).toBe(5);
    expect(text).not.toMatch(/GPU|Web preview/);
    expect(text).toContain("$12/month, flat");
    expect(text).toContain(`2 vCPU and 4 GB is $12 a month, and pods start at $4.`);
    expect(text).toContain(FREE_OFFER);
    expect(text).not.toMatch(/card/i);
    expect(text).not.toMatch(/compliance|SOC ?2|HIPAA/i);
  });

  it("closes on 'Which one I'd pick', not a Pick Beam / Pick Podway pair", () => {
    expect(html).toContain("Which one I&#x27;d pick</h2>");
    expect(text).not.toMatch(/Pick (Beam|Podway)/);
  });

  it("links its sources inline and ships no end sources list", () => {
    for (const href of ["https://www.beam.cloud/pricing", "https://www.beam.cloud/blog/claude-code-cloud", "https://docs.beam.cloud/"]) {
      expect(html).toContain(`href="${href}"`);
    }
    expect("sources" in COMPARE_BEAM).toBe(false);
  });

  it("keeps the rulebook's never-claims out: no em dashes, no self-service restore, no hosting provider", () => {
    expect(text).not.toContain("—");
    expect(text).not.toMatch(/restore it yourself|self-service restore/i);
    expect(text).not.toMatch(/\b(OVH|Hetzner|Fly\.io|Incus|AWS|DigitalOcean)\b/i);
    expect(text).toMatch(/restored by us on request/);
  });

  it("carries the CTA ref, the free offer in the CTA line, and the checked date", () => {
    expect(COMPARE_BEAM.cta.href).toMatch(/^\/start\?(.+&)?ref=compare-beam$/);
    expect(COMPARE_BEAM.ctaLine).toMatch(new RegExp(`${FREE_OFFER.replace(/\./g, "\\.")}$`));
    expect(COMPARE_BEAM.checked).toBe("2026-12-06");
  });
});
