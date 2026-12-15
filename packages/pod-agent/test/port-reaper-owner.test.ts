import { describe, expect, it } from "vitest";
import { isPodUserPid } from "../src/startup-supervisor.js";

// ogo.co.il growth (2026-11-02): the port reaper killed Docker's root-owned docker-proxy holding :3000.
describe("isPodUserPid (the port reaper only kills the pod user's processes)", () => {
  const status = (uid: number) => `Name:\tx\nUmask:\t0022\nState:\tS (sleeping)\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\n`;
  it("dev (uid 1000) is reapable", () => {
    expect(isPodUserPid(42, 1000, () => status(1000))).toBe(true);
  });
  it("a root process (docker-proxy) is not", () => {
    expect(isPodUserPid(42, 1000, () => status(0))).toBe(false);
  });
  it("an unreadable /proc entry is not (never kill blind)", () => {
    expect(isPodUserPid(42, 1000, () => { throw new Error("ENOENT"); })).toBe(false);
  });
});
