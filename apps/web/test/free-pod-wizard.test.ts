import { describe, it, expect, vi } from "vitest";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/** Free alpha Mini (owner, 2026-10-08): the wizard says "free" ONLY when billing would not charge —
 * billing on and the pod keeps the account within its free RAM budget (dunning.ts). A carded account
 * keeps its grandfathered free pod (billing.ts freePodGb), so the page passes that as freeRamGb. */
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/actions", () => ({ launchPod: vi.fn() }));
vi.mock("@/lib/billing-actions", () => ({ askCardsWork: vi.fn() }));
vi.mock("@/components/add-card-dialog", () => ({ default: () => "ADD-CARD-BUTTON" }));
vi.mock("@/components/github-repo-field", () => ({ GithubRepoField: () => null }));
vi.mock("@/components/public-repo-field", () => ({ PublicRepoField: () => "PUBLIC-LINK-FIELD" }));

// The test transform uses the classic JSX runtime (React.createElement), so expose React globally.
(globalThis as { React?: unknown }).React = React;
const { default: LaunchConfigure } = await import("@/components/launch-configure");

const render = (over: Record<string, unknown>) =>
  renderToStaticMarkup(
    createElement(LaunchConfigure, {
      env: "uptime-kuma", secrets: [], minSize: "mini", agentIds: ["claude-code"], enabled: true, oss: false,
      ram: { used: 0, cap: 1, unlimited: false }, billingEnabled: true, hasCard: false, freeRamGb: 1, ...over,
    } as never),
  );

describe("free alpha Mini in the launch wizard", () => {
  it("a no-card account's first Mini is offered free", () => {
    expect(render({})).toContain('text-success">Free</p>');
  });
  it("a carded early-access account's first Mini is free too, without the no-card line", () => {
    const html = render({ hasCard: true, ram: { used: 0, cap: 64, unlimited: false } });
    expect(html).toContain("Free during early access");
    expect(html).not.toContain('text-success">Free</p>');
  });
  it("never says free with a card past early access, a second pod, or billing off", () => {
    expect(render({ hasCard: true, freeRamGb: 0 })).not.toContain("Free during early access");
    expect(render({ ram: { used: 1, cap: 1, unlimited: false } })).not.toContain("Free during early access");
    expect(render({ billingEnabled: false })).not.toContain("Free during early access");
  });
  it("shows the env's size note under the size picker (Twenty on Small, 2026-10-11)", () => {
    expect(render({ sizeNote: "Twenty runs slowly on Small." })).toContain("Twenty runs slowly on Small.");
    expect(render({})).not.toContain("runs slowly");
  });
});

// create-wizard-v1 (owner, 2026-10-18): a free-path user (no card, billing on) sees no credit, "card" or
// "Billing" in the create flow, and the default size is the biggest free one. Size cards show prices (QA F15).
describe("a free-path user sees no money (create-wizard-v1)", () => {
  const free = (over: Record<string, unknown> = {}) =>
    render({ env: "nextjs-starter", minSize: undefined, ram: { used: 0, cap: 2, unlimited: false }, freeRamGb: 2, ...over });
  // QA F15 (owner-approved, 2026-11-23): each size card shows its monthly price, next to its "Free" note.
  it("no credit, no card, no Billing on the first screen; size cards show their price; Small is preselected and free", () => {
    const html = free();
    expect(html).not.toMatch(/credit|Billing/);
    expect(html).toMatch(/Small.*\$7<span[^>]*>\/mo/s);
    expect(html).not.toMatch(/add a card/i);
    expect(html).toContain('text-success">Free</p>');
    expect(html).toMatch(/aria-pressed="true"[^>]*>(?:(?!<button).)*Small/s);
  });
  it("a carded user still sees prices", () => {
    expect(free({ hasCard: true, freeRamGb: 0, ram: { used: 0, cap: 64, unlimited: false } })).toMatch(/\$\d+/);
  });
  it("the free pod is in use: says so plainly, offers a card, never says Free", () => {
    const html = free({ freePodTaken: true });
    expect(html).toContain("Your free pod is in use. Add a card to create more.");
    expect(html).not.toContain('text-success">Free</p>');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Create my pod<\/button>/);
  });
});

// The free pod needs a card (owner, 2026-12-13; shared/tiers.ts freePodNeedsCard): a no-card account past the
// cutoff has a 0 GB budget, sees its free pod as free once a card is added, and cannot create until then.
describe("free pod needs a card (PODWAY_FREE_POD_NEEDS_CARD_FROM)", () => {
  const past = (over: Record<string, unknown> = {}) =>
    render({ env: "nextjs-starter", minSize: undefined, ram: { used: 0, cap: 0, unlimited: false }, freeRamGb: 2, cardRequired: true, ...over });
  it("says add a card to start the free pod, and Create stays disabled", () => {
    const html = past();
    expect(html).toContain("Add a card to start your free pod");
    expect(html).toContain("It verifies your account. We won&#x27;t charge it for your free pod.");
    expect(html).not.toContain('text-success">Free</p>');
    expect(html).not.toMatch(/card is required/i);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Create my (free )?pod<\/button>/);
    expect(html).not.toContain("needs more memory");
  });
  it("once the card is on file the free pod is plainly free", () => {
    const html = past({ hasCard: true, ram: { used: 0, cap: 64, unlimited: false } });
    expect(html).toContain("Free during early access");
    expect(html).not.toContain("Add a card to start");
  });
});

// Stripe limits our account, so its card form cannot load (owner, 2026-12-30): say so, offer no card button.
describe("cards are paused", () => {
  const full = { used: 2, cap: 2, unlimited: false };
  it.each([
    ["a size that costs money", { env: "twenty", minSize: "s", initialSize: "m", ram: { used: 0, cap: 2, unlimited: false }, freeRamGb: 2 }],
    ["the free pod is in use", { freePodTaken: true, ram: full, freeRamGb: 2 }],
    ["an account past the card cutoff", { env: "nextjs-starter", minSize: undefined, ram: { used: 0, cap: 0, unlimited: false }, freeRamGb: 2, cardRequired: true }],
  ])("%s: no Add card button, says paused", (_name, over) => {
    expect(render(over)).toContain("ADD-CARD-BUTTON"); // the same screen offers it when cards work
    const html = render({ ...over, cardsPaused: { asked: false } });
    expect(html).not.toContain("ADD-CARD-BUTTON");
    expect(html).not.toMatch(/add a card/i);
    expect(html).toContain("Card payments are paused for now.");
  });
  it("signed in: offers to tell them; already asked: says so; signed out: text only", () => {
    const medium = { env: "twenty", minSize: "s", initialSize: "m", ram: { used: 0, cap: 2, unlimited: false }, freeRamGb: 2 };
    expect(render({ ...medium, cardsPaused: { asked: false } })).toContain("Tell me when cards work");
    expect(render({ ...medium, cardsPaused: { asked: true } })).toContain("email you when cards work.");
    expect(render({ ...medium, cardsPaused: { asked: false }, signInHref: "/signin?next=x" })).not.toContain("Tell me when cards work");
  });
  it("a free pod shows nothing about cards", () => {
    expect(render({ cardsPaused: { asked: false } })).not.toContain("Card payments");
  });
});

// create-wizard-v1 PR 2: "Name it" is ONE screen — name, the env's own inputs, a closed "More options"
// (size + agents), and "Create my pod". No Next/Back, no Review step, no "1 / 3" counter.
describe("the Name it screen (create-wizard-v1)", () => {
  const html = render({ env: "nextjs-starter", minSize: undefined, ram: { used: 0, cap: 2, unlimited: false }, freeRamGb: 2 });
  it("is one screen with Create my (free) pod and no step buttons", () => {
    // A free first pod says so on the button (GTM, 2026-10-24).
    expect(html).toMatch(/<button[^>]*>Create my free pod<\/button>/);
    expect(html).not.toMatch(/>(Next|Back)<\/button>/);
    expect(html).not.toContain("Review");
    expect(html).not.toMatch(/\d \/ \d/);
  });
  it("keeps size and agent under a closed More options that names the current choice", () => {
    expect(html).toMatch(/<details(?![^>]*\bopen\b)[^>]*>/);
    expect(html).toContain("More options");
    expect(html).toMatch(/More options<\/span>.*>Small pod<\/span>.*>Claude Code<\/span>/s); // chips
    expect(html).toContain("Pod size");
  });
  it("offers no T3 Control at create (owner: not supported yet)", () => {
    expect(html).not.toContain('aria-label="Control"');
    expect(html).not.toContain("T3 Code");
  });
  it("asks for the public link under the name, before More options", () => {
    const pub = render({ env: "public-project", publicRepo: true });
    expect(pub.indexOf("PUBLIC-LINK-FIELD")).toBeGreaterThan(pub.indexOf("pod-name"));
    expect(pub.indexOf("PUBLIC-LINK-FIELD")).toBeLessThan(pub.indexOf("More options"));
    expect(pub).not.toContain("to continue."); // the link field says what to do; no second line
  });
});

// QA F15: /start?app=twenty with Medium picked stacked "Medium costs $12/month and needs a card" AND "This 4 GB pod
// needs more memory than you have left" for a visitor with no account. The quota line is for pods you run.
describe("the memory-quota line (QA F15)", () => {
  const medium = (over: Record<string, unknown> = {}) =>
    render({ env: "twenty", minSize: "s", initialSize: "m", ram: { used: 0, cap: 2, unlimited: false }, freeRamGb: 2, ...over });
  it("a signed-out visitor sees the price line, not the quota line", () => {
    const html = medium({ signInHref: "/signin?next=x" });
    expect(html).toContain("Medium costs $12/month and needs a card.");
    expect(html).not.toContain("needs more memory");
  });
  it("a signed-in account with no pods running sees no quota line either", () => {
    expect(medium()).not.toContain("needs more memory");
  });
  it("an account whose running pods use the memory still gets it", () => {
    expect(medium({ ram: { used: 2, cap: 2, unlimited: false } })).toContain("needs more memory than you have left");
  });
});

// QA F02: the landing card and the create page must say the same thing about a Small app (Twenty): the card said
// "From $7/mo" while the create page offered it "Free · no card needed" (now just "Free").
describe("landing app card vs the create page (QA F02)", async () => {
  const { LINEUP, freeToStart } = await import("@/app/selfhost/selfhost-lineup");
  const { FREE_POD_LABEL } = await import("@/lib/pricing-catalog");
  const { earlyAccessFreeGb } = await import("@podway/shared/tiers");
  const freeGb = earlyAccessFreeGb(null, new Date());
  it("every lineup app on Mini or Small is free to start, and the create page shows the card's exact words", () => {
    for (const app of LINEUP.filter((a) => a.minSize === "mini" || a.minSize === "s")) {
      expect(freeToStart(app, freeGb), app.slug).toBe(true);
      const html = render({ env: app.slug, minSize: app.minSize, ram: { used: 0, cap: freeGb, unlimited: false }, freeRamGb: freeGb, signInHref: "/signin" });
      expect(html, app.slug).toContain(FREE_POD_LABEL);
    }
  });
  it("a Medium-minimum app is not free to start", () => {
    expect(freeToStart({ minSize: "m" }, freeGb)).toBe(false);
  });
});
