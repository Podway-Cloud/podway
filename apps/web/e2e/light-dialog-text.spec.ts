import { test, expect } from "@playwright/test";
import { login, launchPod } from "./helpers";

/**
 * Light theme (default for new users since 2026-10-27): dialogs are portalled to <body>, whose text color
 * is the legacy light-on-dark `--text`. A dialog that paints `bg-background` without `text-foreground`
 * showed its title and "Cancel" near-white on white (owner screenshot, 2026-10-28).
 */
test("a confirm dialog's text is dark on the light theme", async ({ page }) => {
  test.setTimeout(180_000);
  await login(page, "approved");
  await launchPod(page, "nextjs-starter", { name: "NO-SESSION light dialog" });
  await page.evaluate(() => localStorage.setItem("podway-theme", "light"));
  await page.reload();
  await expect(page.getByRole("heading", { name: "Connect Claude", exact: true })).toBeVisible({ timeout: 90_000 });
  await page.getByRole("button", { name: /^Delete pod$/ }).first().click();
  const title = page.locator('[data-slot="alert-dialog-title"]');
  await expect(title).toBeVisible();
  // Every channel under 100 = a dark color (the bug gave rgb(238, 242, 248) on white).
  const rgb = await title.evaluate((el) => getComputedStyle(el).color.match(/\d+/g)!.slice(0, 3).map(Number));
  expect(Math.max(...rgb)).toBeLessThan(100);
});
