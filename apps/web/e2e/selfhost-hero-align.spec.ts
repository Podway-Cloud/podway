import { test, expect } from "@playwright/test";
// On desktop the hero video's top lines up with the h1's top (owner, 2026-12-14), in both themes.
import { LANDING_THEME_KEY } from "../app/landing-theme";
for (const theme of ["light", "dark"])
  test(`selfhost align ${theme}`, async ({ page }) => {
    await page.addInitScript(([k, t]) => localStorage.setItem(k, t), [LANDING_THEME_KEY, theme]);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/selfhost");
    const h1 = (await page.getByRole("heading", { level: 1 }).boundingBox())!;
    const term = (await page.getByTestId("hero-video").boundingBox())!;
    expect(Math.abs(h1.y - term.y)).toBeLessThanOrEqual(2);
  });
