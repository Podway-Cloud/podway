import { test, expect } from "@playwright/test";

// #991: a page's own `openGraph` object REPLACES the root one, share picture included, so /docs and
// /business/shift-log had none. The sitemap is the list, so a new public page is covered with no edit here.
test("every page in the sitemap has an og:image that loads", async ({ request }) => {
  test.setTimeout(600_000); // the dev server compiles each route on its first visit
  const xml = await (await request.get("/sitemap.xml")).text();
  const paths = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]!).pathname);
  expect(paths).toEqual(expect.arrayContaining(["/", "/docs", "/docs/billing", "/business/shift-log"]));

  const missing: string[] = [];
  const images = new Set<string>();
  for (const path of paths) {
    const html = await (await request.get(path, { timeout: 120_000 })).text();
    const image = html.match(/<meta property="og:image" content="([^"]+)"/)?.[1];
    if (image) images.add(new URL(image).pathname + new URL(image).search);
    else missing.push(path);
  }
  expect(missing).toEqual([]);
  for (const image of images) {
    const res = await request.get(image, { timeout: 120_000 });
    expect(res.headers()["content-type"], image).toMatch(/^image\//);
  }
});
