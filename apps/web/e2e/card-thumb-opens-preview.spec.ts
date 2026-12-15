import { test, expect } from "@playwright/test";

// A tiny valid PNG so the thumbnail renders (the harness pods have no real preview-shot).
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

test("the card's preview thumbnail opens the preview and lights up on hover", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.route("**/api/pods/*/preview-shot", (r) => r.fulfill({ contentType: "image/png", body: PNG }));
  await page.goto("/dev-harness/dashboard");
  const thumb = page.getByRole("link", { name: "Open preview", exact: true }).first();
  await expect(thumb).toBeVisible();
  await expect(thumb).toHaveAttribute("href", "https://acme-storefront.preview.podway.app");
  await expect(thumb).toHaveAttribute("target", "_blank");
  const border = () => thumb.evaluate((el) => getComputedStyle(el).borderColor);
  const before = await border();
  await thumb.hover();
  await expect.poll(border).not.toBe(before);
});
