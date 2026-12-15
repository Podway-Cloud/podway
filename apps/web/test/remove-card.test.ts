import { describe, it, expect, vi, beforeEach } from "vitest";

// removeCard tells billing whether the account has pods (owner, 2026-12-14): a pod that isn't deleted
// means the account must keep a card, so detachPaymentMethod refuses the only one.
const detachPaymentMethod = vi.fn<(id: string, o?: { hasPods?: boolean }) => Promise<void>>();
const listPods = vi.fn<(id: string) => Promise<{ status: string }[]>>();

vi.mock("@/lib/session", () => ({ editionOss: () => false, requireUser: async () => ({ id: "u1", email: "u@x" }) }));
vi.mock("@/lib/pod-service", () => ({
  getBillingService: () => ({ detachPaymentMethod }),
  getPodService: () => ({ listPods }),
}));
vi.mock("@podway/control-plane", () => ({ stripeConfigured: () => true, stripePublishableKey: () => "pk_test_x" }));
vi.mock("@/lib/billing-sync", () => ({ syncOwnerBilling: vi.fn() }));

const { removeCard } = await import("@/lib/billing-actions");

describe("removeCard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    detachPaymentMethod.mockResolvedValue(undefined);
  });

  it("passes hasPods when the account has a live or suspended pod, and returns billing's refusal", async () => {
    listPods.mockResolvedValue([{ status: "gone" }, { status: "suspended" }]);
    detachPaymentMethod.mockRejectedValue(new Error("This is your only card. Add another card first, or delete your pods."));
    expect(await removeCard()).toEqual({ ok: false, error: "This is your only card. Add another card first, or delete your pods." });
    expect(detachPaymentMethod).toHaveBeenCalledWith("u1", { hasPods: true });
  });

  it("deleted pods don't count", async () => {
    listPods.mockResolvedValue([{ status: "gone" }, { status: "destroyed" }]);
    expect(await removeCard()).toEqual({ ok: true });
    expect(detachPaymentMethod).toHaveBeenCalledWith("u1", { hasPods: false });
  });
});
