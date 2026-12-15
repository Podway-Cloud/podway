import { describe, it, expect } from "vitest";
import { isFramed, hasSessionCookie, browserFamily, breakOutPage } from "@/lib/preview-auth";

const H = (o: Record<string, string>) => new Headers(o);

describe("preview-auth inside the cockpit's preview frame", () => {
  it("knows a framed navigation from a top-level one (Sec-Fetch-Dest)", () => {
    expect(isFramed(H({ "sec-fetch-dest": "iframe" }))).toBe(true);
    expect(isFramed(H({ "sec-fetch-dest": "document" }))).toBe(false);
    expect(isFramed(H({}))).toBe(false);
  });

  it("detects the session cookie by name only", () => {
    expect(hasSessionCookie(H({ cookie: "a=1; __Secure-better-auth.session_token=abc.def" }))).toBe(true);
    expect(hasSessionCookie(H({ cookie: "better-auth.session_token=x" }))).toBe(true);
    expect(hasSessionCookie(H({ cookie: "ph_x=1; other=2" }))).toBe(false);
    expect(hasSessionCookie(H({}))).toBe(false);
  });

  it("reports a browser family, never the raw user agent", () => {
    expect(browserFamily("Mozilla/5.0 (Macintosh) AppleWebKit Version/17 Safari/605")).toBe("safari");
    expect(browserFamily("Mozilla/5.0 Chrome/131 Safari/537")).toBe("chrome");
    expect(browserFamily(null)).toBe("unknown");
  });

  it("the break-out page opens the sign-in hop in a new tab, not /signin in the frame", async () => {
    const res = breakOutPage("https://podway.io/preview-auth?slug=s&r=%2F");
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain('target="_blank"');
    expect(html).toContain("https://podway.io/preview-auth?slug=s&amp;r=%2F");
    expect(html).not.toContain("/signin");
  });
});
