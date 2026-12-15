import { describe, it, expect } from "vitest";
import { badgeOn } from "../src/badge.js";

const pod = (id: string, size = "mini", status = "running") => ({ podId: id, size, status });
const carded = (pods = [pod("a")], freePodGb = 0) => ({ hasCard: true, freePodGb, pods });

describe("badgeOn — Made with Podway default by plan", () => {
  it("no card on file → free → on", () => {
    expect(badgeOn({ id: "a", badge: null }, { hasCard: false, freePodGb: 0, pods: [pod("a")] })).toBe(true);
  });
  it("carded owner, pod is billed → paid → off", () => {
    expect(badgeOn({ id: "a", badge: null }, carded())).toBe(false);
  });
  it("carded owner, pod is the account's free pod (offer / early access) → on; the other pod → off", () => {
    const pods = [pod("a", "s"), pod("b", "m")];
    expect(badgeOn({ id: "a", badge: null }, carded(pods, 2))).toBe(true);
    expect(badgeOn({ id: "b", badge: null }, carded(pods, 2))).toBe(false);
  });
  it("a destroyed pod does not take the free slot", () => {
    const pods = [pod("x", "s", "destroyed"), pod("a", "mini")];
    expect(badgeOn({ id: "a", badge: null }, carded(pods, 2))).toBe(true);
  });
  it("an explicit owner choice wins both ways", () => {
    expect(badgeOn({ id: "a", badge: true }, carded())).toBe(true);
    expect(badgeOn({ id: "a", badge: false }, { hasCard: false, freePodGb: 0, pods: [pod("a")] })).toBe(false);
  });
  it("self-host (oss) → always off, even when explicitly on", () => {
    expect(badgeOn({ id: "a", badge: true }, { hasCard: false, freePodGb: 0, pods: [pod("a")] }, "oss")).toBe(false);
    expect(badgeOn({ id: "a", badge: null }, { hasCard: false, freePodGb: 0, pods: [pod("a")] }, "oss")).toBe(false);
  });
});
