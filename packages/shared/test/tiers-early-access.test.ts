import { describe, expect, it, vi, afterEach } from "vitest";
import { earlyAccessFreeGb, freePodGb, freePodNeedsCard, noCardRamGb, offerRamGb } from "../src/tiers.js";

afterEach(() => vi.unstubAllEnvs());

describe("grandfathered early-access free pod", () => {
  const early = new Date("2026-10-01T00:00:00Z");
  it("during early access: a Mini (a Small for a lead link); none without a sign-up date", () => {
    expect(earlyAccessFreeGb(null, early)).toBe(2);
    expect(earlyAccessFreeGb("email-oct", early)).toBe(2);
    expect(earlyAccessFreeGb("selfhst-tile-memos", early)).toBe(2);
    expect(earlyAccessFreeGb(null, null)).toBe(0);
  });
  it("after early access ends: accounts created before keep it, new ones do not", () => {
    vi.stubEnv("PODWAY_EARLY_ACCESS_ENDED_AT", "2027-01-01T00:00:00Z");
    expect(earlyAccessFreeGb(null, early)).toBe(2);
    expect(earlyAccessFreeGb(null, new Date("2027-01-02T00:00:00Z"))).toBe(0);
  });
  it("a bigger claimed offer wins", () => {
    expect(freePodGb({ offer: "noted-jeremy", createdAt: early })).toBe(4);
  });
});

describe("free pod needs a card (owner, 2026-12-13)", () => {
  const before = new Date("2026-12-01T00:00:00Z");
  const after = new Date("2026-12-20T00:00:00Z");
  it("unset: the old no-card budget for everyone", () => {
    expect(freePodNeedsCard(after)).toBe(false);
    expect(noCardRamGb(null, 0, after)).toBeGreaterThan(0);
  });
  it("set: an account created at or after the cutoff has no no-card budget, offers and leads included", () => {
    vi.stubEnv("PODWAY_FREE_POD_NEEDS_CARD_FROM", "2026-12-13T00:00:00Z");
    expect(freePodNeedsCard(after)).toBe(true);
    expect(noCardRamGb(null, 0, after)).toBe(0);
    expect(noCardRamGb("email-batch-a", 4, after)).toBe(0);
    expect(noCardRamGb(null, 0, before)).toBeGreaterThan(0);
    expect(noCardRamGb(null, 0)).toBeGreaterThan(0); // no date: the old rule
    // The free pod itself stays free once the card is on file.
    expect(freePodGb({ createdAt: after })).toBe(2);
  });
  it("a support-restored account is exempt: a free Small with no card, never billed", () => {
    vi.stubEnv("PODWAY_FREE_POD_NEEDS_CARD_FROM", "2026-12-13T00:00:00Z");
    vi.stubEnv("PODWAY_EARLY_ACCESS_ENDED_AT", "2026-12-13T00:00:00Z");
    expect(freePodNeedsCard(after, "support-restored")).toBe(false);
    expect(noCardRamGb(null, 2, after, "support-restored")).toBeGreaterThanOrEqual(2);
    expect(freePodGb({ offer: "support-restored", createdAt: after })).toBe(2); // dunning's free pod
    expect(noCardRamGb(null, 4, after, "noted-jeremy")).toBe(0); // other offers still need the card
  });
});

describe("creator links skip the card step (owner, 2026-12-13)", () => {
  it("a creator-* offer account past the cutoff runs its free pod without a card; others still need one", () => {
    const prev = process.env.PODWAY_FREE_POD_NEEDS_CARD_FROM;
    process.env.PODWAY_FREE_POD_NEEDS_CARD_FROM = "2026-12-13T04:00:00Z";
    try {
      const late = new Date("2026-12-13T12:00:00Z");
      expect(freePodNeedsCard(late, "creator-mervin")).toBe(false);
      expect(noCardRamGb(null, offerRamGb("creator-mervin"), late, "creator-mervin")).toBeGreaterThanOrEqual(4);
      expect(freePodNeedsCard(late, null)).toBe(true);
      expect(noCardRamGb(null, 0, late, null)).toBe(0);
    } finally {
      if (prev === undefined) delete process.env.PODWAY_FREE_POD_NEEDS_CARD_FROM; else process.env.PODWAY_FREE_POD_NEEDS_CARD_FROM = prev;
    }
  });
});
