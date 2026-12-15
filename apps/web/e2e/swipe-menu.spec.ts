import { test, expect, devices, type CDPSession, type Page } from "@playwright/test";
import { login } from "./helpers";

/** On a phone a horizontal swipe opens (right) / closes (left) the menu on the main pages (owner, 2026-11-08). */
async function swipe(cdp: CDPSession, page: Page, from: [number, number], to: [number, number]) {
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from[0], y: from[1] }] });
  for (let i = 1; i <= 8; i++) {
    const x = from[0] + ((to[0] - from[0]) * i) / 8, y = from[1] + ((to[1] - from[1]) * i) / 8;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y }] });
    await page.waitForTimeout(16);
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

test("on a phone: swipe right opens the menu, swipe left closes it; vertical, edge and code-block swipes do not", async ({ browser }) => {
  const phone = await browser.newContext({ ...devices["Pixel 7"], baseURL: test.info().project.use.baseURL });
  const m = await phone.newPage();
  await login(m, "approved");
  const cdp = await phone.newCDPSession(m);
  const sidebar = m.getByRole("dialog", { name: "Menu" }); // the phone menu is a modal sheet (QA F09)

  for (const path of ["/dashboard", "/dashboard/create", "/dashboard/chat", "/dashboard/settings", "/dashboard/billing"]) {
    await m.goto(path);
    await expect(m.getByRole("button", { name: "Menu" })).toBeVisible();
    await expect(sidebar).toBeHidden();
    // The server-rendered page shows the ☰ before hydration attaches the listener: retry the swipe until it lands.
    await expect(async () => {
      await swipe(cdp, m, [80, 400], [300, 410]);
      await expect(sidebar, path).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
    if (path === "/dashboard") {
      await m.waitForTimeout(400); // let the drawer finish sliding in
      await m.screenshot({ path: "/tmp/claude-1000/-home-dev-work/71efbb78-f301-40f6-b1a3-75d0a9d24f1f/scratchpad/swipe/swipe-menu-phone.png" });
    }
    await swipe(cdp, m, [300, 400], [60, 405]);
    await expect(sidebar, path).toBeHidden();
  }

  // A vertical scroll, a start at the left edge (Safari's back gesture) and a swipe inside a code block: no menu.
  await m.goto("/dashboard/settings");
  // Hydrated first (a swipe opens + closes), so a "no menu" below is the rule at work, not a page not ready yet.
  await expect(async () => {
    await swipe(cdp, m, [80, 400], [300, 410]);
    await expect(sidebar).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await swipe(cdp, m, [300, 400], [60, 405]);
  await expect(sidebar).toBeHidden();
  // A slightly diagonal right swipe opens the menu and blocks the page scroll for that touch (owner, 2026-11-10:
  // it scrolled a bit first); a vertical swipe is never blocked. CDP touches do not scroll the page, so the
  // check is the browser's own "scroll cancelled" flag on each touchmove (read on window, after the handler).
  await m.evaluate(() => {
    const w = window as unknown as { moves: boolean[] };
    w.moves = [];
    window.addEventListener("touchmove", (e) => w.moves.push(e.defaultPrevented), { passive: true });
  });
  const moves = () => m.evaluate(() => (window as unknown as { moves: boolean[] }).moves.splice(0));
  await swipe(cdp, m, [80, 400], [300, 450]);
  await expect(sidebar).toBeVisible();
  const side = await moves();
  expect(side.length).toBeGreaterThan(3);
  expect(side.every(Boolean)).toBe(true);
  await swipe(cdp, m, [300, 400], [60, 405]);
  await expect(sidebar).toBeHidden();
  await moves();
  await swipe(cdp, m, [200, 600], [230, 250]);
  await expect(sidebar).toBeHidden();
  const down = await moves();
  expect(down.length).toBeGreaterThan(3);
  expect(down.some(Boolean)).toBe(false);
  await swipe(cdp, m, [8, 400], [250, 400]);
  await expect(sidebar).toBeHidden();
  await m.evaluate(() => {
    const pre = document.createElement("pre");
    pre.id = "wide-code";
    pre.style.cssText = "position:fixed;top:300px;left:20px;width:300px;overflow-x:auto;z-index:20;background:#000";
    pre.textContent = "x".repeat(400);
    document.body.appendChild(pre);
  });
  await swipe(cdp, m, [100, 310], [290, 312]);
  await expect(sidebar).toBeHidden();
  await phone.close();
});
