import { test, expect } from "@playwright/test";

// GTM v2 site changes (owner-approved 2026-12-03): the public /start?app= page, the home "What Podway does"
// block and /compare/pikapods.
test.describe("public /start app page", () => {
  test("an app whose admin password is in Secrets: heading + logo, AI admin chip, next steps, /host link", async ({ page }) => {
    await page.goto("/start?app=listmonk&ref=docs-listmonk");
    const h1 = page.getByRole("heading", { level: 1 });
    await expect(h1).toHaveText("Host listmonk on Podway");
    await expect(h1.locator('img[src*="listmonk.svg"]')).toBeVisible();
    await expect(page.getByText("Podway installs it, updates it safely every week and restarts it if it goes down.")).toBeVisible();
    await expect(page.getByText("Optional: connect Claude or ChatGPT on your own plan.")).toBeVisible();
    const chips = page.locator("summary");
    await expect(chips).toContainText("AI admin");
    await expect(chips).not.toContainText("Claude Code");
    await expect(page.getByTestId("start-next-steps")).toHaveText(
      "Next you get your listmonk link. Then you sign in as admin with the password from your Secrets tab.",
    );
    const more = page.getByRole("link", { name: "What you get with listmonk on Podway →" });
    await expect(more).toHaveAttribute("href", "/host/listmonk");
    await expect(more).not.toHaveAttribute("target", /.+/);
  });

  test("an app that makes its admin on first visit, with no /host page: that line, no link", async ({ page }) => {
    await page.goto("/start?app=baserow&ref=docs-baserow");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Host Baserow on Podway");
    await expect(page.getByTestId("start-next-steps")).toHaveText(
      "Next you get your Baserow link. Then you sign in and set up your admin account.",
    );
    await expect(page.getByRole("link", { name: /What you get with/ })).toHaveCount(0);
  });
});

test("home: the 'What Podway does' block sits after the conversations and before the upkeep", async ({ page }) => {
  await page.goto("/selfhost");
  const block = page.getByRole("region", { name: "What Podway does for your app, and what your AI admin adds" });
  await expect(block).toBeVisible();
  for (const lead of ["Podway installs it.", "Podway keeps it up to date.", "Podway watches it.", "Your AI admin does what you ask."]) {
    await expect(block.locator("p b", { hasText: lead })).toHaveCount(1);
  }
  await expect(block.locator("li")).toHaveCount(0); // prose, not bullets
  const order = await page.evaluate(() => {
    const h2s = [...document.querySelectorAll("h2")].map((h) => h.textContent ?? "");
    return { block: h2s.findIndex((t) => t.startsWith("What Podway does")), upkeep: h2s.findIndex((t) => t.startsWith("Open-source apps still need")) };
  });
  expect(order.block).toBeGreaterThanOrEqual(0);
  expect(order.block).toBe(order.upkeep - 1);
});

test("/compare/pikapods: H1, answer first, table, sources and the CTA into /start", async ({ page }) => {
  const res = await page.goto("/compare/pikapods");
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("PikaPods vs Podway");
  await expect(page.locator("strong").first()).toHaveText(/^PikaPods is the cheaper host\./);
  const table = page.locator("table");
  await expect(table.locator("tbody tr")).toHaveCount(8);
  await expect(table).toContainText("During early access, one Small pod is free.");
  await expect(page.getByTestId("compare-sources").getByRole("link")).toHaveCount(3);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", /\/compare\/pikapods$/);
  const cta = page.getByRole("link", { name: "Start free with the same app" }).first();
  await expect(cta).toHaveAttribute("href", /^\/start\?/);
});

test("/compare/beam: H1, plain answer, steps, 5-row table, inline sources, canonical and the CTA into /start", async ({ page }) => {
  const res = await page.goto("/compare/beam");
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Beam vs Podway");
  await expect(page.getByText("Checked Dec 6, 2026")).toBeVisible();
  await expect(page.locator("article p").first()).toHaveText(/^Beam and Podway both give Claude Code a cloud computer that stays on\./);
  await expect(page.locator("article ol").nth(0).locator("li")).toHaveCount(6);
  await expect(page.locator("article ol").nth(1).locator("li")).toHaveCount(3);
  const table = page.locator("table").first();
  await expect(table.locator("tbody tr")).toHaveCount(5);
  await expect(table).not.toContainText("GPU");
  await expect(page.getByRole("heading", { level: 2, name: "Which one I'd pick" })).toBeVisible();
  await expect(page.locator("article")).not.toContainText("Pick Beam");
  await expect(page.locator("article")).not.toContainText("—");
  await expect(page.locator("article")).toContainText("During early access, one Small pod is free.");
  await expect(page.getByRole("link", { name: "about $32 a month" })).toHaveAttribute("href", "https://www.beam.cloud/pricing");
  await expect(page.getByTestId("compare-sources")).toHaveCount(0);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", /\/compare\/beam$/);
  const cta = page.getByRole("link", { name: "Start free" }).first();
  await expect(cta).toHaveAttribute("href", "/start?ref=compare-beam");
});
