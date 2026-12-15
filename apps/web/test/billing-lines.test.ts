import { describe, it, expect } from "vitest";
import { billingLines } from "@/lib/billing-lines";
import { priceForRamGb } from "@/lib/pricing-catalog";
import { POD_TIERS } from "@podway/shared/tiers";

// A real user saw their free pod listed at list price ($7/mo for Small) on the billing page (owner,
// 2026-12-14). The free pod — the one billing never charges for — must read Free and cost $0.
describe("billingLines", () => {
  const pods = [
    { id: "small", name: "Small one", size: "s" as const, status: "running" },
    { id: "big", name: "Big one", size: "l" as const, status: "running" },
  ];

  it("shows the account's free pod as Free at $0 and keeps it out of the total", () => {
    const lines = billingLines(pods, { offer: "creator-evan", createdAt: new Date() });
    const small = lines.find((l) => l.slug === "small")!;
    expect(small).toMatchObject({ free: true, usd: 0 });
    const bigUsd = priceForRamGb(POD_TIERS.l.memoryGb)!;
    expect(lines.find((l) => l.slug === "big")).toMatchObject({ free: false, usd: bigUsd });
    expect(lines.reduce((s, l) => s + l.usd, 0)).toBe(bigUsd);
  });

  it("a pod too big for the free size is never free", () => {
    const lines = billingLines([pods[1]], { offer: "creator-evan", createdAt: new Date() });
    expect(lines[0]).toMatchObject({ free: false });
    expect(lines[0]!.usd).toBeGreaterThan(0);
  });
});
