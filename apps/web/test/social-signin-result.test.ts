import { describe, it, expect } from "vitest";
import { signinResultFrom } from "@/lib/track";

describe("sign_in_result — how a Google/GitHub round trip ended", () => {
  it("no social sign-in started in this tab → nothing", () => {
    expect(signinResultFrom(null, "/dashboard", "")).toBeNull();
  });
  it("landed anywhere but /signin → ok", () => {
    expect(signinResultFrom("github", "/start", "?app=glance")).toEqual({ result: "ok", provider: "github" });
  });
  it("back on /signin with ?error= → error with better-auth's code only", () => {
    expect(signinResultFrom("google", "/signin", "?next=%2Fdashboard&error=access_denied")).toEqual({
      result: "error",
      provider: "google",
      error: "access_denied",
    });
  });
  it("back on /signin without an error (the visitor pressed Back) → not reported yet", () => {
    expect(signinResultFrom("github", "/signin", "?next=%2F")).toBeNull();
  });
});
