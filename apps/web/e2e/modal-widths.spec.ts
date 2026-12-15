import { test, expect, type Page } from "@playwright/test";

const SHOTS = process.env.PODWAY_UX_SHOTS ?? "/tmp/ux";

/** Every modal primitive caps its width on desktop (owner, #613: the charter dialog looked viewport-wide). */
async function width(page: Page, role: "alertdialog" | "dialog"): Promise<number> {
  const d = page.getByRole(role);
  await expect(d).toBeVisible();
  await page.waitForTimeout(300); // after the open animation (zoom-in-95)
  return (await d.boundingBox())!.width;
}

test("modal primitives are at most 520px wide on desktop and fit a phone", async ({ page }) => {
  for (const [w, tag] of [[1440, "desktop"], [390, "phone"]] as const) {
    await page.setViewportSize({ width: w, height: 900 });
    for (const [btn, role, name] of [["useConfirm", "alertdialog", "confirm"], ["Inline AlertDialog", "alertdialog", "alert"], ["Dialog", "dialog", "dialog"]] as const) {
      await page.goto("/dev-harness/modals");
      await page.getByRole("button", { name: btn, exact: true }).click();
      const px = await width(page, role);
      expect(px, `${btn} at ${w}px`).toBeLessThanOrEqual(w === 1440 ? 520 : w - 30);
      await page.screenshot({ path: `${SHOTS}/modal-${name}-${tag}.png` });
    }
    await page.goto("/dev-harness/update");
    await page.getByTestId("open-update").click();
    expect(await width(page, "dialog"), `update dialog at ${w}px`).toBeLessThanOrEqual(w === 1440 ? 520 : w - 30);
    await page.screenshot({ path: `${SHOTS}/modal-update-${tag}.png` });
  }
});
