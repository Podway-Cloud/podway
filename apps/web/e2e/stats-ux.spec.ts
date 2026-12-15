import { test, expect } from "@playwright/test";
import { login, launchPod, waitForPodReady, waitForHydrated } from "./helpers";

// Owner asks 2026-11-17: instant admin tabs, network in/out split, 3h/8h windows, per-core CPU.
test.describe("stats + admin tabs UX", () => {
  test("an admin tab switch shows the new tab (or its skeleton) within 300 ms, and the URL follows", async ({ page }) => {
    await login(page, "admin");
    const slug = await launchPod(page);
    await waitForPodReady(page, slug);
    await page.goto(`/admin/pods/${slug}`);
    const tabs = page.getByTestId("pod-tabs");
    await waitForHydrated(tabs.getByRole("link", { name: "Usage" }));
    const panel = page.getByTestId("pod-tab-panel");

    for (const [name, key] of [
      ["Usage", "usage"],
      ["Health", "health"],
      ["Timeline", "timeline"],
      ["Settings", "settings"],
      ["Overview", "overview"],
    ] as const) {
      await tabs.getByRole("link", { name }).click();
      // 300 ms is the owner's bar. A server round-trip per tab (the old behaviour) took ~900 ms even on
      // the fake provider, and seconds in production.
      await expect(tabs.getByRole("link", { name })).toHaveAttribute("aria-current", "page", { timeout: 300 });
      await expect(panel).toHaveAttribute("data-tab", key, { timeout: 300 });
      await expect(panel.locator("*").first()).toBeVisible({ timeout: 300 });
    }
    await tabs.getByRole("link", { name: "Usage" }).click();
    await expect(page).toHaveURL(/[?&]tab=usage/);
    // Back returns to the previous tab without a reload.
    await page.goBack();
    await expect(tabs.getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page");
  });

  test("stats show network in and out as two series, the 3h/8h windows and per-core CPU — operator and owner", async ({ page }) => {
    await login(page, "admin");
    const slug = await launchPod(page);
    await waitForPodReady(page, slug);

    for (const url of [`/admin/pods/${slug}?tab=usage`, `/dashboard/pods/${slug}?tab=stats`]) {
      await page.goto(url);
      const legend = page.getByTestId("net-legend");
      await expect(legend).toBeVisible({ timeout: 40_000 });
      await expect(page.getByTestId("net-in")).toContainText(/in\s*\d/);
      await expect(page.getByTestId("net-out")).toContainText(/out\s*\d/);
      // Two series drawn in the network chart (in = series 0, out = series 1), on the in/out tokens.
      await expect(page.locator('g[data-series="0"] path[stroke="var(--net-in)"]').first()).toBeAttached();
      await expect(page.locator('g[data-series="1"] path[stroke="var(--net-out)"]').first()).toBeAttached();
      await expect(page.getByText("in + out")).toHaveCount(0);

      for (const w of ["1h", "3h", "8h", "24h", "7d", "30d"]) {
        await expect(page.getByRole("button", { name: w, exact: true })).toBeVisible();
      }
      await page.getByRole("button", { name: "8h", exact: true }).click();
      await expect(legend).toBeVisible();

      // The fake pod reports 4 vCPUs.
      const rows = page.getByTestId("cpu-core-rows");
      await expect(rows.getByRole("meter")).toHaveCount(4);
      await expect(rows).toContainText(/Core 1\s*\d+%/);
      await expect(rows).toContainText(/Core 4\s*\d+%/);
      await expect(page.getByTestId("cpu-core-heatmap")).toBeVisible();
    }
  });
});
