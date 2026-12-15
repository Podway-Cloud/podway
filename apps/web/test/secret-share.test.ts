import { describe, it, expect, vi, beforeEach } from "vitest";
import { planSecretShare } from "@/lib/secret-share";

/**
 * Share-with-pod (Secrets tab "…" → Share with pod…). Two layers:
 *  - the pure override rule: an already-set target is skipped unless "Replace existing values";
 *  - the server action at RUNTIME: it refuses when the session gate rejects or when the caller does not
 *    own a target, and in both cases performs NO write. The value is read server-side, never returned.
 */

describe("planSecretShare — the override rule", () => {
  const targets = [
    { slug: "b", hasKey: false },
    { slug: "c", hasKey: true },
  ];
  it("replace OFF skips pods that already have the key", () => {
    expect(planSecretShare(targets, false)).toEqual({ write: ["b"], skip: ["c"] });
  });
  it("replace ON overwrites them", () => {
    expect(planSecretShare(targets, true)).toEqual({ write: ["b", "c"], skip: [] });
  });
});

const requireUser = vi.fn<() => Promise<{ id: string }>>();
const listPods = vi.fn();
const listSecrets = vi.fn();
const revealSecret = vi.fn();
const setSecret = vi.fn();
vi.mock("@/lib/session", () => ({ requireUser: () => requireUser() }));
vi.mock("@/lib/pod-service", () => ({
  getPodService: () => ({ listPods, listSecrets, revealSecret, setSecret }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const { sharePodSecret } = await import("@/lib/secret-share-actions");

describe("sharePodSecret enforces its gates at runtime", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireUser.mockResolvedValue({ id: "u1" });
    listPods.mockResolvedValue([
      { id: "a", status: "running" },
      { id: "b", status: "suspended" },
      { id: "c", status: "running" },
    ]);
    listSecrets.mockImplementation(async (_u: string, slug: string) =>
      slug === "c" ? [{ key: "TOKEN", set: true }] : [],
    );
    revealSecret.mockResolvedValue("s3cret");
    setSecret.mockResolvedValue(undefined);
  });

  it("refuses when not signed in and writes nothing", async () => {
    requireUser.mockRejectedValue(new Error("unauthorized"));
    await expect(sharePodSecret("a", "TOKEN", ["b"], false)).rejects.toThrow("unauthorized");
    expect(revealSecret).not.toHaveBeenCalled();
    expect(setSecret).not.toHaveBeenCalled();
  });

  it("refuses when a target is not the caller's pod — and writes to NONE of the targets", async () => {
    const r = await sharePodSecret("a", "TOKEN", ["b", "someone-elses"], false);
    expect(r).toMatchObject({ error: expect.stringContaining("someone-elses") });
    expect(revealSecret).not.toHaveBeenCalled();
    expect(setSecret).not.toHaveBeenCalled();
  });

  it("refuses when the SOURCE is not the caller's pod", async () => {
    const r = await sharePodSecret("not-mine", "TOKEN", ["b"], false);
    expect(r).toHaveProperty("error");
    expect(setSecret).not.toHaveBeenCalled();
  });

  it("copies server-side via setSecret, skipping an already-set target unless replace", async () => {
    const off = await sharePodSecret("a", "TOKEN", ["b", "c"], false);
    expect(off).toEqual({ shared: ["b"], skipped: ["c"], failed: [] });
    expect(setSecret).toHaveBeenCalledTimes(1);
    expect(setSecret).toHaveBeenCalledWith("u1", "b", "TOKEN", "s3cret");
    expect(JSON.stringify(off)).not.toContain("s3cret"); // the value never goes back to the browser

    setSecret.mockClear();
    const on = await sharePodSecret("a", "TOKEN", ["b", "c"], true);
    expect(on).toEqual({ shared: ["b", "c"], skipped: [], failed: [] });
    expect(setSecret).toHaveBeenCalledWith("u1", "c", "TOKEN", "s3cret");
  });
});
