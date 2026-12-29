import { describe, it, expect, vi, beforeEach } from "vitest";

/** 2026-12-29: a suspended crypto miner pressed Resume and mined for another day. */
const wake = vi.fn(async () => undefined);
const accountDenied = vi.fn(async (_id: string) => false);
const editionOss = vi.fn(() => false);
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({ editionOss: () => editionOss(), requireUser: async () => ({ id: "u1", email: "u@example.com" }) }));
vi.mock("@/lib/free-pod-risk", () => ({ accountDenied: (id: string) => accountDenied(id), freePodHold: vi.fn() }));
vi.mock("@/lib/pod-service", () => ({ getPodService: () => ({ wake }), getBillingService: () => ({}) }));
vi.mock("@/lib/account-limits", () => ({ accountRamCapGb: async () => 2 }));
vi.mock("@/lib/billing-sync", () => ({ syncOwnerBilling: async () => undefined }));

const { wakePod } = await import("@/lib/actions");
const { ACCOUNT_RESUME_BLOCKED } = await import("@/lib/pod-copy");

describe("Resume on a denied account", () => {
  beforeEach(() => vi.clearAllMocks());

  it("is refused and the pod is not started", async () => {
    accountDenied.mockResolvedValueOnce(true);
    expect(await wakePod("p1")).toEqual({ error: ACCOUNT_RESUME_BLOCKED });
    expect(wake).not.toHaveBeenCalled();
  });

  it("works for every other account, and self-host never asks", async () => {
    expect(await wakePod("p1")).toBeUndefined();
    editionOss.mockReturnValue(true);
    expect(await wakePod("p1")).toBeUndefined();
    expect(accountDenied).toHaveBeenCalledTimes(1);
    expect(wake).toHaveBeenCalledTimes(2);
  });
});
