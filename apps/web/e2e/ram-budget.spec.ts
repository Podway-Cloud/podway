import { test, expect } from "@playwright/test";
import { login, launchPod, openMoreOptions } from "./helpers";

/**
 * The RAM-budget launch gate in the browser (test-reliability 2.5). A no-card account has a 16 GB
 * budget (ACCOUNT_RAM_GB) and XL is exactly 16 GB, so after ONE default pod (Medium, 4 GB) an XL no
 * longer fits while a Large (8 GB) still does. The gate must BLOCK Create and say how to get out
 * (suspend a pod / contact support) — and must not block a size that fits.
 *
 * The carded budget (CARDED_RAM_GB) needs Stripe configured, which the e2e stack is not; that half
 * is covered by apps/web/test/account-ram-cap.test.ts, and the server-side refusal by
 * packages/control-plane/test/account-ram-budget.test.ts.
 */
test.describe("RAM-budget launch gate", () => {
  test("no-card account: XL over budget is blocked with a way out; Large still fits", async ({ page }) => {
    await login(page, "ramcap");
    await launchPod(page, "nextjs-starter", { name: "ram-filler" }); // Medium = 4 GB used

    // Pick the size by clicking it, like a person: the wizard's session draft wins over `?size=`.
    const pick = async (size: "XL" | "Large") => {
      await page.goto("/dashboard/pods/new?env=nextjs-starter");
      await page.locator("#pod-name").fill(`ram-${size.toLowerCase()}`);
      await openMoreOptions(page);
      const btn = page.getByRole("button", { name: new RegExp(`\\b${size}\\b`) });
      await btn.click();
      await expect(btn).toHaveAttribute("aria-pressed", "true");
    };

    // One screen (create-wizard-v1): the over-budget size blocks Create and says why, right there.
    await pick("XL");
    await expect(page.getByRole("button", { name: /^create my pod$/i })).toBeDisabled();
    await expect(page.getByText(/This 16 GB pod needs more memory than you have left \(12 GB\)/)).toBeVisible();
    const budget = page.getByText(/Uses 16 GB of the 12 GB memory you have left/);
    await expect(budget).toBeVisible();
    await expect(budget).toHaveClass(/text-destructive/);
    await expect(page.getByRole("button", { name: "contact support" })).toBeVisible();

    await pick("Large");
    await expect(page.getByRole("button", { name: /^create my pod$/i })).toBeEnabled();
  });
});
