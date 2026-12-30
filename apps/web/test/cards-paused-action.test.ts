import { afterEach, describe, expect, it, vi } from "vitest";

/** While Stripe limits our account nobody can save a card: a tab opened before the switch must get the reason,
 * and no SetupIntent may be made at Stripe (owner, 2026-12-30). */
const createSetupIntent = vi.fn(async () => ({ clientSecret: "cs" }));
const saveAsk = vi.fn(async () => undefined);
let paused = true;
let signedIn = true;
vi.mock("@/lib/session", () => ({ requireUser: async () => { if (!signedIn) throw new Error("NEXT_REDIRECT"); return { id: "u1", email: "a@example.com" }; }, editionOss: () => false }));
vi.mock("@/lib/pod-service", () => ({ getBillingService: () => ({ createSetupIntent, askCardsWork: saveAsk }), getPodService: vi.fn() }));
vi.mock("@/lib/billing-sync", () => ({ syncOwnerBilling: vi.fn() }));
vi.mock("@podway/control-plane", () => ({ billingMockCharges: () => paused, stripeConfigured: () => true, stripePublishableKey: () => "pk" }));
const { askCardsWork, startAddCard } = await import("@/lib/billing-actions");

afterEach(() => createSetupIntent.mockClear());

describe("startAddCard", () => {
  it("refuses while cards are paused and never calls Stripe", async () => {
    paused = true;
    expect(await startAddCard()).toEqual({ error: "Card payments are paused for now. Your free pod keeps working." });
    expect(createSetupIntent).not.toHaveBeenCalled();
  });
  it("works again when the switch is off", async () => {
    paused = false;
    expect(await startAddCard()).toMatchObject({ clientSecret: "cs" });
  });
});

describe("askCardsWork", () => {
  it("saves what a signed-in person wanted, and refuses unknown values and signed-out callers", async () => {
    expect(await askCardsWork("m")).toEqual({ ok: true });
    expect(saveAsk).toHaveBeenCalledWith("u1", "m");
    saveAsk.mockClear();
    expect(await askCardsWork("<b>x</b>")).toEqual({ ok: false });
    signedIn = false;
    await expect(askCardsWork("m")).rejects.toThrow("NEXT_REDIRECT");
    expect(saveAsk).not.toHaveBeenCalled();
  });
});
