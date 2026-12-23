import { describe, it, expect } from "vitest";
import { passkeyFailure, signinResultFrom } from "@/lib/track";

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

describe("passkeyFailure — why a passkey sign-in did not finish (2026-12-23)", () => {
  it("cancelled and no passkey look the same in every browser: one value", () => {
    for (const code of ["AUTH_CANCELLED", "ERROR_CEREMONY_ABORTED", "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY"])
      expect(passkeyFailure({ code, status: 400 })).toBe("cancelled_or_no_passkey");
  });
  it("a refusal keeps its own code, or its HTTP status without one", () => {
    expect(passkeyFailure({ code: "PASSKEY_NOT_FOUND", status: 401 })).toBe("PASSKEY_NOT_FOUND");
    expect(passkeyFailure({ code: "ERROR_INVALID_RP_ID", status: 400 })).toBe("ERROR_INVALID_RP_ID");
    expect(passkeyFailure({ status: 429 })).toBe("http_429");
  });
});
