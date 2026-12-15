import { describe, expect, it } from "vitest";
import { isPasskeyEnabled } from "../src/index.js";

// A passkey is bound to the site hostname (RP ID) and needs a secure context, so it is on only when
// Podway knows its own https URL, or localhost for dev/e2e (passkey-signin).
describe("isPasskeyEnabled", () => {
  it("is on for an https URL (cloud: podway.io)", () => {
    expect(isPasskeyEnabled({ BETTER_AUTH_URL: "https://podway.io" })).toBe(true);
  });
  it("is on for localhost (dev, e2e)", () => {
    expect(isPasskeyEnabled({ BETTER_AUTH_URL: "http://localhost:3111" })).toBe(true);
  });
  it("is off without a URL, or on plain http to an IP (a bare self-host)", () => {
    expect(isPasskeyEnabled({})).toBe(false);
    expect(isPasskeyEnabled({ BETTER_AUTH_URL: "http://203.0.113.7:8080" })).toBe(false);
    expect(isPasskeyEnabled({ BETTER_AUTH_URL: "not a url" })).toBe(false);
  });
});
