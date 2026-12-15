import { test, expect, type Locator } from "@playwright/test";
import { login } from "./helpers";

/** WCAG contrast of an element's text against what is actually painted behind it: walk up the
 * ancestors compositing background colours until an opaque one (body/html last, then white). */
async function contrast(el: Locator): Promise<number> {
  return el.evaluate((node) => {
    const parse = (s: string) => {
      const m = s.match(/rgba?\(([^)]+)\)/);
      if (!m) return [0, 0, 0, 0];
      const [r, g, b, a] = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
      return [r, g, b, a ?? 1];
    };
    const layers: number[][] = [];
    for (let n: Element | null = node; n; n = n.parentElement) {
      const c = parse(getComputedStyle(n).backgroundColor);
      if (c[3] > 0) layers.push(c);
      if (c[3] >= 1) break;
    }
    let bg = [255, 255, 255];
    for (const [r, g, b, a] of layers.reverse()) bg = [r * a + bg[0] * (1 - a), g * a + bg[1] * (1 - a), b * a + bg[2] * (1 - a)];
    const [fr, fg, fb, fa] = parse(getComputedStyle(node).color);
    const fgc = [fr * fa + bg[0] * (1 - fa), fg * fa + bg[1] * (1 - fa), fb * fa + bg[2] * (1 - fa)];
    const lum = (c: number[]) => {
      const [R, G, B] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * R + 0.7152 * G + 0.0722 * B;
    };
    const [hi, lo] = [lum(fgc), lum(bg)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  });
}

// QA 2026-11-23: on a light setup /docs painted a light content panel with the dark-theme H1 colour
// over a navy body, and the TOC's active item was dark-on-dark. One theme must apply to the whole page.
for (const colorScheme of ["light", "dark"] as const) {
  for (const siteTheme of [null, "light", "dark", "podway"] as const) {
    test(`/docs is readable — browser ${colorScheme}, site theme ${siteTheme ?? "default"}`, async ({ browser }) => {
      const ctx = await browser.newContext({ colorScheme, viewport: { width: 1280, height: 900 } });
      if (siteTheme) await ctx.addInitScript((t) => localStorage.setItem("podway-theme", t), siteTheme);
      const page = await ctx.newPage();
      await page.goto("/docs");
      const h1 = page.locator("#nd-page h1").first();
      await expect(h1).toHaveText("Podway documentation");
      expect(await contrast(h1)).toBeGreaterThanOrEqual(4.5);

      const active = page.locator('#nd-toc a[data-active="true"]').first();
      await expect(active).toBeVisible();
      expect(await contrast(active)).toBeGreaterThanOrEqual(4.5);
      // The TOC column sits on the page background, not on a different-theme body.
      const tocBg = await page.locator("#nd-toc").evaluate(() => getComputedStyle(document.body).backgroundColor);
      const pageBg = await page.locator("#nd-page").evaluate((n) => getComputedStyle(n).backgroundColor);
      expect(tocBg).toBe(pageBg);

      if (colorScheme === "light" && siteTheme !== "dark" && siteTheme !== "podway") {
        await page.screenshot({ path: `${process.env.PODWAY_UX_SHOTS ?? "test-results"}/docs-light.png` });
      }
      if (colorScheme === "dark" && siteTheme === "dark") {
        await page.screenshot({ path: `${process.env.PODWAY_UX_SHOTS ?? "test-results"}/docs-dark.png` });
      }
      await ctx.close();
    });
  }
}

test("/dashboard/chat has exactly one h1, on desktop and phone", async ({ page }) => {
  await login(page, "approved");
  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/dashboard/chat");
    // With no pods the page shows its empty state instead of the chat (QA F22); the one-h1 rule holds for both.
    await expect(page.getByTestId("agents-chat").or(page.getByTestId("chat-no-pods"))).toBeVisible();
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.locator("h1")).toHaveText("Agents chat");
    // The heading must not push the full-height chat past the viewport (main would scroll).
    expect.soft(await page.locator("main").evaluate((m) => m.scrollHeight - m.clientHeight), `main overflow at ${viewport.width}px`).toBeLessThanOrEqual(1);
    await page.screenshot({ path: `${process.env.PODWAY_UX_SHOTS ?? "test-results"}/chat-${viewport.width}.png` });
  }
});

// Docs v2 (2026-11-24): moved pages keep working for old links and search results.
test("moved docs pages redirect to their new home", async ({ page }) => {
  for (const [from, to, h1] of [
    ["/docs/claude-apps", "/docs/working-with-ai", "Working with your AI"],
    ["/docs/core-concepts/billing", "/docs/billing", "Sizes and billing"],
  ] as const) {
    const res = await page.goto(from);
    expect(res?.status(), from).toBe(200);
    expect(new URL(page.url()).pathname).toBe(to);
    await expect(page.locator("#nd-page h1").first()).toHaveText(h1);
  }
});
