import { test, expect } from "@playwright/test";

// Per-app hosting pages v2 (openspec/specs/app-pages): each page renders its H1, the "Start my <App>" CTA into
// the create flow, a 6-shot captioned gallery, the honest-limits box, one "How Podway runs it" box, an FAQ
// and structured data; old /apps/<slug> links 301 here; others 404.
const APPS = [
  { slug: "listmonk", name: "Listmonk", cta: "Start my Listmonk" },
  { slug: "vaultwarden", name: "Vaultwarden", cta: "Start my Vaultwarden" },
  { slug: "paperless-ngx", name: "Paperless-ngx", cta: "Start my Paperless-ngx" },
  { slug: "open-webui", name: "Open WebUI", cta: "Start my Open WebUI" },
  { slug: "librechat", name: "LibreChat", cta: "Start my LibreChat" },
  { slug: "anythingllm", name: "AnythingLLM", cta: "Start my AnythingLLM" },
  // Owner-approved copy in its own sections (no v2 lists, no hosting box).
  { slug: "openclaw", name: "OpenClaw", cta: "Start my OpenClaw", headings: ["What you need", "Is it safe?", "What does it cost?", "Why run it on Podway", "FAQ"] },
  { slug: "hermes-agent", name: "Hermes Agent", cta: "Start my Hermes Agent" },
  { slug: "uptime-kuma", name: "Uptime Kuma", cta: "Start my Uptime Kuma" },
  { slug: "checkmate", name: "Checkmate", cta: "Start my Checkmate" },
  { slug: "kroki", name: "Kroki", cta: "Start my Kroki" },
  { slug: "password-pusher", name: "Password Pusher", cta: "Start my Password Pusher" },
];
const V2_HEADINGS = ["Why people pick it", "Know before you choose", "Pick something else if", "Before you start", "How Podway runs it", "FAQ"];

for (const app of APPS) {
  test(`/host/${app.slug}: H1, CTA, 6-shot gallery, sections, JSON-LD and canonical`, async ({ page }) => {
    const res = await page.goto(`/host/${app.slug}`);
    expect(res?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Host ${app.name} on Podway`);
    const cta = page.getByRole("link", { name: app.cta, exact: true });
    await expect(cta).toHaveAttribute("href", new RegExp(`^/start\\?app=${app.slug}(&|$)`));

    const gallery = page.getByRole("region", { name: `${app.name} screenshots` });
    const shots = gallery.locator("figure");
    await expect(shots).toHaveCount(6);
    for (let i = 0; i < 6; i++) {
      await expect(shots.nth(i).locator(`img[src^="/host/${app.slug}/"]`)).toHaveAttribute("alt", /.{10,}/);
      await expect(shots.nth(i).locator("figcaption")).toHaveText(/.{10,}/);
    }
    const first = shots.first().locator("img");
    await expect(first).toBeVisible();
    expect(await first.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);

    // Desktop: a thumbnail brings its shot into the frame.
    await page.getByRole("button", { name: /^Show: / }).nth(3).click();
    await expect(page.getByRole("button", { name: /^Show: / }).nth(3)).toHaveAttribute("aria-current", "true");
    await expect(shots.nth(3).locator("img")).toBeInViewport();

    for (const h of app.headings ?? V2_HEADINGS) {
      await expect(page.getByRole("heading", { level: 2, name: h })).toBeVisible();
    }
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", `https://podway.io/host/${app.slug}`);

    const raw = await page.locator('script[type="application/ld+json"]').first().textContent();
    const ld = JSON.parse(raw ?? "{}");
    expect(ld["@graph"].map((n: { "@type": string }) => n["@type"])).toEqual(["SoftwareApplication", "BreadcrumbList", "FAQPage"]);
    expect(ld["@graph"][2].mainEntity.length).toBeGreaterThanOrEqual(3);
    expect(raw).not.toMatch(/aggregateRating/i);
  });
}

test("/apps/<slug> 301s to /host/<slug> for pages that exist; others still go to /#apps", async ({ request }) => {
  for (const app of APPS) {
    const res = await request.get(`/apps/${app.slug}`, { maxRedirects: 0 });
    expect(res.status()).toBe(301);
    expect(res.headers()["location"]).toBe(`/host/${app.slug}`);
  }
  const other = await request.get("/apps/umami", { maxRedirects: 0 });
  expect(other.status()).toBe(307);
  expect(other.headers()["location"]).toBe("/#apps");
});

test("an app without a page is a 404", async ({ request }) => {
  expect((await request.get("/host/umami")).status()).toBe(404);
});

test("phone: no horizontal scroll, swipe gallery with dots, sticky CTA visible", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  for (const app of APPS) {
    await page.goto(`/host/${app.slug}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await expect(page.getByRole("link", { name: `${app.cta} — free` })).toBeInViewport();
    const dots = page.getByRole("button", { name: /^Show screenshot \d$/ });
    await expect(dots).toHaveCount(6);
    await dots.nth(2).click();
    await expect(dots.nth(2), app.slug).toHaveAttribute("aria-current", "true");
  }
  await ctx.close();
});

// GTM, 2026-11-15: on a phone the cookie banner covered the sticky "Start my <App> — free" bar.
test("phone: the sticky CTA sits above the cookie banner, not under it", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: { cookies: [], origins: [] } });
  const page = await ctx.newPage();
  await page.goto("/host/listmonk");
  const banner = page.getByRole("dialog", { name: "Cookie consent" });
  await expect(banner).toBeVisible();
  const cta = page.getByRole("link", { name: "Start my Listmonk — free" });
  await expect(cta).toBeInViewport();
  await expect
    .poll(async () => {
      const [c, b] = [await cta.boundingBox(), await banner.boundingBox()];
      return c && b ? c.y + c.height <= b.y + 1 : false;
    })
    .toBe(true);
  await cta.click({ trial: true }); // clickable: nothing covers it
  await ctx.close();
});
