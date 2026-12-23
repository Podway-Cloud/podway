import { test, expect, type Page } from "@playwright/test";
import { FREE_POD_ACCOUNT_BLOCKED } from "../lib/pod-copy";
import { login } from "./helpers";

// 2026-12-23: a refused account pressed "Create my free pod" 8 times on 4 apps. The page now shows support in place
// of the button, also for the next app in the same tab. "At capacity" keeps the button: it can work a minute later.
const answerLaunch = (page: Page, error: string) =>
  page.route("**/dev-harness/free-pod-refused*", (r) =>
    r.request().method() === "POST" && r.request().headers()["next-action"]
      ? r.fulfill({ status: 200, contentType: "text/x-component", body: `0:{"a":"$@1","f":"","b":"development"}\n1:${JSON.stringify({ error })}\n` })
      : r.fallback(),
  );
const open = async (page: Page, query = "") => {
  await page.goto(`/dev-harness/free-pod-refused${query}`);
  await page.getByLabel("Name").fill("my app");
};
const create = (page: Page) => page.getByRole("button", { name: "Create my free pod" });

test("a refused free pod shows support, not the Create button, for every app in this tab", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "newcomer");
  await answerLaunch(page, FREE_POD_ACCOUNT_BLOCKED);
  await open(page);
  await create(page).click();
  const note = page.getByTestId("free-pod-refused");
  await expect(note).toHaveText(FREE_POD_ACCOUNT_BLOCKED);
  await expect(page.getByRole("button", { name: "Contact support" })).toBeVisible();
  await expect(create(page)).toHaveCount(0);

  await open(page, "?env=umami");
  await expect(note).toBeVisible();
  await expect(create(page)).toHaveCount(0);

  await page.getByRole("button", { name: "Try again" }).click();
  await expect(note).toHaveCount(0);
  await expect(create(page)).toBeEnabled();
});

test("'at capacity' keeps the Create button", async ({ page }) => {
  await login(page, "newcomer");
  await answerLaunch(page, "Podway is at capacity right now. Try a smaller size, or try again later.");
  await open(page);
  await create(page).click();
  await expect(page.getByText("Podway is at capacity right now")).toBeVisible();
  await expect(create(page)).toBeEnabled();
  await expect(page.getByTestId("free-pod-refused")).toHaveCount(0);
});
