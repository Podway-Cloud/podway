import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestDb, podBaseImages, appBundles, eq, type Database } from "@podway/db";

vi.mock("server-only", () => ({}));
import { recordBundle, currentBundle, bundleBehind, compareVersions, nextReleaseVersion, retireBundle } from "../lib/bundle-manifest";

// App bundles (fast-ship-loop D4): the manifest the cockpit and the update queue read.

let close: (() => Promise<void>) | null = null;
afterEach(async () => {
  await close?.();
  close = null;
});
async function freshDb(imageVersion = "0.8.77"): Promise<Database> {
  const t = await createTestDb();
  close = t.close;
  await t.db.insert(podBaseImages).values({ digest: "d".repeat(64), env: "pod-base", status: "current", version: imageVersion });
  return t.db;
}
const sha = (c: string) => c.repeat(64);
const id = (c: string) => c.repeat(16);

describe("recordBundle", () => {
  it("makes the new bundle current, supersedes the old one, and takes the next shared release number", async () => {
    const db = await freshDb();
    const a = await recordBundle({ id: id("a"), coreSha256: sha("1"), toSha: "s1" }, db);
    expect(a.version).toBe("0.8.78"); // one sequence with images (owner, 2026-11-02): image 0.8.77 → 0.8.78
    const b = await recordBundle({ id: id("b"), coreSha256: sha("2"), toSha: "s2" }, db);
    expect(b.version).toBe("0.8.79");
    expect(b.fromSha).toBe("s1");
    expect((await currentBundle(db))?.id).toBe(id("b"));
    const old = await db.select().from(appBundles).where(eq(appBundles.id, id("a")));
    expect(old[0]?.status).toBe("superseded");
  });

  it("re-recording keeps the version and stays the only current", async () => {
    const db = await freshDb();
    await recordBundle({ id: id("a"), coreSha256: sha("1") }, db);
    const again = await recordBundle({ id: id("a"), coreSha256: sha("1"), summary: "now with a summary" }, db);
    expect(again.version).toBe("0.8.78");
    const cur = await db.select().from(appBundles).where(eq(appBundles.status, "current"));
    expect(cur).toHaveLength(1);
    expect(cur[0]?.summary).toBe("now with a summary");
  });

  it("refuses a malformed id, digest or part name", async () => {
    const db = await freshDb();
    await expect(recordBundle({ id: "../x", coreSha256: sha("1") }, db)).rejects.toThrow(/must be/);
    await expect(recordBundle({ id: id("a"), coreSha256: "nope" }, db)).rejects.toThrow(/must be/);
    await expect(
      recordBundle({ id: id("a"), coreSha256: sha("1"), parts: [{ name: "../../etc", sha256: sha("2"), bytes: 1 }] }, db),
    ).rejects.toThrow(/bad part/);
  });
});

describe("candidate and retired bundles (2026-11-03)", () => {
  it("a candidate is stored but NOT current: the current bundle stays", async () => {
    const db = await freshDb();
    await recordBundle({ id: id("a"), coreSha256: sha("1") }, db);
    const c = await recordBundle({ id: id("b"), coreSha256: sha("2"), promote: false }, db);
    expect(c.status).toBe("candidate");
    expect((await currentBundle(db))?.id).toBe(id("a"));
  });
  it("retiring the current bundle leaves NO current bundle, and it can never be recorded again", async () => {
    const db = await freshDb();
    await recordBundle({ id: id("a"), coreSha256: sha("1") }, db);
    expect((await retireBundle(id("a"), db))?.status).toBe("retired");
    expect(await currentBundle(db)).toBeNull();
    await expect(recordBundle({ id: id("a"), coreSha256: sha("1") }, db)).rejects.toThrow(/retired/);
  });
});

describe("bundleBehind", () => {
  // Full rules in packages/control-plane/test/bundles.test.ts; this proves the re-export is the version rule.
  const img = { version: "0.8.77", bundleId: id("i") };
  it("is behind only when the bundle's version is newer than the pod's image and bundle", () => {
    expect(bundleBehind({ bundleId: id("a") }, img, { id: id("a"), version: "0.8.79", requiresImageMin: null }, "0.8.79")).toBe(false);
    expect(bundleBehind({ bundleId: id("a") }, img, { id: id("b"), version: "0.8.80", requiresImageMin: null }, "0.8.79")).toBe(true);
    expect(bundleBehind({ bundleId: null }, { version: "0.8.123", bundleId: id("i") }, { id: id("b"), version: "0.8.116", requiresImageMin: null }, null)).toBe(false);
  });
  it("is not a bundle update when the image is too old for it (that pod needs the image update)", () => {
    expect(bundleBehind({ bundleId: null }, img, { id: id("b"), version: "0.8.80", requiresImageMin: "0.8.78" }, null)).toBe(false);
    expect(bundleBehind({ bundleId: null }, img, { id: id("b"), version: "0.8.80", requiresImageMin: "0.8.77" }, null)).toBe(true);
  });
});

describe("nextReleaseVersion", () => {
  it("is the next patch above every version used, image or bundle, ignoring non-x.y.z labels", () => {
    expect(nextReleaseVersion(["0.8.77", "0.8.79", "0.8.78"])).toBe("0.8.80");
    expect(nextReleaseVersion(["0.8.100", "0.8.99"])).toBe("0.8.101");
    expect(nextReleaseVersion(["0.8.77", "0.8.77.2", null])).toBe("0.8.78");
    expect(nextReleaseVersion([])).toBe("0.0.1");
  });
});

describe("compareVersions", () => {
  it("orders part by part, numerically", () => {
    expect(compareVersions("0.8.77", "0.8.77.2")).toBe(-1);
    expect(compareVersions("0.8.100", "0.8.99")).toBe(1);
    expect(compareVersions("0.8.77.0", "0.8.77")).toBe(0);
  });
});
