import { test, expect } from "@playwright/test";
import { login, launchPod } from "./helpers";

/**
 * The cockpit's agent sign-in takeover, and the T3 Code removal (2026-11-26). Fake stack, no real creds:
 * a normally-named fake pod reaches "ready" instantly via PODWAY_FAKE_SESSION_URL.
 *   - the ProviderAuthWizard sign-in takeover has a "Cancel" on the back row while its link loads (#795)
 *     and returns to the cockpit
 *   - no T3 Code surface anywhere: not on the Control tab, and the old T3 wizard URLs open nothing
 */
test.describe("agent wizard flows", () => {
  test("the Claude sign-in wizard takeover has a 'Cancel' (on the back row) that returns to the cockpit", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await login(page, "approved");
    const slug = await launchPod(page, "nextjs-starter", { name: "wizard-back" });

    // Reach the ready cockpit first (the Control tab's Claude row).
    const row = page.getByTestId("agent-row-claude-code");
    await expect(row).toBeVisible({ timeout: 30_000 });

    // The sign-in takeover is URL-backed (survives refresh) — drive it directly. Its "Cancel" must be there
    // while the wizard is still fetching its link (a pending server action), not only after.
    await page.goto(`/dashboard/pods/${slug}?wiz=signin:claude-code`);
    const back = page.getByRole("button", { name: /^Cancel$/ });
    await expect(back).toBeVisible({ timeout: 30_000 });
    await back.click();
    // Returns to the cockpit (the wiz param is cleared; the Control tab is back).
    await expect(row).toBeVisible({ timeout: 20_000 });
    await expect(page).toHaveURL(new RegExp(`/dashboard/pods/${slug}(?!.*wiz=)`));
  });

  test("the cockpit shows no T3 Code, and the old T3 wizard links open nothing", async ({ page }) => {
    test.setTimeout(90_000);
    await login(page, "approved");
    const slug = await launchPod(page, "nextjs-starter", { name: "no-t3" });
    await expect(page.getByTestId("agent-row-claude-code")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(/T3/)).toHaveCount(0);

    for (const q of ["wiz=t3connect", "wiz=renew-then-t3", "wiz=renew-token", "enableT3=1"]) {
      await page.goto(`/dashboard/pods/${slug}?${q}`);
      await expect(page.getByTestId("agent-row-claude-code")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText(/T3|1-year Claude token/)).toHaveCount(0);
    }
  });
});
