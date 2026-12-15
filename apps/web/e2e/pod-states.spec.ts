import { test, expect } from "@playwright/test";
import { login, launchPod } from "./helpers";

/**
 * Edge states the happy-path specs never reach: ownership 404s and sign-out.
 *
 * NOT covered here (deferred, see docs/plans/e2e-coverage-plan.md area 6): the
 * launch-FAILED and env-gone error screens, and provisioning-disabled buttons. Driving a
 * pod into `status=error` hermetically means failing the provisioner and waiting out its
 * retry/backoff — slow and flaky — and provisioning-disabled needs the whole server
 * booted with it off. Both want a fixture, not a live drive.
 */
test.describe("ownership + gates", () => {
  test("a non-owner gets a 404 for the cockpit and the terminal", async ({ page, browser }) => {
    // Owner launches a pod in their own context.
    const ownerCtx = await browser.newContext();
    const ownerPage = await ownerCtx.newPage();
    await login(ownerPage, "approved");
    const slug = await launchPod(ownerPage);
    await ownerCtx.close();

    // A different signed-in user (admin, who is NOT the owner) cannot open the
    // owner-scoped cockpit or terminal — both are owner-scoped and 404.
    await login(page, "admin");
    await page.goto(`/dashboard/pods/${slug}`);

    // The substance: the not-found page and no owner-only controls. The HTTP status (404, under both
    // `next dev` and a production build) is asserted in nonowner-404-status.spec.ts.
    //
    // Deliberately NOT "the slug does not appear": generateMetadata falls back to `{ title: slug }`,
    // so the slug the tester typed into the URL is echoed back in <title> and shows up in body
    // text. That is not a leak — it is the caller's own input — but it makes a slug-absence
    // assertion permanently red, which is how this suite got into the state it was in.
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await expect(page.getByRole("button", { name: /suspend|open in claude/i })).toHaveCount(0);

    // Same gate on the web terminal (app/pods/[slug]/page.tsx): not-found, and no terminal.
    await page.goto(`/pods/${slug}`);
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await expect(page.locator("canvas, .xterm")).toHaveCount(0);
  });

  test("sign out ends the session and re-gates the dashboard", async ({ page }) => {
    await login(page, "approved");
    await page.goto("/dashboard");
    await page.getByTestId("user-menu").click();
    await page.getByRole("menuitem", { name: /sign out/i }).click();

    // Sign-out redirects to the landing page; the dashboard now gates to sign-in.
    await expect(page).toHaveURL(/\/$|\/signin/, { timeout: 15_000 });
    const gated = await page.goto("/dashboard");
    expect(gated?.url()).toMatch(/\/signin/);
  });
});
