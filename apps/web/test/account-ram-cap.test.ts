import { describe, it, expect, vi, beforeEach } from "vitest";

// Run with PROD's free budget (PODWAY_ACCOUNT_RAM_GB=1, one Mini) so the lead pass is visible.
vi.hoisted(() => {
  process.env.PODWAY_ACCOUNT_RAM_GB = "1";
});
import { ACCOUNT_RAM_GB, CARDED_RAM_GB } from "@podway/shared/tiers";

/**
 * The account RAM budget gate (apps/web/lib/account-limits.ts) is what decides whether the
 * "Create a pod" button is enabled. Before this, a flat ACCOUNT_RAM_GB cap hard-blocked a
 * carded user with credit (velsa: "current users should be able to create a pod when they have
 * credit", 2026-09-14). The fix: a user WITH a card gets the higher CARDED_RAM_GB budget.
 * This locks the branch logic so the block can't silently come back.
 */

const isAdmin = vi.fn<(email: string) => boolean>();
const editionOss = vi.fn<() => boolean>();
const stripeConfigured = vi.fn<() => boolean>();
const getAccount = vi.fn<() => Promise<{ hasCard: boolean; creditCents?: number }>>();
const listPods = vi.fn<() => Promise<{ status: string }[]>>();
const getAccountRef = vi.fn<() => Promise<string | null>>();
const accountOffer = vi.fn<() => Promise<string | null>>();

vi.mock("@/lib/access-rules", () => ({ isAdmin: (e: string) => isAdmin(e) }));
vi.mock("@/lib/session", () => ({ editionOss: () => editionOss() }));
vi.mock("@/lib/pod-service", () => ({ getBillingService: () => ({ getAccount }), getPodService: () => ({ listPods }) }));
vi.mock("@podway/control-plane", () => ({ stripeConfigured: () => stripeConfigured() }));
const createdAt = vi.fn<() => Date | null>(() => null);
const metaFails = vi.fn<() => boolean>(() => false);
vi.mock("@/lib/attribution", () => ({
  accountMeta: async () => {
    if (metaFails()) throw new Error("db down");
    return { ref: await getAccountRef(), offer: await accountOffer(), createdAt: createdAt() };
  },
}));

const { accountRamCapGb, freePodTaken, ACCOUNT_CHECK_FAILED } = await import("@/lib/account-limits");

describe("accountRamCapGb", () => {
  beforeEach(() => {
    isAdmin.mockReturnValue(false);
    editionOss.mockReturnValue(false);
    stripeConfigured.mockReturnValue(true);
    getAccount.mockResolvedValue({ hasCard: false });
    getAccountRef.mockResolvedValue(null);
    accountOffer.mockResolvedValue(null);
  });

  it("a no-card selfh.st tile visitor or insider may run one Small; a partner one Medium", async () => {
    getAccountRef.mockResolvedValue("selfhst-tile-memos");
    expect(await accountRamCapGb("u1", "t@example.com")).toBe(2);
    getAccountRef.mockResolvedValue("hn");
    accountOffer.mockResolvedValue("selfhst-insider");
    expect(await accountRamCapGb("u1", "i@example.com")).toBe(2);
    accountOffer.mockResolvedValue("noted-jeremy");
    expect(await accountRamCapGb("u1", "j@example.com")).toBe(4);
  });

  it("gives a no-card campaign lead (ref email-*) room for one Small, and nobody else", async () => {
    getAccountRef.mockResolvedValue("email-miron");
    expect(ACCOUNT_RAM_GB).toBe(1);
    expect(await accountRamCapGb("u1", "lead@example.com")).toBe(2);
    getAccountRef.mockResolvedValue("selfhost-landing");
    expect(await accountRamCapGb("u1", "user@example.com")).toBe(ACCOUNT_RAM_GB);
    getAccount.mockResolvedValue({ hasCard: true });
    getAccountRef.mockResolvedValue("email-miron");
    expect(await accountRamCapGb("u1", "lead@example.com")).toBe(CARDED_RAM_GB); // a card still wins
  });

  it("free pod needs a card: a no-card account created after PODWAY_FREE_POD_NEEDS_CARD_FROM may run nothing", async () => {
    vi.stubEnv("PODWAY_FREE_POD_NEEDS_CARD_FROM", "2026-12-13T00:00:00Z");
    try {
      createdAt.mockReturnValue(new Date("2026-12-20T00:00:00Z"));
      expect(await accountRamCapGb("u1", "new@example.com")).toBe(0);
      getAccountRef.mockResolvedValue("email-miron"); // not even a lead pass
      expect(await accountRamCapGb("u1", "new@example.com")).toBe(0);
      getAccount.mockResolvedValue({ hasCard: true });
      expect(await accountRamCapGb("u1", "new@example.com")).toBe(CARDED_RAM_GB); // the card unlocks it
      getAccount.mockResolvedValue({ hasCard: false });
      getAccountRef.mockResolvedValue(null);
      createdAt.mockReturnValue(new Date("2026-12-01T00:00:00Z")); // an older account keeps the old budget
      expect(await accountRamCapGb("u1", "old@example.com")).toBe(ACCOUNT_RAM_GB);
    } finally {
      vi.unstubAllEnvs();
      createdAt.mockReturnValue(null);
    }
  });

  it("fails CLOSED when the account can't be read: a retryable error, never the old free budget", async () => {
    metaFails.mockReturnValue(true);
    try {
      await expect(accountRamCapGb("u1", "user@example.com")).rejects.toThrow(ACCOUNT_CHECK_FAILED);
      editionOss.mockReturnValue(true); // self-host never reads it
      expect(await accountRamCapGb("u1", "owner@example.com")).toBe(Infinity);
    } finally {
      metaFails.mockReturnValue(false);
    }
  });

  it("support-restored: a no-card account past the card cutoff may run (and resume) its free Small", async () => {
    vi.stubEnv("PODWAY_FREE_POD_NEEDS_CARD_FROM", "2026-12-13T00:00:00Z");
    try {
      createdAt.mockReturnValue(new Date("2026-12-20T00:00:00Z"));
      accountOffer.mockResolvedValue("support-restored");
      expect(await accountRamCapGb("u1", "back@example.com")).toBe(2);
      accountOffer.mockResolvedValue(null);
      expect(await accountRamCapGb("u1", "new@example.com")).toBe(0);
    } finally {
      vi.unstubAllEnvs();
      createdAt.mockReturnValue(null);
    }
  });

  it("is unbounded for an admin", async () => {
    isAdmin.mockReturnValue(true);
    expect(await accountRamCapGb("u1", "admin@podway.io")).toBe(Infinity);
  });

  it("is unbounded on self-host", async () => {
    editionOss.mockReturnValue(true);
    expect(await accountRamCapGb("u1", "owner@example.com")).toBe(Infinity);
  });

  it("is the free budget when billing is off (no Stripe)", async () => {
    stripeConfigured.mockReturnValue(false);
    expect(await accountRamCapGb("u1", "user@example.com")).toBe(ACCOUNT_RAM_GB);
  });

  it("is the higher carded budget for a user WITH a card", async () => {
    getAccount.mockResolvedValue({ hasCard: true });
    expect(await accountRamCapGb("u1", "user@example.com")).toBe(CARDED_RAM_GB);
  });

  it("is the free budget for a user WITHOUT a card", async () => {
    getAccount.mockResolvedValue({ hasCard: false });
    expect(await accountRamCapGb("u1", "user@example.com")).toBe(ACCOUNT_RAM_GB);
  });

  it("the e2e tight-budget switch is INERT without test login (it can never apply in production)", async () => {
    vi.stubEnv("PODWAY_E2E_TIGHT_RAM", "user@example.com=1");
    vi.stubEnv("PODWAY_TEST_LOGIN", "");
    expect(await accountRamCapGb("u1", "user@example.com")).toBe(ACCOUNT_RAM_GB);
    vi.stubEnv("PODWAY_TEST_LOGIN", "1");
    expect(await accountRamCapGb("u1", "user@example.com")).toBe(1);
    expect(await accountRamCapGb("u2", "other@example.com")).toBe(ACCOUNT_RAM_GB); // only that account
    vi.unstubAllEnvs();
  });

  it("falls back to the free budget if the billing lookup fails", async () => {
    getAccount.mockRejectedValue(new Error("stripe down"));
    expect(await accountRamCapGb("u1", "user@example.com")).toBe(ACCOUNT_RAM_GB);
  });

  it("carded budget is actually higher than the free budget", () => {
    expect(CARDED_RAM_GB).toBeGreaterThan(ACCOUNT_RAM_GB);
  });
});

describe("one free pod (create-wizard-v1, owner 2026-10-18)", () => {
  beforeEach(() => {
    isAdmin.mockReturnValue(false);
    editionOss.mockReturnValue(false);
    stripeConfigured.mockReturnValue(true);
    getAccount.mockResolvedValue({ hasCard: false, creditCents: 0 });
    listPods.mockResolvedValue([]);
  });

  it("no card, no credit: the first pod is allowed, a second is not — even when the first is suspended", async () => {
    expect(await freePodTaken("u1", "user@example.com")).toBe(false);
    listPods.mockResolvedValue([{ status: "running" }]);
    expect(await freePodTaken("u1", "user@example.com")).toBe(true);
    listPods.mockResolvedValue([{ status: "suspended" }]);
    expect(await freePodTaken("u1", "user@example.com")).toBe(true);
  });

  it("a failed or deleted pod never blocks a retry", async () => {
    listPods.mockResolvedValue([{ status: "error" }, { status: "destroyed" }]);
    expect(await freePodTaken("u1", "user@example.com")).toBe(false);
  });

  it("a card or credit unlocks more pods (and the higher budget)", async () => {
    listPods.mockResolvedValue([{ status: "running" }]);
    getAccount.mockResolvedValue({ hasCard: true, creditCents: 0 });
    expect(await freePodTaken("u1", "user@example.com")).toBe(false);
    getAccount.mockResolvedValue({ hasCard: false, creditCents: 500 }); // e.g. an admin grant
    expect(await freePodTaken("u1", "user@example.com")).toBe(false);
    expect(await accountRamCapGb("u1", "user@example.com")).toBe(CARDED_RAM_GB);
  });

  it("does not apply to admins, self-host, or billing off", async () => {
    listPods.mockResolvedValue([{ status: "running" }]);
    isAdmin.mockReturnValue(true);
    expect(await freePodTaken("u1", "admin@podway.io")).toBe(false);
    isAdmin.mockReturnValue(false);
    editionOss.mockReturnValue(true);
    expect(await freePodTaken("u1", "owner@example.com")).toBe(false);
    editionOss.mockReturnValue(false);
    stripeConfigured.mockReturnValue(false);
    expect(await freePodTaken("u1", "user@example.com")).toBe(false);
  });
});
