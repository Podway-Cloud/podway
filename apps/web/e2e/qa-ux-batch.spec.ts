import { test, expect, type Page } from "@playwright/test";
import { login } from "./helpers";

/** QA UX batch (podway.io review, owner-approved 2026-11-23). F02 and F15 are unit-tested in
 * test/free-pod-wizard.test.ts (billing is off in e2e, so the create page shows no free line here). */

const SHOTS = process.env.UXQA_SHOTS; // set to save the review screenshots (phone + desktop)
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };
async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/ux-${name}.png` });
}

test("F06: an unknown URL gets the site 404 — header nav, a way home, the right title (phone + desktop)", async ({ page }) => {
  for (const [tag, vp] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
    await page.setViewportSize(vp);
    const res = await page.goto("/no-such-page-qa");
    expect(res?.status()).toBe(404);
    await expect(page).toHaveTitle("Page not found · Podway");
    await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
    const nav = page.getByRole("navigation", { name: "Primary navigation" });
    await expect(nav.getByRole("link", { name: "Docs" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Pricing" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Go to the home page" })).toHaveAttribute("href", "/");
    await expect(page.getByRole("link", { name: "Browse the apps" })).toBeVisible();
    await shot(page, `404-${tag}`);
  }
  // A missing docs page keeps the docs layout and the same title.
  await page.setViewportSize(DESKTOP);
  const res = await page.goto("/docs/no-such-doc-qa");
  expect(res?.status()).toBe(404);
  await expect(page).toHaveTitle("Page not found · Podway");
  await expect(page.getByRole("link", { name: "Docs home" })).toBeVisible();
  // /start carries the homepage title, not the retired tagline.
  await page.goto("/start?tab=apps");
  await expect(page).not.toHaveTitle(/persistent home for your coding agents/);
});

test("F12 + F25 + F21: the landing counts and names apps from the catalog; the catalog filters", async ({ page }) => {
  await page.goto("/selfhost");
  const more = page.getByRole("link", { name: /^Explore all \d+ supported apps/ });
  const count = Number((await more.textContent())!.match(/\d+/)![0]);
  // Catalog names, not the lineup's own spelling.
  const apps = page.locator("#apps");
  await expect(apps.getByText("Stirling PDF", { exact: true })).toBeVisible();
  await expect(apps.getByText("listmonk", { exact: true })).toBeVisible();
  await expect(apps.getByText("Stirling-PDF", { exact: true })).toHaveCount(0);

  await page.goto("/start?tab=apps&all=1");
  const grid = page.getByTestId("catalog-apps");
  const cards = grid.getByRole("link", { name: /^Launch / });
  await expect(cards.first()).toBeVisible();
  expect(await cards.count()).toBe(count);

  // F21: the search narrows the grid by name or description, and says so when nothing matches.
  const search = page.getByRole("searchbox", { name: "Search apps" });
  await expect(async () => {
    await search.fill("twenty");
    await expect(cards).toHaveCount(1, { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await expect(cards.first()).toHaveAccessibleName("Launch Twenty");
  await search.fill("newsletter");
  expect(await cards.count()).toBeLessThan(count);
  await expect(grid.getByRole("link", { name: "Launch listmonk" })).toBeVisible();
  await search.fill("zzzz-nothing");
  await expect(cards).toHaveCount(0);
  await expect(page.getByText("No app matches “zzzz-nothing”.")).toBeVisible();
});

test("F21: the signed-in catalog has the filter too (screenshots)", async ({ page }) => {
  await login(page, "uxqa");
  for (const [tag, vp] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
    await page.setViewportSize(vp);
    await page.goto("/dashboard/create?all=1&tab=apps");
    const search = page.getByRole("searchbox", { name: "Search apps" });
    await expect(async () => {
      await search.fill("analytics");
      await expect(page.getByRole("link", { name: "Launch Twenty" })).toHaveCount(0, { timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
    await expect(page.getByRole("link", { name: /^Launch / }).first()).toBeVisible();
    await shot(page, `app-filter-${tag}`);
  }
});

test("F22: with no pods, Agents chat is one empty state with Create a pod, and no New channel", async ({ page }) => {
  await login(page, "uxqa");
  for (const [tag, vp] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
    await page.setViewportSize(vp);
    await page.goto("/dashboard/chat");
    await expect(page.getByRole("heading", { level: 1, name: "Agents chat" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Agents chat needs a pod" })).toBeVisible();
    await expect(page.getByTestId("chat-no-pods").getByRole("link", { name: "Create a pod" })).toHaveAttribute("href", "/dashboard/create");
    await expect(page.getByRole("button", { name: "New channel…" })).toHaveCount(0);
    await expect(page.getByTestId("agents-chat")).toHaveCount(0);
    await expect(page.getByRole("main").getByText("Agents chat", { exact: true })).toHaveCount(1); // the h1 only
    await shot(page, `chat-empty-${tag}`);
  }
});

test("F09: the phone menu is a dialog — focus moves in, Escape closes it and focus returns", async ({ page }) => {
  await login(page, "uxqa");
  await page.setViewportSize(PHONE);
  await page.goto("/dashboard/settings");
  // By label, not role: while the modal is open the page behind it (☰ included) is aria-hidden.
  const burger = page.locator('header button[aria-label="Menu"]');
  const menu = page.getByRole("dialog", { name: "Menu" });
  await expect(async () => {
    await burger.click();
    await expect(menu).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await expect(burger).toHaveAttribute("aria-expanded", "true");
  // Focus is inside the menu, not left on the page behind it.
  await expect.poll(() => menu.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await expect(menu.getByTestId("nav-link").filter({ hasText: "Settings" })).toBeVisible();
  await page.waitForTimeout(400); // the slide-in finishes before the screenshot
  await shot(page, "drawer-phone");
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(burger).toBeFocused();
  // A tap on the backdrop closes it too.
  await burger.click();
  await expect(menu).toBeVisible();
  await page.mouse.click(370, 400);
  await expect(menu).toBeHidden();
});

test("F10: the cookie bar never covers the account menu (desktop rail; the phone menu is in phone-menu-tips.spec)", async ({ page }) => {
  await login(page, "uxqa");
  await page.context().clearCookies({ name: "pb-cookie-consent" }); // a first visit: the bar shows
  // By label: the phone menu (a modal) aria-hides the rest of the page, the bar included.
  const banner = page.locator('[aria-label="Cookie consent"]');
  const below = async (el: ReturnType<Page["getByTestId"]>) => {
    const a = (await el.boundingBox())!;
    const b = (await banner.boundingBox())!;
    return a.y + a.height <= b.y + 0.5;
  };

  await page.setViewportSize(DESKTOP);
  await page.goto("/dashboard/settings");
  await expect(page.getByRole("dialog", { name: "Cookie consent" })).toBeVisible();
  const account = page.getByTestId("sidebar").getByTestId("user-menu");
  await expect.poll(() => below(account)).toBe(true);
  await account.click({ timeout: 5_000 }); // fails with "intercepts pointer events" if the bar covers it
  await expect(page.getByRole("menuitem", { name: "Sign out" })).toBeVisible();
  await page.keyboard.press("Escape");
  await shot(page, "cookie-dashboard-desktop");
});

test("F17 + F18: phone headers keep Pricing and Docs; header and footer links are 44 px tap targets", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/agent-computer");
  const nav = page.getByRole("navigation", { name: "Primary navigation" });
  for (const name of ["Pricing", "Docs"]) {
    const link = nav.getByRole("link", { name });
    await expect(link).toBeVisible();
    expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  // Nothing in the header row spills past the screen.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  const footerLink = page.getByRole("navigation", { name: "Docs, blog, legal and support" }).getByRole("link", { name: "Privacy" });
  expect((await footerLink.boundingBox())!.height).toBeGreaterThanOrEqual(44);

  await page.goto("/selfhost");
  const docs = page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Docs" });
  expect((await docs.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  const terms = page.getByRole("navigation", { name: "Footer navigation" }).getByRole("link", { name: "Terms" });
  expect((await terms.boundingBox())!.height).toBeGreaterThanOrEqual(44);
});

test("F23: Settings → Updates has a timezone picker; the choice is saved", async ({ page }) => {
  await login(page, "uxqa");
  await page.goto("/dashboard/settings/updates");
  const tz = page.getByRole("combobox", { name: "Night update timezone" });
  // Preselected: the learned or browser zone (Playwright's default is the machine's).
  await expect(tz).not.toHaveText("Your timezone");
  await expect(async () => {
    await tz.click();
    await expect(page.getByRole("option", { name: "Pacific/Auckland" })).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await shot(page, "tz-picker-desktop");
  await page.getByRole("option", { name: "Pacific/Auckland" }).click();
  await expect(tz).toHaveText("Pacific/Auckland");
  await page.waitForTimeout(500); // the save round-trip
  await page.reload();
  await expect(tz).toHaveText("Pacific/Auckland");
});
