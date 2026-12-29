import { test, expect } from "@playwright/test";
import { launchPod, login, waitForHydrated } from "./helpers";

// 2026-12-23/24: a short network loss replaced the pod page with "Something went wrong" until the person reloaded.
test("a page lost to the network comes back by itself, once a minute at most", async ({ page }) => {
  let online = false;
  await page.route("**/api/version", (r) => (online ? r.fulfill({ status: 200, json: { id: "x" } }) : r.abort()));
  await page.goto("/dev-harness/lost-connection");
  await waitForHydrated(page.getByRole("button", { name: "Real bug" }));
  await page.getByRole("button", { name: "Lose the connection" }).click();
  await expect(page.getByRole("heading", { name: "Connection lost" })).toBeVisible();
  await expect(page.getByRole("status")).toContainText("comes back by itself");
  await page.setViewportSize({ width: 390, height: 844 }); // the card used to run off a phone's right edge
  const card = (await page.locator(".card.auth").boundingBox())!;
  expect(card.x + card.width).toBeLessThanOrEqual(390);
  await page.waitForTimeout(5000); // still offline: at least two failed checks, no reload
  await expect(page.getByRole("heading", { name: "Connection lost" })).toBeVisible();
  online = true;
  await expect(page.getByRole("heading", { name: "Page works" })).toBeVisible({ timeout: 20_000 });

  await waitForHydrated(page.getByRole("button", { name: "Real bug" }));
  await page.getByRole("button", { name: "Lose the connection" }).click();
  await expect(page.getByRole("status")).toContainText("then reload this page"); // no reload loop
  await page.waitForTimeout(5000);
  await expect(page.getByRole("heading", { name: "Connection lost" })).toBeVisible();
});

test("a real crash still shows the normal error page", async ({ page }) => {
  await page.goto("/dev-harness/lost-connection");
  await waitForHydrated(page.getByRole("button", { name: "Real bug" }));
  await page.getByRole("button", { name: "Real bug" }).click();
  await expect(page.getByRole("heading", { name: "Something went wrong" })).toBeVisible();
});

test("Reveal shows it is loading and takes one press; a lost request says so", async ({ page }) => {
  test.setTimeout(150_000);
  await login(page, "approved");
  await launchPod(page, "listmonk", { name: "NO-SESSION slow reveal" });
  const signIn = page.getByTestId("app-signin");
  await expect(signIn).toBeVisible({ timeout: 60_000 });
  const reveal = signIn.getByRole("button", { name: "Show password" });
  let mode: "drop" | "slow" = "drop";
  await page.route("**/dashboard/pods/**", async (r) => {
    if (r.request().method() !== "POST" || !(r.request().postData() ?? "").includes("ADMIN_PASSWORD")) return r.fallback();
    if (mode === "drop") return r.abort();
    await new Promise((d) => setTimeout(d, 3000));
    return r.fallback();
  });
  await reveal.click();
  await expect(signIn).toContainText("Check your connection and try again");
  mode = "slow";
  await reveal.click();
  await expect(reveal).toBeDisabled();
  await expect(signIn.getByRole("button", { name: "Hide password" })).toBeVisible({ timeout: 20_000 });
  await expect(signIn.getByLabel("Sign-in password")).toHaveText(/^\S{8,}$/);
});
