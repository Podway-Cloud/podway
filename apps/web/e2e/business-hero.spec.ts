import { OWNER_ASKS } from "../lib/landing-owner-asks";
import { test, expect } from "@playwright/test";

/**
 * The /business page (landing-agreement spec, owner 2026-11-01): the promise and a button that goes to
 * create a pod; real owner asks; a box with animated placeholder text. The agreement stays hidden until
 * the visitor asks for one. The visitor's words get an AI agreement (canned in e2e via
 * PODWAY_FAKE_AGREEMENT); "Sign & hire" carries the agreement id into sign-up.
 */
const START = /^\/start\?app=byo-project&ref=business-/;

test.describe("business hero: hire an AI that works while you sleep", () => {
  test("every Start free button goes straight to creating a pod", async ({ page }) => {
    await page.goto("/business");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Hire an AI that works while you sleep.");
    const buttons = page.getByRole("link", { name: "Start free" });
    await expect(buttons).toHaveCount(3);
    for (const b of await buttons.all()) await expect(b).toHaveAttribute("href", START);
  });

  test("the placeholder moves but the box stays empty and no agreement appears", async ({ page }) => {
    await page.goto("/business");
    const box = page.locator("#hire-ask");
    const first = await box.getAttribute("placeholder");
    await expect.poll(() => box.getAttribute("placeholder")).not.toBe(first);
    await page.waitForTimeout(3000);
    await expect(box).toHaveValue("");
    await expect(page.getByRole("complementary", { name: "Job description" })).toHaveCount(0);
  });

  test("the box says what happens to the text, with a link to the Privacy Policy (#992)", async ({ page }) => {
    await page.goto("/business");
    await expect(page.locator("#hire-ask")).toHaveAccessibleDescription(
      "We keep what you write for 90 days and send it to an AI service. Privacy Policy",
    );
    await expect(page.locator("#hire").getByRole("link", { name: "Privacy Policy" })).toHaveAttribute("href", "/privacy");
  });

  test("real job-post quotes scroll by in one row, with no Use this button", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/business");
    const row = page.getByLabel("Quotes from job posts");
    // The verbatim job-post quote, not the short "ask" that the box placeholder already types.
    await expect(row.locator("blockquote").first()).toContainText(OWNER_ASKS[0].quote);
    expect(await row.locator("ul").first().evaluate((el) => getComputedStyle(el).animationName)).not.toBe("none");
    await expect(page.getByRole("button", { name: "Use this" })).toHaveCount(0);
    // One row that scrolls sideways (wider content than the box), not a wrapped grid.
    const overflow = await row.evaluate((el) => el.scrollWidth > el.clientWidth);
    expect(overflow).toBe(true);
    await expect(page.locator("#hire-ask")).toHaveValue("");
  });

  test("the visitor's own words get a written agreement; Enter makes a new line; Sign & hire carries its id", async ({ page }) => {
    await page.goto("/business");
    const box = page.locator("#hire-ask");
    await box.click();
    await box.pressSequentially("Book my clients' appointments");
    await box.press("Enter");
    await box.pressSequentially("and remind them the day before.");
    await expect(box).toHaveValue("Book my clients' appointments\nand remind them the day before.");
    await page.getByRole("button", { name: "Write job description →" }).click();
    const paper = page.getByRole("complementary", { name: "Job description" });
    await expect(paper).toContainText("Test agreement for: Book my clients' appointments", { timeout: 15_000 });
    await expect(paper).toContainText("Pay. $4 a month");
    const sign = paper.getByRole("link", { name: "Sign & hire" });
    await expect(sign).toHaveAttribute("href", /^\/start\?app=byo-project&ref=business-hero&agreement=[0-9a-f-]{36}$/);
    // A changed request must not keep the old agreement or its id.
    await box.pressSequentially(" Also on Sundays.");
    await expect(paper).toHaveCount(0);
  });

  test("an answer that arrives after the request changed is dropped", async ({ page }) => {
    await page.route("**/api/landing/agreement", async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      await route.continue();
    });
    await page.goto("/business");
    const box = page.locator("#hire-ask");
    await box.fill("Watch my stock levels");
    const answered = page.waitForResponse("**/api/landing/agreement");
    await page.getByRole("button", { name: "Write job description →" }).click();
    await box.pressSequentially(" and order more");
    await answered;
    await page.waitForTimeout(1500);
    await expect(page.getByRole("complementary", { name: "Job description" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Write job description →" })).toBeEnabled();
  });

  test("an empty box writes nothing: the button only moves the cursor to the box", async ({ page }) => {
    await page.goto("/business");
    await page.getByRole("button", { name: "Write job description →" }).click();
    await expect(page.locator("#hire-ask")).toBeFocused();
    await expect(page.getByRole("complementary", { name: "Job description" })).toHaveCount(0);
  });
});
