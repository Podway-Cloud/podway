import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { WEB_PORT } from "./ports";

// F08 (QA, 2026-11-23): before any choice, podway.io set _gcl_au (podway.io) and test_cookie / IDE
// (.doubleclick.net), because the Ads storage was granted by default. This loads the REAL Google tag
// (routed from PODWAY_E2E_GTAG_SRC, see components/google-analytics.tsx) and checks cookies + network.
const AD_COOKIES = ["_gcl_au", "IDE", "test_cookie"];
const AD_HOST = /doubleclick\.net|googleads\.|googlesyndication\.com/;

async function gaContext(ctx: BrowserContext) {
  await ctx.addCookies([{ name: "pw_e2e_ga", value: "1", url: `http://localhost:${WEB_PORT}` }]);
  const collects: string[] = [];
  const adSetCookies: string[] = [];
  await ctx.route("http://127.0.0.1:9/gtag.js", async (r) => {
    const res = await r.fetch({ url: "https://www.googletagmanager.com/gtag/js?id=G-MRFZY65HKR" });
    await r.fulfill({ response: res });
  });
  // GA hits are recorded and answered here, so the test never writes to the real property.
  await ctx.route(/google-analytics\.com\/g\/collect/, async (r) => {
    collects.push(r.request().url());
    await r.fulfill({ status: 204 });
  });
  ctx.on("response", async (res) => {
    if (!AD_HOST.test(new URL(res.url()).host)) return;
    const sc = (await res.allHeaders().catch(() => ({}) as Record<string, string>))["set-cookie"];
    if (sc) adSetCookies.push(`${res.url().slice(0, 80)} → ${sc.split(";")[0]}`);
  });
  return { collects, adSetCookies };
}

const cookieNames = async (ctx: BrowserContext) => (await ctx.cookies()).map((c) => c.name);
const gtagLoaded = (page: Page) => page.waitForFunction(() => typeof (window as { google_tag_manager?: unknown }).google_tag_manager === "object", null, { timeout: 30_000 });

test("no ad cookies before consent; Accept turns analytics and ads storage on", async ({ browser }) => {
  const ctx = await browser.newContext();
  const net = await gaContext(ctx);
  const page = await ctx.newPage();
  await page.goto("/privacy");
  await gtagLoaded(page);
  await page.waitForTimeout(4_000); // the Ads tag loads a second script, then pings

  const before = await cookieNames(ctx);
  expect(before.filter((n) => AD_COOKIES.includes(n) || n.startsWith("_ga"))).toEqual([]);
  expect(await page.evaluate(() => document.cookie)).not.toMatch(/(^|; )(_gcl_au|_ga)\b/);
  expect(net.adSetCookies).toEqual([]);
  // Any GA hit before the choice is cookieless with every storage denied (gcs=G100).
  for (const u of net.collects) expect(new URL(u).searchParams.get("gcs")).toBe("G100");

  await page.getByRole("dialog", { name: "Cookie consent" }).getByRole("button", { name: "Accept" }).click();
  // Analytics works: a consented GA hit (gcs=G111: ads + analytics granted) and the _ga cookie.
  await expect.poll(() => net.collects.some((u) => new URL(u).searchParams.get("gcs") === "G111"), { timeout: 20_000 }).toBe(true);
  await expect.poll(() => cookieNames(ctx), { timeout: 20_000 }).toContain("_ga");
  await ctx.close();
});

test("Decline keeps every ad and analytics cookie off", async ({ browser }) => {
  const ctx = await browser.newContext();
  const net = await gaContext(ctx);
  const page = await ctx.newPage();
  await page.goto("/privacy");
  await gtagLoaded(page);
  await page.getByRole("dialog", { name: "Cookie consent" }).getByRole("button", { name: "Decline" }).click();
  await page.reload();
  await gtagLoaded(page);
  await page.waitForTimeout(4_000);
  expect((await cookieNames(ctx)).filter((n) => AD_COOKIES.includes(n) || n.startsWith("_ga"))).toEqual([]);
  expect(net.adSetCookies).toEqual([]);
  await ctx.close();
});
