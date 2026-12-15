import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { login, launchPod, scriptPodHealth } from "./helpers";
import { USERS } from "./users";

/** Owner asks, 2026-11-25: the phone menu's Settings expands in place; the account item stays at the bottom
 * of the menu with the cookie bar shown; a passkey tip after a Claude reconnect; a stale session explains
 * why a passkey can't be added. */
const SHOTS = process.env.UXQA_SHOTS; // set to save the review screenshots
const PHONE = { width: 390, height: 844 };
const THEMES = ["light", "dark"] as const;

async function theme(page: Page, t: (typeof THEMES)[number]) {
  await page.evaluate((v) => localStorage.setItem("podway-theme", v), t);
}
async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/ux-${name}.png` });
}
async function openMenu(page: Page) {
  const menu = page.getByRole("dialog", { name: "Menu" });
  await expect(async () => {
    await page.locator('header button[aria-label="Menu"]').click();
    await expect(menu).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await page.waitForTimeout(400); // the slide-in finishes
  return menu;
}
async function sql(text: string, params: unknown[]) {
  const { Client } = await import("pg");
  const { dbUrl } = JSON.parse(readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8")) as { dbUrl: string };
  const c = new Client({ connectionString: dbUrl });
  await c.connect();
  try {
    await c.query(text, params);
  } finally {
    await c.end();
  }
}

// Settings is one page with tabs since 2026-12-07; the menu's Settings item is a plain link again (it used to
// unfold the category pages in place).
test("phone menu: Settings is one link — a tap opens the Settings page and closes the menu", async ({ page }) => {
  await login(page, "uxqa");
  await page.setViewportSize(PHONE);
  await page.goto("/dashboard");
  for (const t of THEMES) {
    await theme(page, t);
    await page.reload();
    const menu = await openMenu(page);
    await page.waitForTimeout(300); // the slide-in finishes before the shot
    await shot(page, `menu-settings-${t}`);
    await menu.getByTestId("nav-link").filter({ hasText: "Settings" }).click();
    await expect(page).toHaveURL(/\/dashboard\/settings$/);
    await expect(menu).toBeHidden();
    await expect(page.getByRole("tab", { name: "Notifications" })).toHaveAttribute("aria-selected", "true");
    await page.goto("/dashboard");
  }
});

test("phone menu: with the cookie bar shown, the account item sits at the bottom of the menu", async ({ page }) => {
  await login(page, "uxqa");
  await page.context().clearCookies({ name: "pb-cookie-consent" }); // a first visit: the bar shows
  await page.setViewportSize(PHONE);
  await page.goto("/dashboard");
  const banner = page.locator('[aria-label="Cookie consent"]');
  for (const t of THEMES) {
    await theme(page, t);
    await page.reload();
    await expect(banner).toBeVisible();
    const menu = await openMenu(page);
    const account = menu.getByTestId("user-menu");
    const m = (await menu.boundingBox())!;
    const a = (await account.boundingBox())!;
    // The sheet's own 16px padding is the only gap under the account item — no band the bar's height.
    expect(m.y + m.height - (a.y + a.height)).toBeLessThanOrEqual(17);
    await shot(page, `menu-cookie-bar-${t}`);
    await account.click({ timeout: 5_000 }); // fails with "intercepts pointer events" if the bar is on top
    await expect(page.getByRole("menuitem", { name: "Sign out" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
  }
});

test("after a Claude reconnect lands, one passkey tip shows; Not now hides it for good", async ({ page }) => {
  test.setTimeout(150_000);
  await login(page, "approved");
  await page.setViewportSize(PHONE);
  const slug = await launchPod(page);
  const tip = page.getByTestId("claude-passkey-tip");
  const reconnect = async () => {
    await scriptPodHealth(slug, { claudeAuthUrl: "https://claude.ai/oauth/authorize?reauth=1", expiresAt: Date.now() + 6 * 864e5 });
    await page.goto(`/dashboard/pods/${slug}?wiz=reconnect:claude-code`);
    await expect(page.getByRole("heading", { name: "Sign in to Claude again" })).toBeVisible({ timeout: 30_000 });
    const popup = page.waitForEvent("popup");
    await page.getByRole("link", { name: /Sign in with Claude/i }).click();
    await (await popup).close();
    await page.getByPlaceholder(/Paste the code/i).fill("e2e-reauth-code");
    await page.getByRole("button", { name: /^Connect$/ }).click();
    await scriptPodHealth(slug, { claudeAuthUrl: null, expiresAt: Date.now() + 30 * 864e5 });
    await expect(page.getByRole("tab", { name: /control/i })).toBeVisible({ timeout: 20_000 });
  };
  // A plain visit to the pod shows no tip.
  await page.goto(`/dashboard/pods/${slug}`);
  await expect(page.getByRole("tab", { name: /control/i })).toBeVisible({ timeout: 25_000 });
  await expect(tip).toHaveCount(0);

  await reconnect();
  await expect(tip).toBeVisible();
  await expect(tip.getByRole("heading")).toHaveText("Sign in faster next time");
  const link = tip.getByRole("link", { name: /Add a Google passkey/ });
  await expect(link).toHaveAttribute("href", "https://myaccount.google.com/signinoptions/passkeys");
  await expect(link).toHaveAttribute("target", "_blank");
  // The connect walkthrough's first bubble would sit over the page in the shots.
  const skip = page.getByRole("button", { name: "Skip" });
  if (await skip.isVisible()) await skip.click(); // the tour is optional; not an assertion guard
  await page.getByRole("main").evaluate((m) => m.scrollTo(0, 0));
  for (const t of THEMES) {
    // The tip lives in page state (a reload drops it), so switch the theme attribute in place for the shots.
    await page.evaluate((v) => document.documentElement.setAttribute("data-theme", v), t);
    await page.waitForTimeout(300);
    await shot(page, `passkey-tip-${t}`);
  }
  await tip.getByRole("button", { name: "Not now" }).click();
  await expect(tip).toHaveCount(0);
  // Remembered: the tip never mounts again in this browser.
  expect(await page.evaluate(() => localStorage.getItem("podway:claude-passkey-tip-dismissed"))).toBe("1");
});

test("adding a passkey on a sign-in older than a day asks to sign in again (not a bare error)", async ({ page }) => {
  await login(page, "passkey");
  // better-auth only lets a sign-in from the last 24 hours add a passkey.
  await sql(`UPDATE session SET created_at = now() - interval '2 days' WHERE user_id = (SELECT id FROM "user" WHERE email = $1)`, [
    USERS.passkey.email,
  ]);
  await page.setViewportSize(PHONE);
  await page.goto("/dashboard/settings/signin");
  const card = page.getByTestId("passkeys-card");
  await card.getByRole("button", { name: "Add a passkey…" }).click();
  const stale = card.getByTestId("passkey-stale");
  await expect(stale).toContainText("To add a passkey, sign in again first.");
  await expect(stale.getByRole("button", { name: "Sign in again" })).toBeVisible();
  await shot(page, "passkey-stale-light");
  await stale.getByRole("button", { name: "Sign in again" }).click();
  await expect(page).toHaveURL(/\/signin\?next=/, { timeout: 15_000 });
});
