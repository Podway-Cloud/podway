import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FREE_OFFER, FREE_OFFER_SHORT } from "../lib/free-offer";
import { EARLY_ACCESS_FREE_SIZE, earlyAccessFreeGb, POD_TIERS } from "@podway/shared/tiers";

// F01 (owner, 2026-11-23): the free offer is ONE sentence, the same size and duration everywhere.
const root = new URL("..", import.meta.url).pathname;
const read = (p: string) => readFileSync(join(root, p), "utf8");

describe("the free offer is worded one way", () => {
  it("is the owner's sentence, and names the size billing actually never charges for", () => {
    expect(FREE_OFFER).toBe("During early access, one Small pod is free.");
    expect(FREE_OFFER_SHORT).toBe("One Small pod free during early access");
    expect(earlyAccessFreeGb(null, new Date())).toBe(POD_TIERS[EARLY_ACCESS_FREE_SIZE].memoryGb);
  });

  it("home, Terms, /business and /agent-computer render the shared constant", () => {
    for (const f of [
      "app/selfhost/selfhost-landing.tsx",
      "app/terms/page.tsx",
      "app/business/business-landing.tsx",
      "app/business/business-hero.tsx",
      "app/landing-agent-computer.tsx",
      "app/start/page.tsx",
    ]) expect(read(f), f).toMatch(/\{FREE_OFFER\}|\$\{FREE_OFFER\}/);
  });

  it("the docs billing page says the same sentence", () => {
    expect(read("content/docs/billing/index.mdx")).toContain(`**${FREE_OFFER}**`);
  });

  // Owner, 2026-12-13: public copy never mentions a card for the free pod — neither "no card" nor "card required".
  // Since 2026-12-16 the free pod needs none, so the docs and Terms §8 may not ask for one either (#978).
  it("no public copy talks about a card for the free pod", () => {
    const noCard = /no card needed|needs no card|no card\.|, no card|without a card|Free · no card|card is required|card required|adds? a card to start (it|their|your free)/i;
    // CARD_FOR_FREE_POD: the create page shows it only while PODWAY_FREE_POD_NEEDS_CARD_FROM is set.
    const allowed = new Set(["lib/pricing-catalog.ts"]);
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const n of readdirSync(join(root, dir))) {
        const p = join(dir, n);
        if (statSync(join(root, p)).isDirectory()) walk(p);
        else if (/\.(tsx?|mdx)$/.test(n))
          read(p).split("\n").forEach((line, i) => {
            if (noCard.test(line) && !allowed.has(p) && !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line)) hits.push(`${p}:${i + 1}: ${line.trim().slice(0, 120)}`);
          });
      }
    };
    for (const d of ["app", "components", "lib", "content"]) walk(d);
    expect(hits).toEqual([]);
  });

  it("no page keeps an old wording (for life, a Mini, first app/pod/computer free)", () => {
    const old = /for life|first app on a Mini|Mini pod is free|first (app|pod|computer) (is )?free|first one (is )?free|First (app|pod|computer|one) free|free first (app|pod)/i;
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const n of readdirSync(join(root, dir))) {
        const p = join(dir, n);
        if (statSync(join(root, p)).isDirectory()) walk(p);
        else if (/\.(tsx?|mdx)$/.test(n)) {
          read(p).split("\n").forEach((line, i) => {
            // Code comments and the partner-offer labels (a separate, per-link deal) are not the offer.
            if (old.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line)) hits.push(`${p}:${i + 1}: ${line.trim().slice(0, 120)}`);
          });
        }
      }
    };
    for (const d of ["app", "components", "lib", "content"]) walk(d);
    expect(hits).toEqual([]);
  });
});
