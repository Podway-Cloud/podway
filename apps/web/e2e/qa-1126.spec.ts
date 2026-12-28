import { test, expect, type Page } from "@playwright/test";
import { login } from "./helpers";

/** QA report 2026-11-26 (podway ops): A) "Explore all N apps" lands a signed-in new user on the full list,
 * B) the /agent-computer header fits a phone, C) the hero's "or N more" agrees with "Explore all N". */

const SHOTS = process.env.QA1126_SHOTS; // set to save the review screenshots
async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/qa1126-${name}.png` });
}

async function exploreAllCount(page: Page): Promise<number> {
  const link = page.getByRole("link", { name: /^Explore all \d+ supported apps/ });
  return Number((await link.textContent())!.match(/\d+/)![0]);
}

test("A: signed in with no pods, 'Explore all N apps' opens the full catalog (N cards), ref kept", async ({ page }) => {
  await login(page, "uxqa"); // stays at zero pods, so a plain catalog link shows the first-pod screen
  await page.goto("/selfhost");
  const count = await exploreAllCount(page);
  await page.getByRole("link", { name: /^Explore all \d+ supported apps/ }).click();
  await page.waitForURL(/\/dashboard\/create\?/);
  const cards = page.getByTestId("catalog-apps").getByRole("link", { name: /^Launch / });
  await expect(cards.first()).toBeVisible();
  expect(await cards.count()).toBe(count);
  await expect(page.getByRole("heading", { name: "Start your first pod" })).toHaveCount(0);
  const url = new URL(page.url());
  expect(url.searchParams.get("all")).toBe("1");
  expect(url.searchParams.get("ref")).toBe("selfhost-full-catalog");
  await shot(page, "explore-all-signed-in");

  // "Start free" (a plain tab=apps link) still opens the first-pod screen (dashboard spec).
  await page.goto("/start?tab=apps&ref=selfhost-landing");
  await expect(page.getByText("Start your first pod")).toBeVisible();
});

for (const width of [320, 360, 390]) {
  for (const signedIn of [false, true]) {
    const tag = `${width}-${signedIn ? "signed-in" : "signed-out"}`;
    test(`B: /agent-computer header fits at ${tag}: no overlap, nothing past the viewport`, async ({ page }) => {
      if (signedIn) await login(page, "uxqa");
      await page.setViewportSize({ width, height: 760 });
      await page.goto("/agent-computer");
      const header = page.locator("header").first();
      const nav = header.getByRole("navigation", { name: "Primary navigation" });
      await expect(nav.getByRole("link", { name: "Docs" })).toBeVisible();
      await expect(nav.getByRole("button", { name: /^Switch to (dark|light) theme$/ })).toBeVisible();
      await expect(nav.getByRole("link", { name: signedIn ? /Dashboard/ : "Sign in" })).toBeVisible();

      const items = [header.getByRole("link", { name: "Podway home" }), ...(await nav.locator(":scope > *").all())];
      const boxes = [];
      for (const item of items) {
        if (!(await item.isVisible())) continue;
        const b = (await item.boundingBox())!;
        boxes.push({ name: (await item.textContent())?.trim() || (await item.getAttribute("aria-label")) || "?", ...b });
      }
      expect(boxes.length).toBeGreaterThanOrEqual(4);
      for (const b of boxes) {
        expect(b.x, `${b.name} starts on screen`).toBeGreaterThanOrEqual(0);
        expect(b.x + b.width, `${b.name} ends inside ${width}px`).toBeLessThanOrEqual(width);
      }
      // Left to right, each item ends before the next begins, with a visible gap (not touching).
      for (let i = 1; i < boxes.length; i++) {
        const prev = boxes[i - 1];
        expect(boxes[i].x - (prev.x + prev.width), `${prev.name} -> ${boxes[i].name} gap`).toBeGreaterThanOrEqual(6);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: SHOTS ? `${SHOTS}/qa1126-agent-computer-${tag}.png` : undefined, clip: { x: 0, y: 0, width, height: 140 } });
    });
  }
}

test("C: the hero's 'or N more' is the catalog count minus the apps it names, and matches 'Explore all N'", async ({ page }) => {
  await page.goto("/preview/landing/hero-upkeep");
  const total = await exploreAllCount(page);
  const line = (await page.getByText(/^Pick .+ or \d+ more\./).textContent())!;
  const [, names, more] = line.match(/^Pick (.+) or (\d+) more\./)!;
  const named = names.split(",").map((s) => s.trim()).filter(Boolean);
  expect(named).toContain("Ghost");
  expect(Number(more)).toBe(total - named.length);
  await page.getByText(/^Pick .+ or \d+ more\./).scrollIntoViewIfNeeded();
  await shot(page, "hero-variant");
});
