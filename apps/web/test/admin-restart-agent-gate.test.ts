import { describe, it, expect, vi, beforeEach } from "vitest";

// Runtime gate test (testing-standards): adminRestartAgent restarts SOMEONE ELSE's agent, so it must
// refuse when requireAdmin rejects and never reach the pod.
const requireAdmin = vi.fn<() => Promise<{ id: string }>>();
const adminRestartAgent = vi.fn<(id: string) => Promise<{ ok: boolean; error?: string }>>();

vi.mock("@/lib/access", () => ({ requireAdmin: () => requireAdmin() }));
vi.mock("@/lib/pod-service", () => ({ getPodService: () => ({ adminRestartAgent }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const actions = await import("@/lib/admin-pod-actions");

describe("adminRestartAgent", () => {
  beforeEach(() => {
    adminRestartAgent.mockReset();
    adminRestartAgent.mockResolvedValue({ ok: true });
  });

  it("refuses a non-admin and never restarts anything", async () => {
    requireAdmin.mockRejectedValue(new Error("NEXT_REDIRECT"));
    await expect(actions.adminRestartAgent("pod-1")).rejects.toThrow();
    expect(adminRestartAgent).not.toHaveBeenCalled();
  });

  it("an admin restarts the pod's agent and gets the pod's own failure back", async () => {
    requireAdmin.mockResolvedValue({ id: "admin1" });
    expect(await actions.adminRestartAgent("pod-1")).toBeUndefined();
    expect(adminRestartAgent).toHaveBeenCalledWith("pod-1");
    adminRestartAgent.mockResolvedValue({ ok: false, error: "no agent window" });
    expect(await actions.adminRestartAgent("pod-1")).toEqual({ error: "no agent window" });
  });
});
