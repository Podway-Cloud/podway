import { describe, expect, it } from "vitest";
import { resolveSignInCallback, signInUrlFor } from "../lib/signin-callback";

describe("resolveSignInCallback", () => {
  it("preserves local paths, queries, and fragments", () => {
    expect(resolveSignInCallback("/new?env=telegram-bot#options")).toBe(
      "/new?env=telegram-bot#options",
    );
    expect(resolveSignInCallback("/pods/example/workspace")).toBe("/pods/example/workspace");
  });

  it("defaults missing destinations to the dashboard", () => {
    expect(resolveSignInCallback()).toBe("/dashboard");
    expect(resolveSignInCallback("")).toBe("/dashboard");
  });

  it.each([
    "https://example.com/account",
    "//example.com/account",
    "/\\example.com/account",
    "dashboard",
    "javascript:alert(1)",
    "http://[invalid",
  ])("rejects unsafe destination %s", (next) => {
    expect(resolveSignInCallback(next)).toBe("/dashboard");
  });
});

describe("signInUrlFor", () => {
  it("carries a gated deep link as next=", () => {
    expect(signInUrlFor("/dashboard/settings")).toBe("/signin?next=%2Fdashboard%2Fsettings");
    expect(signInUrlFor("/dashboard/pods/x?tab=secrets")).toBe("/signin?next=%2Fdashboard%2Fpods%2Fx%3Ftab%3Dsecrets");
  });
  it("drops a missing, default or off-origin path", () => {
    expect(signInUrlFor(null)).toBe("/signin");
    expect(signInUrlFor("/dashboard")).toBe("/signin");
    expect(signInUrlFor("//evil.com")).toBe("/signin");
    expect(signInUrlFor("/\\evil.com")).toBe("/signin");
  });
});
