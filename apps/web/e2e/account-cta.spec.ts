import { test, expect, type Page } from "@playwright/test";
import { launchPod, login, pinLandingArm } from "./helpers";
import { USERS } from "./users";

// One marketing CTA everywhere (components/account-cta.tsx): signed out it is the page's own button
// ("Start free"); signed in it is "Open dashboard", or "Create your first pod" with no pod yet. The home
// page and /pricing (→ /#pricing) render it on the server; /host/* is static and asks /api/account-cta.

const HOST = "/host/listmonk";

/** Live (not gone) pods this user owns, read straight from the run's DB. */
async function livePods(email: string): Promise<number> {
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const { Client } = await import("pg");
  const state = JSON.parse(readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8")) as { dbUrl?: string };
  const c = new Client({ connectionString: state.dbUrl });
  await c.connect();
  try {
    const r = await c.query<{ n: string }>(
      `SELECT count(*) n FROM pods p JOIN "user" u ON u.id = p.owner_id WHERE u.email = $1 AND p.status <> 'gone'`,
      [email],
    );
    return Number(r.rows[0]?.n ?? 0);
  } finally {
    await c.end();
  }
}

async function home(page: Page, baseURL: string, path = "/") {
  await pinLandingArm(page.context(), baseURL, "business");
  await page.goto(path);
}

test.describe("marketing CTA follows the signed-in state", () => {
  test("signed out: Start free on the home page and /pricing, Sign in on a /host page", async ({ page, baseURL }) => {
    await home(page, baseURL!);
    await expect(page.getByRole("link", { name: "Start free" })).toHaveCount(3);
    await expect(page.getByRole("link", { name: "Open dashboard" })).toHaveCount(0);
    await home(page, baseURL!, "/pricing");
    await expect(page).toHaveURL(/\/#pricing$/);
    await expect(page.locator("#pricing").getByRole("link", { name: "Start free" })).toBeVisible();
    await page.goto(HOST);
    await expect(page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: "Sign in" })).toBeVisible();
  });

  test("signed in with a pod: Open dashboard, never Start free", async ({ page, baseURL }) => {
    await login(page, "ctapods");
    if ((await livePods(USERS.ctapods.email)) === 0) await launchPod(page, "nextjs-starter", { name: "cta-pod" });
    expect(await livePods(USERS.ctapods.email)).toBeGreaterThan(0);

    await home(page, baseURL!);
    await expect(page.getByRole("link", { name: "Open dashboard" })).toHaveCount(3);
    await expect(page.getByRole("link", { name: "Open dashboard" }).first()).toHaveAttribute("href", "/dashboard");
    await expect(page.getByRole("link", { name: "Start free" })).toHaveCount(0);
    await home(page, baseURL!, "/pricing");
    await expect(page.locator("#pricing").getByRole("link", { name: "Open dashboard" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Start free" })).toHaveCount(0);
    await page.goto(HOST);
    const nav = page.getByRole("navigation", { name: "Primary navigation" });
    await expect(nav.getByRole("link", { name: "Open dashboard" })).toHaveAttribute("href", "/dashboard");
    await expect(nav.getByRole("link", { name: "Sign in" })).toHaveCount(0);
  });

  test("signed in with no pod: Create your first pod", async ({ page, baseURL }) => {
    await login(page, "ctanopod");
    expect(await livePods(USERS.ctanopod.email)).toBe(0);
    await home(page, baseURL!);
    const create = page.getByRole("link", { name: "Create your first pod" });
    await expect(create).toHaveCount(3);
    await expect(create.first()).toHaveAttribute("href", "/dashboard/create");
    await expect(page.getByRole("link", { name: "Start free" })).toHaveCount(0);
    await home(page, baseURL!, "/pricing");
    await expect(page.locator("#pricing").getByRole("link", { name: "Create your first pod" })).toBeVisible();
    await page.goto(HOST);
    await expect(page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: "Create your first pod" })).toBeVisible();
  });
});

test("home pricing compares credit pricing by source, with no named complaint quotes", async ({ page, baseURL }) => {
  await home(page, baseURL!);
  const pricing = page.locator("#pricing");
  await expect(pricing.locator("blockquote")).toHaveCount(0);
  await expect(page.locator("blockquote", { hasText: /Lindy|Zapier|Manus|Replit|Trustpilot/ })).toHaveCount(0);
  for (const [name, href] of [
    ["Lindy", "https://www.lindy.ai/pricing"],
    ["Zapier", "https://zapier.com/pricing"],
    ["Manus", "https://manus.im/pricing"],
    ["Replit", "https://replit.com/pricing"],
  ]) {
    const row = pricing.locator("div", { has: page.locator("dt", { hasText: name }) }).last();
    await expect(row.getByRole("link", { name: "Pricing page, November 2026" })).toHaveAttribute("href", href);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await pricing.screenshot({ path: "test-results/home-comparison.png" });
});
