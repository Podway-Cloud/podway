import { test, expect } from "@playwright/test";
import { login, seedRelayConnection } from "./helpers";

/**
 * Settings → the RelayConnectCard, the owner's own place to bring a relay up. Only the
 * cockpit's ⓘ explainer was tested before; this covers the actual command-minting flow.
 */
test.describe("settings — relay connect", () => {
  test("mint a pairing command, see it with a countdown, and regenerate", async ({ page, context }) => {
    // Copy uses navigator.clipboard; grant it so the copy button doesn't error.
    await context.grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => undefined);
    await login(page, "approved");
    await page.goto("/dashboard/settings/connections#relay");

    // The card's title, renamed for new users (2026-11-24). What follows — the badge, the minted
    // command, the countdown — is what actually proves the card works.
    await expect(page.locator("#relay").getByRole("heading", { name: "Home connection (relay)" })).toBeVisible();
    // No relay running for a fresh owner.
    await expect(page.getByText("Not connected")).toBeVisible();

    // Generate the one-line command the owner runs on their own machine.
    await page.getByRole("button", { name: /^Generate command$/i }).click();
    const code = page.locator("code", { hasText: /npx @podway\/relay@latest start/i });
    await expect(code).toBeVisible({ timeout: 15_000 });
    await expect(code).toContainText("--code");
    // The card states the single-use code's countdown.
    await expect(page.getByText(/expires in about/i)).toBeVisible();

    // The copy control is present (clipboard result varies headless — don't assert the toast).
    await expect(page.getByRole("button").filter({ has: page.locator("svg") }).first()).toBeVisible();

    // Regenerate mints a fresh command (the code is single-use).
    const first = (await code.textContent()) ?? "";
    await page.getByRole("button", { name: /Generate a new one/i }).click();
    await expect(async () => {
      const next =
        (await page.locator("code", { hasText: /@podway\/relay@latest start/i }).textContent()) ?? "";
      expect(next).toMatch(/--code/);
      expect(next).not.toEqual(first);
    }).toPass({ timeout: 15_000 });
  });
});

test("a connected relay shows its health report, flags memory-high + outdated, and Disconnect revokes it", async ({ page }) => {
  await login(page, "approved"); // creates the user the seed attaches the relay to
  const relay = await seedRelayConnection("approved@podway.test", { version: "0.2.7", rssMb: 280, uptimeSec: 3600, restarts: 2, lastExitReason: "no gateway link for 5 min" });
  try {
    await page.goto("/dashboard/settings/connections#relay");
    const card = page.locator("#relay");
    await expect(card.getByText("Connected", { exact: true })).toBeVisible();
    await expect(card.getByText("v0.2.7 · 280 MB · restarted 2× (last: no gateway link for 5 min)")).toBeVisible();
    await expect(card.locator('[data-flag="memory-high"]')).toBeVisible();
    await expect(card.locator('[data-flag="outdated"]')).toContainText("npm i -g @podway/relay@latest");

    await card.getByRole("button", { name: "Disconnect…" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Disconnect" }).click();
    await expect(card.getByText("Not connected", { exact: true })).toBeVisible({ timeout: 15_000 });
    expect(await relay.tokens()).toBe(0);
  } finally {
    await relay.cleanup();
  }
});

// Settings is ONE page with tabs on top (owner, 2026-12-07) — it replaced the per-category sub-items under
// Settings in the menu. The tab is in the path, so the old /dashboard/settings/<id> links open on that tab.
const TABS = ["Notifications", "Updates", "Connections", "Sign-in", "Appearance"];

test("the menu lists Settings once, with no sub-items and no Agents chat (desktop + phone)", async ({ page }) => {
  await login(page, "approved");
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto("/dashboard/settings/connections");
  const sidebar = page.getByTestId("sidebar");
  await expect(sidebar.getByTestId("nav-link").filter({ hasText: "Settings" })).toHaveAttribute("aria-current", "page");
  for (const sub of [...TABS, "Agents chat"]) await expect(sidebar.getByRole("link", { name: sub, exact: true })).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  const menu = page.getByRole("dialog", { name: "Menu" });
  await expect(async () => {
    await page.locator('header button[aria-label="Menu"]').click();
    await expect(menu).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await expect(menu.getByTestId("nav-link")).toHaveText(["Pods", "Create a pod", "Settings"]);
  // Settings is a plain link on the phone too (it was a toggle that unfolded the categories).
  await menu.getByTestId("nav-link").filter({ hasText: "Settings" }).click();
  await expect(menu).toBeHidden();

  // Hidden from the menu only: the page itself still works.
  await page.goto("/dashboard/chat");
  await expect(page.getByRole("heading", { level: 1, name: "Agents chat" })).toBeVisible();
});

test("Settings is one page with tabs on top; each tab shows its content; old sub-URLs open their tab", async ({ page }) => {
  await login(page, "approved");
  await page.goto("/dashboard/settings");
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
  await expect(page.getByRole("tab")).toHaveText(TABS);
  await expect(page.getByRole("tab", { name: "Notifications" })).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(/\/dashboard\/settings$/);

  // Each tab shows its own content, and the URL follows (a refresh stays on it).
  const panel = page.getByRole("tabpanel");
  const content: [string, RegExp][] = [
    ["Notifications", /Sign-in reminder emails/],
    ["Updates", /New Podway versions/],
    ["Connections", /Home connection \(relay\)/],
    ["Sign-in", /How you get into Podway/],
    ["Appearance", /How the dashboard looks/],
  ];
  for (const [name, text] of content) {
    await page.getByRole("tab", { name }).click();
    await expect(page.getByRole("tab", { name })).toHaveAttribute("aria-selected", "true");
    await expect(panel).toContainText(text);
  }
  await expect(page).toHaveURL(/\/dashboard\/settings\/appearance$/);
  await page.reload();
  await expect(page.getByRole("tab", { name: "Appearance" })).toHaveAttribute("aria-selected", "true");

  // An old per-category link (emails, the agent's relay note) lands on that tab — #relay included.
  await page.goto("/dashboard/settings/connections#relay");
  await expect(page.getByRole("tab", { name: "Connections" })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#relay").getByRole("heading", { name: "Home connection (relay)" })).toBeVisible();
  await page.goto("/dashboard/settings/updates");
  await expect(page.getByRole("tab", { name: "Updates" })).toHaveAttribute("aria-selected", "true");
  // An unknown tab is "not found", as before (the dev server streams it with a 200, so check the page).
  await page.goto("/dashboard/settings/nope");
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();

  // Phone: the strip scrolls sideways inside itself; the page never does.
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/dashboard/settings/signin");
  await expect(page.getByRole("tab", { name: "Sign-in" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "Appearance" }).click();
  await expect(panel).toContainText(/How the dashboard looks/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  expect(await page.getByRole("main").evaluate((m) => m.scrollWidth - m.clientWidth)).toBeLessThanOrEqual(1);
});
