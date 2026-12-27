import { test, expect } from "@playwright/test";
import { waitForHydrated } from "./helpers";

// The real /signin page and auth endpoint; only github.com is stubbed. The Turnstile bot check is gone (owner,
// 2026-12-27): a click goes straight to GitHub and the page calls nobody at Cloudflare.
test("Continue with GitHub goes straight to GitHub, with no third-party bot check", async ({ page }) => {
  const cloudflare: string[] = [];
  page.on("request", (r) => void (r.url().includes("challenges.cloudflare.com") && cloudflare.push(r.url())));
  await page.route("https://github.com/**", (r) => r.fulfill({ contentType: "text/html", body: "<h1>fake github</h1>" }));
  await page.goto("/signin");
  const button = page.getByRole("button", { name: "Continue with GitHub" });
  await waitForHydrated(button);
  await button.click();
  await expect(page.getByRole("heading", { name: "fake github" })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("state")).toBeTruthy();
  expect(cloudflare).toEqual([]);
});
