import { test, expect } from "@playwright/test";

// The agent-computer landing is white by default; the header toggle switches to the original dark look, and
// the choice survives a reload with no white flash (set before paint) — owner, 2026-11-10.
test("landing theme: light by default, the toggle switches to dark, and dark persists across reload", async ({ page }) => {
  await page.goto("/agent-computer");
  const root = page.locator("[data-landing-root]");
  // The name says what a press does, so it changes with the theme (QA F19); aria-pressed carries the state.
  const toggle = page.getByRole("button", { name: /^Switch to (dark|light) theme$/ });
  await expect(root).not.toHaveAttribute("data-theme", "dark");
  await expect(root).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(toggle).toHaveAccessibleName("Switch to dark theme");

  // Retried until hydration attaches the click handler.
  await expect(async () => {
    await toggle.click();
    await expect(root).toHaveAttribute("data-theme", "dark", { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await expect(root).toHaveCSS("background-color", "rgb(11, 15, 17)");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(toggle).toHaveAccessibleName("Switch to light theme");

  await page.reload();
  // Set by the inline script before hydration — read before any client code could change it.
  await expect(root).toHaveAttribute("data-theme", "dark");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");

  await toggle.click();
  await expect(root).not.toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(root).not.toHaveAttribute("data-theme", "dark");
});
