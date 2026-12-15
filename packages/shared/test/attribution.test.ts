import { describe, expect, it } from "vitest";
import { sanitizeRef, REF_MAX_LEN, utmFromParams, sanitizeUtm, firstTouchCookieValue, parseFirstTouch } from "../src/attribution.js";

describe("sanitizeRef (deeplink-onboarding)", () => {
  it("accepts a normal campaign/source tag", () => {
    expect(sanitizeRef("hn")).toBe("hn");
    expect(sanitizeRef("partner-x")).toBe("partner-x");
    expect(sanitizeRef("utm.show-hn_2026")).toBe("utm.show-hn_2026");
  });

  it("trims surrounding whitespace", () => {
    expect(sanitizeRef("  hn  ")).toBe("hn");
  });

  it("rejects markup/script content instead of storing it verbatim", () => {
    expect(sanitizeRef("<script>alert(1)</script>")).toBeNull();
    expect(sanitizeRef("javascript:alert(1)")).toBeNull();
  });

  it("rejects a value with spaces or other disallowed characters", () => {
    expect(sanitizeRef("has spaces")).toBeNull();
    expect(sanitizeRef("has/slash")).toBeNull();
    expect(sanitizeRef("has?query=1")).toBeNull();
  });

  it("caps length rather than storing an oversized value", () => {
    const huge = "a".repeat(500);
    const capped = sanitizeRef(huge);
    expect(capped).not.toBeNull();
    expect(capped!.length).toBe(REF_MAX_LEN);
    expect(capped).toBe("a".repeat(REF_MAX_LEN));
  });

  it("treats missing/empty/non-string input as absent", () => {
    expect(sanitizeRef(undefined)).toBeNull();
    expect(sanitizeRef(null)).toBeNull();
    expect(sanitizeRef("")).toBeNull();
    expect(sanitizeRef("   ")).toBeNull();
  });
});

describe("first-touch UTM tags", () => {
  it("keeps only known utm_* keys with ref-safe values", () => {
    const p = new URLSearchParams("utm_source=email&utm_campaign=ac-oct&utm_medium=<script>&foo=bar&utm_term=a b");
    expect(utmFromParams(p)).toBe("utm_source=email&utm_campaign=ac-oct");
  });
  it("is null with no usable tag, and re-sanitizes a stored string", () => {
    expect(utmFromParams(new URLSearchParams("ref=x"))).toBeNull();
    expect(sanitizeUtm("utm_source=hn&evil=1")).toBe("utm_source=hn");
    expect(sanitizeUtm("x".repeat(500))).toBeNull();
    expect(sanitizeUtm(undefined)).toBeNull();
  });
});

describe("first-touch referrer + landing path (pw_ft)", () => {
  it("keeps the referrer's origin + path and drops its query string and hash", () => {
    const v = firstTouchCookieValue("https://news.ycombinator.com/item?id=42&tok=secret#c", "podway.io", "/blog/x");
    expect(parseFirstTouch(v)).toEqual({ referrer: "https://news.ycombinator.com/item", landingPath: "/blog/x" });
  });
  it("a same-site (www or not) or missing referrer is empty; the landing path still counts", () => {
    expect(parseFirstTouch(firstTouchCookieValue("https://www.podway.io/pricing?a=1", "podway.io", "/start"))).toEqual({
      referrer: null,
      landingPath: "/start",
    });
    expect(parseFirstTouch(firstTouchCookieValue(null, "podway.io", "/"))).toEqual({ referrer: null, landingPath: "/" });
  });
  it("rejects junk: non-http referrers, odd paths, a tampered cookie", () => {
    expect(parseFirstTouch(firstTouchCookieValue("javascript:alert(1)", "podway.io", "/"))?.referrer).toBeNull();
    expect(firstTouchCookieValue(null, "podway.io", "/<script>")).toBeNull();
    expect(parseFirstTouch("p=%2F%2Fevil.com&r=")).toBeNull();
    expect(parseFirstTouch("p=%2Fok&r=data%3Atext")).toEqual({ referrer: null, landingPath: "/ok" });
  });
});
