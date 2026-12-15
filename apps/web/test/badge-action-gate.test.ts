import { describe, it, expect, vi, beforeEach } from "vitest";

/** setPodBadge ("Made with Podway" badge toggle) refuses at runtime: signed-out → throws before any
 * write; self-host → refused (cloud-only surface); a signed-in owner reaches PodService.setBadge,
 * which itself checks the pod is theirs (owned()). */
const requireUser = vi.fn<() => Promise<{ id: string }>>();
const editionOss = vi.fn<() => boolean>();
const setBadge = vi.fn<(owner: string, slug: string, on: boolean) => Promise<void>>();

vi.mock("@/lib/session", async (orig) => ({
  ...(await orig<typeof import("@/lib/session")>()),
  requireUser: () => requireUser(),
  editionOss: () => editionOss(),
}));
vi.mock("@/lib/pod-service", async (orig) => ({
  ...(await orig<typeof import("@/lib/pod-service")>()),
  getPodService: () => ({ setBadge }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const { setPodBadge } = await import("@/lib/actions");

beforeEach(() => {
  vi.clearAllMocks();
  editionOss.mockReturnValue(false);
  setBadge.mockResolvedValue(undefined);
});

describe("setPodBadge gate", () => {
  it("signed out → rejects and never writes", async () => {
    requireUser.mockRejectedValue(new Error("NEXT_REDIRECT"));
    await expect(setPodBadge("shop", false)).rejects.toThrow("NEXT_REDIRECT");
    expect(setBadge).not.toHaveBeenCalled();
  });

  it("self-host → refused, never writes", async () => {
    requireUser.mockResolvedValue({ id: "u1" });
    editionOss.mockReturnValue(true);
    expect(await setPodBadge("shop", true)).toEqual({ error: "Not available in self-host." });
    expect(setBadge).not.toHaveBeenCalled();
  });

  it("signed-in owner → writes as THAT user (ownership checked by the service)", async () => {
    requireUser.mockResolvedValue({ id: "u1" });
    expect(await setPodBadge("shop", false)).toBeUndefined();
    expect(setBadge).toHaveBeenCalledWith("u1", "shop", false);
  });
});
