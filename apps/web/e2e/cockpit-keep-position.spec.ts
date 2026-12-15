import { test, expect, type Page } from "@playwright/test";
import { USERS } from "./users";
import { login, launchPod, waitForPodReady, scriptPodHealth, resetWalkthroughSeen } from "./helpers";

/**
 * The cockpit must never throw the owner back to the top while they work (owner, 2026-11-16: "the
 * cockpit page reloads while I'm in it — I lose my position on screen"). Each case scrolls down, acts,
 * and asserts the page was NOT reloaded (a window marker survives) and the scroll + tab held.
 */

/** The once-per-user connect tour scrolls to its own targets — real, but not what these tests measure. */
async function markWalkthroughSeen(): Promise<void> {
  const { Client } = await import("pg");
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const { dbUrl } = JSON.parse(readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8")) as { dbUrl: string };
  const c = new Client({ connectionString: dbUrl });
  await c.connect();
  try {
    await c.query(`UPDATE "user" SET walkthrough_seen_at = now() WHERE email = $1`, [USERS.approved.email]);
  } finally {
    await c.end();
  }
}

async function dismissWalkthrough(page: Page): Promise<void> {
  const tour = page.getByTestId("connect-walkthrough");
  if (await tour.isVisible({ timeout: 8000 }).catch(() => false)) {
    await tour.getByRole("button", { name: /^skip$/i }).click();
    await expect(tour).toBeHidden();
  }
}

/** Scroll well down the page and plant a marker a full reload would wipe. Returns the scrollY. */
async function scrollDownAndMark(page: Page): Promise<number> {
  const y = await page.evaluate(() => {
    (window as unknown as { __keep?: number }).__keep = 1;
    // The dashboard shell scrolls <main>, not the window.
    const m = document.querySelector("main")!;
    m.scrollTop = Math.max(0, m.scrollHeight - m.clientHeight - 40);
    return m.scrollTop;
  });
  expect(y, "the page must be tall enough to scroll for this test to mean anything").toBeGreaterThan(150);
  return y;
}

async function addSecret(page: Page, key: string): Promise<void> {
  await page.getByPlaceholder("Name").fill(key);
  await page.getByPlaceholder(/Enter value/i).fill("v1");
  await page.getByRole("button", { name: /^Add$/ }).click();
  await expect(page.getByText(key, { exact: true })).toBeVisible({ timeout: 20_000 });
}

async function expectPositionHeld(page: Page, y: number, tab: RegExp): Promise<void> {
  expect(await page.evaluate(() => (window as unknown as { __keep?: number }).__keep), "page reloaded").toBe(1);
  // Let any refresh land, then check scroll + tab.
  await page.waitForTimeout(1500);
  const now = await page.evaluate(() => document.querySelector("main")!.scrollTop);
  expect(Math.abs(now - y), `scrollTop moved ${y} → ${now}`).toBeLessThanOrEqual(5);
  await expect(page.getByRole("tab", { name: tab })).toHaveAttribute("aria-selected", "true");
}

test.describe("cockpit keeps your place", () => {
  test.use({ viewport: { width: 1280, height: 560 } });

  test("saving a secret does not move the page", async ({ page }) => {
    test.setTimeout(120_000);
    await login(page, "approved");
    await markWalkthroughSeen();
    const slug = await launchPod(page);
    await waitForPodReady(page, slug);
    await page.goto(`/dashboard/pods/${slug}?tab=secrets`);
    await dismissWalkthrough(page);
    // A loaded list (not the skeleton) — otherwise the skeleton→list swap itself moves the page.
    await addSecret(page, "PRE_ONE");
    await addSecret(page, "PRE_TWO");

    const y = await scrollDownAndMark(page);
    await page.getByPlaceholder("Name").fill("KEEP_POS");
    await page.getByPlaceholder(/Enter value/i).fill("v1");
    const y2 = await page.evaluate(() => document.querySelector("main")!.scrollTop); // fill may scroll the field into view
    await page.getByRole("button", { name: /^Add$/ }).click();
    await expect(page.getByText("KEEP_POS", { exact: true })).toBeVisible({ timeout: 20_000 });
    await expectPositionHeld(page, y2 || y, /secrets/i);
  });

  test("sharing a secret with another pod does not move the page", async ({ page }) => {
    test.setTimeout(150_000);
    await login(page, "approved");
    await markWalkthroughSeen();
    const other = await launchPod(page, "nextjs-starter", { name: "keep-target" });
    await waitForPodReady(page, other);
    const slug = await launchPod(page, "nextjs-starter", { name: "keep-source" });
    await waitForPodReady(page, slug);
    await page.goto(`/dashboard/pods/${slug}?tab=secrets`);
    await dismissWalkthrough(page);
    await addSecret(page, "PRE_ONE");
    await addSecret(page, "SHARE_POS");
    const row = page.locator("li", { hasText: "SHARE_POS" });

    const y = await scrollDownAndMark(page);
    await row.getByRole("button", { name: "More actions for SHARE_POS" }).click();
    await page.getByRole("menuitem", { name: /share with pod/i }).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("label", { hasText: "keep-target" }).first().click();
    await dialog.getByRole("button", { name: /^Share with/ }).click();
    await expect(page.getByText(/Shared SHARE_POS with/)).toBeVisible({ timeout: 20_000 });
    await expectPositionHeld(page, y, /secrets/i);
  });

  test("a status change (agent activity, remote control) does not move the page", async ({ page }) => {
    test.setTimeout(120_000);
    await login(page, "approved");
    await markWalkthroughSeen();
    const slug = await launchPod(page);
    await waitForPodReady(page, slug);
    await scriptPodHealth(slug, { agentStatus: "busy", rcState: "active" });
    await page.goto(`/dashboard/pods/${slug}?tab=control`);
    await dismissWalkthrough(page);
    await expect(page.getByText("Working").first()).toBeVisible({ timeout: 30_000 });

    const y = await scrollDownAndMark(page);
    await scriptPodHealth(slug, { agentStatus: "idle", rcState: "down" });
    await expect(page.getByText("Working")).toHaveCount(0, { timeout: 30_000 });
    await scriptPodHealth(slug, { agentStatus: "waiting", rcState: "active" });
    await page.waitForTimeout(12_000); // a live-poll period or so
    await expectPositionHeld(page, y, /control/i);
    await scriptPodHealth(slug, null);
  });

  test("the open connect tour does not scroll back on a cockpit re-render", async ({ page }) => {
    test.setTimeout(120_000);
    await login(page, "approved");
    const slug = await launchPod(page);
    await waitForPodReady(page, slug);
    await resetWalkthroughSeen(USERS.approved.email); // first visit: the tour is up
    await page.goto(`/dashboard/pods/${slug}?tab=control`);
    const tour = page.getByTestId("connect-walkthrough");
    await expect(tour).toBeVisible({ timeout: 30_000 });

    // Scroll to whichever end is farther from where the tour put us, so a jump back is unmistakable.
    const y = await page.evaluate(() => {
      (window as unknown as { __keep?: number }).__keep = 1;
      const m = document.querySelector("main")!;
      const max = m.scrollHeight - m.clientHeight;
      m.scrollTop = m.scrollTop > max / 2 ? 0 : max;
      return m.scrollTop;
    });
    // A status change re-renders the cockpit (the live poll) while the tour stays open.
    await scriptPodHealth(slug, { agentStatus: "waiting", rcState: "down" });
    await page.waitForTimeout(12_000); // a live-poll period or so
    await expect(tour).toBeVisible();
    await expectPositionHeld(page, y, /control/i);
    await scriptPodHealth(slug, null);
  });

  test("a new deploy never reloads the page under you; it reloads when hidden and puts you back", async ({ page }) => {
    test.setTimeout(120_000);
    await login(page, "approved");
    await markWalkthroughSeen();
    const slug = await launchPod(page);
    await waitForPodReady(page, slug);
    await page.goto(`/dashboard/pods/${slug}?tab=secrets`);
    await addSecret(page, "PRE_ONE");
    await addSecret(page, "PRE_TWO");
    // "A new deploy landed": the server now reports another build id than the page's.
    await page.route("**/api/version", (r) => r.fulfill({ json: { id: "a-newer-deploy" } }));

    const y = await scrollDownAndMark(page);
    // The owner comes back to the tab (the check runs) and keeps working: no reload under them.
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.waitForTimeout(3000);
    await expectPositionHeld(page, y, /secrets/i);

    // They switch away: the stale tab reloads in the background…
    const reloaded = page.waitForEvent("load");
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await reloaded;
    // …and on return it is the same tab at the same place.
    expect(await page.evaluate(() => (window as unknown as { __keep?: number }).__keep)).toBeUndefined();
    await expect(page.getByRole("tab", { name: /secrets/i })).toHaveAttribute("aria-selected", "true", { timeout: 20_000 });
    await expect
      .poll(() => page.evaluate(() => document.querySelector("main")!.scrollTop), { timeout: 10_000 })
      .toBeGreaterThanOrEqual(y - 5);
    expect(Math.abs((await page.evaluate(() => document.querySelector("main")!.scrollTop)) - y)).toBeLessThanOrEqual(5);
  });
});
