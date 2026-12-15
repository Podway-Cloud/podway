import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// /agent-computer fact checks (2026-12-06): prices come from tiers.ts, the login warning names the real
// schedule (login-reminders.ts: 7/3/2/1 days, a link to reconnect), Autopilot is opt-in (relentless_wake
// defaults false), and the page carries the same large social card as the other landings.
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const landing = read("../app/landing-agent-computer.tsx");
const page = read("../app/agent-computer/page.tsx");

describe("/agent-computer copy matches the product", () => {
  it("never hardcodes a dollar price", () => {
    expect(landing).not.toMatch(/\$\d+\/month/);
    expect(landing).not.toMatch(/price: "\d+"/);
    expect(landing).toContain("PRICING_TIERS[0].monthlyUsd");
  });

  it("says how the login warning really works, and that Autopilot is opt-in", () => {
    expect(landing).not.toMatch(/one-click reconnect|keeps you signed in/i);
    expect(landing).toContain("7, 3, 2 and 1 day ahead");
    expect(landing).toContain("Autopilot, if you turn it on");
  });

  it("states the free offer next to the prices, and has a large social card", () => {
    expect(landing).toMatch(/\{FREE_OFFER\}/);
    expect(landing).not.toMatch(/free credit<\/strong> when you add a card/);
    expect(page).toContain('card: "summary_large_image"');
  });
});
