import { test, expect } from "@playwright/test";
// The owner's sentence (lib/free-offer.ts FREE_OFFER; pinned by test/free-offer-wording.test.ts).
const FREE_OFFER = "During early access, one Small pod is free.";

test.describe("landing free offer + removed pages", () => {
  test("/pricing is gone (redirects to the landing pricing); the landing shows the free offer, no 'alpha'", async ({ page }) => {
    await page.goto("/pricing");
    await expect(page).toHaveURL(/\/#pricing$/);
    await page.goto("/selfhost");
    await expect(page.getByText(FREE_OFFER).first()).toBeVisible();
    await expect(page.getByText(/card is required|no card needed/i)).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Start free" }).first()).toBeVisible();
    await expect(page.getByText(/alpha/i)).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: "test-results/landing-mobile.png" });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.screenshot({ path: "test-results/landing-desktop.png" });
  });

  test("the free offer reads the same on every page that states it (owner, 2026-11-23)", async ({ page }) => {
    for (const path of ["/selfhost", "/terms", "/docs/billing", "/business", "/agent-computer"]) {
      await page.goto(path);
      await expect(page.getByText(FREE_OFFER).first(), path).toBeVisible();
      await expect(page.getByText(/for life|first (app|pod|computer) (is )?free/i), path).toHaveCount(0);
    }
  });

  test("/terms section 4 carries the private-network rule (owner wording, 2026-11-29)", async ({ page }) => {
    await page.goto("/terms");
    await expect(page.getByText(/A private-network app is for your own access to your own devices and pods\. Do not share access\s+with others/)).toBeVisible();
  });

  test("/apps and /radar are removed (owner, 2026-10-08) and redirect to the landing", async ({ page }) => {
    await page.goto("/apps/umami");
    await expect(page).toHaveURL(/\/#apps$/);
    await page.goto("/radar");
    await expect(page).toHaveURL(/\/$/);
  });
});
