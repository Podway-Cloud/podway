import { test, expect, type Page } from "@playwright/test";

// The "Made with Podway" badge script (public/badge.js, served by this app) on a stand-in customer
// site: it must sit on top of anything the site does, dodge a corner chat widget, survive an SPA
// replacing the page, and stay gone once a visitor hides it.

const SITE = "https://site.test/";
const filler = "<h1>Acme</h1>" + "<p>Fresh bread daily.</p>".repeat(6);

async function open(page: Page, body: string, baseURL: string) {
  const js = await (await page.request.get(`${baseURL}/badge.js`)).text();
  await page.route("https://badge.test/badge.js", (r) => r.fulfill({ body: js, contentType: "text/javascript" }));
  await page.route(SITE, (r) =>
    r.fulfill({ contentType: "text/html", body: `<html><body>${body}<script src="https://badge.test/badge.js" async></script></body></html>` }),
  );
  await page.goto(SITE);
}

/** The badge host is on the page, a child of <html>, and is what a click at its centre hits. */
async function badgeOnTop(page: Page) {
  await expect(page.locator("podway-badge")).toHaveCount(1);
  return page.evaluate(() => {
    const host = document.querySelector("podway-badge")!;
    const b = host.getBoundingClientRect();
    return {
      topmost: document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) === host,
      onHtml: host.parentNode === document.documentElement,
      left: b.left < innerWidth / 2,
    };
  });
}

test("served with a cache header", async ({ request, baseURL }) => {
  const r = await request.get(`${baseURL}/badge.js`);
  expect(r.status()).toBe(200);
  expect(r.headers()["cache-control"]).toContain("max-age=3600");
});

test("bottom-right and topmost, even under a max-z-index full-screen overlay", async ({ page, baseURL }) => {
  await open(page, `${filler}<div style="position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.2)"></div>`, baseURL!);
  expect(await badgeOnTop(page)).toEqual({ topmost: true, onHtml: true, left: false });
});

test("moves bottom-left when a fixed chat bubble holds the corner", async ({ page, baseURL }) => {
  await open(page, `${filler}<div style="position:fixed;right:20px;bottom:20px;width:60px;height:60px;background:#7c3aed"></div>`, baseURL!);
  expect(await badgeOnTop(page)).toEqual({ topmost: true, onHtml: true, left: true });
});

test("re-attaches when an SPA swaps the document's children", async ({ page, baseURL }) => {
  await open(page, filler, baseURL!);
  await expect(page.locator("podway-badge")).toHaveCount(1);
  await page.evaluate(() => {
    const b = document.createElement("body");
    b.textContent = "route 2";
    document.documentElement.replaceChildren(document.head, b);
  });
  expect(await badgeOnTop(page)).toEqual({ topmost: true, onHtml: true, left: false });
});

test("card opens on click, Escape closes it, Hide (by keyboard) removes the badge for good", async ({ page, baseURL }) => {
  // The shadow root is CLOSED (site scripts cannot reach in), so neither can locators: drive it by
  // pointer + keyboard and read the host's size (the card makes it tall).
  await open(page, filler, baseURL!);
  const host = page.locator("podway-badge");
  const height = async () => (await host.boundingBox())!.height;
  expect(await height()).toBeLessThan(40);
  await host.click(); // the pill
  await expect.poll(height).toBeGreaterThan(150);
  await page.keyboard.press("Escape");
  await expect.poll(height).toBeLessThan(40);
  await host.click();
  await expect.poll(height).toBeGreaterThan(150);
  await page.keyboard.press("Tab"); // input (focused on open) → Hire yours
  await page.keyboard.press("Tab"); // → Hide this badge
  await page.keyboard.press("Enter");
  await expect(host).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("podway-badge-hidden"))).toBe("1");
  await page.reload();
  await page.waitForTimeout(500); // the async script has run
  await expect(host).toHaveCount(0);
});

test("does nothing inside an iframe", async ({ page, baseURL }) => {
  await open(page, `<iframe src="${SITE}framed" style="width:400px;height:300px"></iframe>`, baseURL!);
  await page.route(`${SITE}framed`, (r) =>
    r.fulfill({ contentType: "text/html", body: `<body><script src="https://badge.test/badge.js"></script>framed</body>` }),
  );
  await page.reload();
  const frame = page.frameLocator("iframe");
  await expect(frame.getByText("framed")).toBeVisible();
  await expect(frame.locator("podway-badge")).toHaveCount(0);
  await expect(page.locator("podway-badge")).toHaveCount(1);
});

// A phone site with a fixed bottom tab bar (the SKOLKA report): the badge must sit above the bar, so a
// tap on a tab reaches the tab, not the badge.
const tabBar =
  `<nav style="position:fixed;left:0;right:0;bottom:0;height:60px;display:flex;background:#eee">` +
  ["Home", "Lessons", "Projects", "Me"].map((t) => `<a href="#${t}" style="flex:1;text-align:center;line-height:60px">${t}</a>`).join("") +
  `</nav>`;

async function phone(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 });
}

/** The badge host's rect, plus what a tap hits at the middle of the bar's right-hand tab. */
async function phoneLayout(page: Page) {
  await expect(page.locator("podway-badge")).toHaveCount(1);
  return page.evaluate(() => {
    const b = document.querySelector("podway-badge")!.getBoundingClientRect();
    const hit = document.elementFromPoint(innerWidth - 40, innerHeight - 30);
    return { badgeBottom: Math.round(b.bottom), badgeWidth: Math.round(b.width), badgeHeight: Math.round(b.height), hit: hit?.textContent ?? hit?.tagName };
  });
}

test("phone: lifts above a fixed bottom tab bar, icon-only, tabs stay tappable", async ({ page, baseURL }) => {
  await phone(page);
  await open(page, filler + tabBar, baseURL!);
  const l = await phoneLayout(page);
  expect(l.hit).toBe("Me"); // the tab under the badge's old corner
  expect(l.badgeBottom).toBeLessThanOrEqual(844 - 60 - 8); // above the bar, with a gap
  expect(l.badgeWidth).toBeLessThan(48); // icon-only pill…
  expect(l.badgeHeight).toBeGreaterThanOrEqual(24); // …with a touch target of at least 24px
  expect(await badgeOnTop(page)).toEqual({ topmost: true, onHtml: true, left: false });
});

test("phone: without a bottom bar the badge keeps its corner", async ({ page, baseURL }) => {
  await phone(page);
  await open(page, filler, baseURL!);
  const l = await phoneLayout(page);
  expect(l.badgeBottom).toBe(844 - 16);
  expect(await badgeOnTop(page)).toEqual({ topmost: true, onHtml: true, left: false });
});

test("a site can set the lift itself with --podway-badge-offset", async ({ page, baseURL }) => {
  await phone(page);
  await open(page, `<style>:root{--podway-badge-offset:120px}</style>${filler}`, baseURL!);
  expect((await phoneLayout(page)).badgeBottom).toBe(844 - 120);
});
