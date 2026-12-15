import { describe, it, expect } from "vitest";
import { recentDuplicate, DUPLICATE_WINDOW_MS } from "../lib/launch-guard";
import { claimAutoCreate } from "../lib/autostart";
import { showFirstPod } from "../lib/first-pod";

const now = Date.parse("2026-11-12T10:00:00Z");
const pod = (over: Partial<{ id: string; environmentName: string; status: string; createdAt: string }> = {}) => ({
  id: "p1",
  environmentName: "listmonk",
  status: "running",
  createdAt: new Date(now - 60_000).toISOString(),
  ...over,
});

describe("duplicate guard (same app within 10 min opens the pod just made)", () => {
  it("returns the recent pod of the same app", () => {
    expect(recentDuplicate([pod()], "listmonk", now)?.id).toBe("p1");
  });
  it("ignores another app, an older pod, and a pod being deleted, gone or errored", () => {
    expect(recentDuplicate([pod({ environmentName: "glance" })], "listmonk", now)).toBeNull();
    expect(recentDuplicate([pod({ createdAt: new Date(now - DUPLICATE_WINDOW_MS - 1).toISOString() })], "listmonk", now)).toBeNull();
    for (const status of ["destroying", "gone", "error"]) expect(recentDuplicate([pod({ status })], "listmonk", now)).toBeNull();
  });
});

describe("auto-create once per tab", () => {
  it("claims once, then never again", () => {
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    expect(claimAutoCreate("listmonk", store)).toBe(true);
    expect(claimAutoCreate("listmonk", store)).toBe(false);
    expect(claimAutoCreate("glance", store)).toBe(true);
  });
  it("never fires when storage is blocked", () => {
    const store = { getItem: () => { throw new Error("blocked"); }, setItem: () => undefined };
    expect(claimAutoCreate("listmonk", store)).toBe(false);
  });
});

describe("first-pod screen gate", () => {
  const base = { oss: false, signedIn: true, pods: [] as { status: string }[], seeAll: false };
  it("shows for a signed-in cloud user with no pods", () => {
    expect(showFirstPod(base)).toBe(true);
    expect(showFirstPod({ ...base, pods: [{ status: "gone" }] })).toBe(true);
  });
  it("hides with a pod, on self-host, signed out, unknown pods, or See all apps", () => {
    expect(showFirstPod({ ...base, pods: [{ status: "running" }] })).toBe(false);
    expect(showFirstPod({ ...base, oss: true })).toBe(false);
    expect(showFirstPod({ ...base, signedIn: false })).toBe(false);
    expect(showFirstPod({ ...base, pods: null })).toBe(false);
    expect(showFirstPod({ ...base, seeAll: true })).toBe(false);
  });
});
