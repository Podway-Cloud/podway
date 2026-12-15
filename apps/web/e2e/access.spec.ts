import { test, expect } from "@playwright/test";
import { login, launchPod, pinLandingArm } from "./helpers";

test.describe("access gating", () => {
  test("anonymous is redirected from gated pages to sign-in", async ({ page }) => {
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/signin/);
  });

  test("a signed-out dashboard deep link signs in and lands back on that page", async ({ page }) => {
    await page.goto("/dashboard/settings");
    await expect(page).toHaveURL(/\/signin\?next=%2Fdashboard%2Fsettings$/);
    await login(page, "approved");
    await page.goto(page.url()); // signed in now: /signin honors next=
    // The bare Settings URL opens on its first tab.
    await expect(page).toHaveURL(/\/dashboard\/settings$/);
    await expect(page.getByRole("tab", { name: "Notifications" })).toHaveAttribute("aria-selected", "true");
  });

  test("next= refuses an off-origin target", async ({ page }) => {
    await login(page, "approved");
    for (const next of ["//evil.com", "/\\evil.com", "https://evil.com"]) {
      await page.goto(`/signin?next=${encodeURIComponent(next)}`);
      await expect(page).toHaveURL(/^http:\/\/localhost:\d+\/dashboard$/);
    }
  });

  test("every in-page #anchor on the landings has a matching section", async ({ page }) => {
    for (const path of ["/", "/agent-computer", "/business", "/selfhost"]) {
      await page.goto(path);
      const missing = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')]
          .map((a) => a.getAttribute("href")!.slice(1))
          .filter((id) => id && !document.getElementById(id)),
      );
      expect(missing, path).toEqual([]);
    }
  });

  test("landing shows the GitHub sign-in CTA", async ({ page }) => {
    await page.goto("/");
    // Match the CTA by DESTINATION, not its label: the headline CTA is positioning copy
    // (it has been "request alpha access" and is now "Give Claude a real home"), so asserting
    // the words makes this fail on every copy change while testing nothing about access.
    // Either homepage arm (A/B): agent-computer links /signin, selfhost links /selfhost/signin (→ /signin).
    const cta = page.locator('a[href="/signin"], a[href="/selfhost/signin"]').first();
    await expect(cta).toBeVisible();
    await cta.click();
    // The selfhost arm hops /selfhost/signin → 307 → /signin, which turns the client navigation into a
    // full load (plus a cold dev compile of /signin) — slower than the 5s default, not broken.
    await expect(page).toHaveURL(/\/signin/, { timeout: 15_000 });
  });

  test("landing sends an authenticated user to the dashboard", async ({ page, context, baseURL }) => {
    // The agent-computer landing's CTA becomes "Open dashboard" when signed in; the self-host landing's
    // stays "Start free" — pin the arm, or this fails whenever the split picks self-host.
    await login(page, "approved"); // first: a cookie set before the auth calls trips the CSRF origin check
    await pinLandingArm(context, baseURL!, "agent-computer");
    await page.goto("/");
    // "Open dashboard" with a pod, "Create your first pod" (→ /dashboard/create) without one: both land in the dashboard.
    const cta = page.getByRole("link", { name: /open dashboard|create your first pod/i }).first();
    await expect(cta).toBeVisible();
    // Retried until hydrated: on the Next 16 DEV server a Link click that lands before hydration is
    // dropped (Link cancels the browser navigation, the router queue is not set up yet). Production
    // builds navigate even on a 20x-throttled CPU (measured 2026-11-06), so this is dev-only.
    await expect(async () => {
      await cta.click();
      await expect(page).toHaveURL(/\/dashboard/, { timeout: 3_000 });
    }).toPass({ timeout: 30_000 });
  });

  test("sign-in presents the access path and returns to the landing page", async ({ page }) => {
    await page.goto("/signin");
    await expect(page).toHaveTitle(/sign in to podway/i);
    await expect(page.getByRole("heading", { name: "Sign in to Podway" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Continue with GitHub" })).toBeVisible();
    await expect(page.getByText(/only creates your Podway account/i)).toBeVisible();
    await page.getByRole("link", { name: "Back to home" }).click();
    await expect(page).toHaveURL(/\/$/);
  });

  test("sign-in preserves a local callback and recovers when OAuth initiation fails", async ({ page }) => {
    let releaseRequest: (() => void) | undefined;
    await page.route("**/api/auth/sign-in/social", async (route) => {
      await new Promise<void>((resolve) => { releaseRequest = resolve; });
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ message: "temporarily unavailable" }),
      });
    });

    await page.goto("/signin?next=%2Fnew%3Fenv%3Dautomation");
    const requestPromise = page.waitForRequest((request) =>
      request.url().includes("/api/auth/sign-in/social"),
    );
    const button = page.getByRole("button", { name: /GitHub/ });
    await button.focus();
    await page.keyboard.press("Enter");
    const request = await requestPromise;

    await expect(button).toBeDisabled();
    await expect(button).toHaveText("Connecting to GitHub…");
    expect(request.postDataJSON()).toMatchObject({
      provider: "github",
      callbackURL: "/new?env=automation",
    });

    releaseRequest?.();
    await expect(page.getByText("GitHub sign-in could not start. Please try again.")).toBeVisible();
    await expect(button).toBeEnabled();
    await expect(button).toHaveText("Continue with GitHub");
  });

  test("sign-in remains readable without horizontal overflow on a phone", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto("/signin");
    await expect(page.getByRole("heading", { name: "Sign in to Podway" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Continue with GitHub" })).toBeInViewport();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);
  });

  test("landing has no horizontal overflow on a phone", async ({ page }) => {
    // The example TABS this used to drive belonged to the outcomes landing
    // (landing-examples.tsx), retired when agent-computer became the sole page. The
    // durable invariant — the landing never scrolls sideways on a small phone — survives
    // any positioning change, so that is what this now asserts.
    await page.setViewportSize({ width: 320, height: 740 });
    await page.goto("/");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);
  });

  test("landing respects reduced motion and exposes outcome-led metadata", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    // Positioning copy is under an A/B experiment, so asserting the marketing
    // sentence makes this test fail every time we test a new headline. Assert the
    // invariants instead: we are Podway, and the page HAS a description.
    await expect(page).toHaveTitle(/podway/i);
    await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", /.{40,}/);
    // The auto-advancing example tabs went with the outcomes landing. The reduced-motion
    // invariant that remains testable without them: nothing animates the page into a
    // different scroll position, and the CTA is still reachable after the old rotate window.
    const cta = page.locator('a[href="/signin"], a[href="/selfhost/signin"]').first(); // either A/B arm
    await expect(cta).toBeVisible();
    await page.waitForTimeout(4500);
    await expect(cta).toBeVisible();
  });

  test("a brand-new account goes straight to the dashboard and creates a pod — no approval step", async ({ page }) => {
    test.setTimeout(120_000);
    await login(page, "newcomer"); // never approved, never on any allowlist
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByTestId("nav-link").filter({ hasText: "Create a pod" })).toBeVisible();
    const slug = await launchPod(page, "nextjs-starter", { name: "newcomer first pod" });
    await expect(page).toHaveURL(new RegExp(`/dashboard/pods/${slug}`));
    // An old /pending link goes on to the dashboard.
    await page.goto("/pending");
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test("an approved user reaches the dashboard", async ({ page }) => {
    await login(page, "approved");
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/dashboard/);
    // The dashboard shell renders (sidebar nav is always present for an approved user).
    await expect(page.getByTestId('nav-link').filter({ hasText: 'Create a pod' })).toBeVisible();
  });

  test("a non-admin cannot reach the admin page", async ({ page }) => {
    await login(page, "approved");
    await page.goto("/admin");
    await expect(page).not.toHaveURL(/\/admin$/);
  });

  test("an admin can reach the admin page", async ({ page }) => {
    await login(page, "admin");
    await page.goto("/admin");
    await expect(page).toHaveURL(/\/admin/);
  });
});
