import { test, expect } from "@playwright/test";
import { login, launchPod, scriptPodHealth } from "./helpers";

// Owner, 2026-11-11 (design A): an idle Claude that still runs a server reads "Idle" with a small
// "1 background task" line — never "Working" — on the pod card and on the pod page's Claude row.
test("an idle Claude with a background task shows Idle + '1 background task', card and pod page", async ({ page }) => {
  await login(page, "approved");
  const slug = await launchPod(page);
  await scriptPodHealth(slug, { agentStatus: "idle", agentBackgroundTasks: 1 });

  await page.goto("/dashboard");
  const card = page.locator(`[data-slug="${slug}"], a[href$="/pods/${slug}"]`).first().locator("xpath=ancestor-or-self::*[.//*[@data-testid='background-tasks']][1]");
  await expect(page.getByTestId("background-tasks").first()).toHaveText("1 background task", { timeout: 30_000 });
  await expect(card.getByText("Working")).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("dashboard.png") });

  await page.goto(`/dashboard/pods/${slug}`);
  await expect(page.getByTestId("background-tasks")).toHaveText("1 background task", { timeout: 30_000 });
  await page.screenshot({ path: test.info().outputPath("cockpit.png"), fullPage: true });

  await scriptPodHealth(slug, null);
});
