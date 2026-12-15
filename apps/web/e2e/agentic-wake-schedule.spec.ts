import { test, expect, type Page } from "@playwright/test";
import { readFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { login, launchPod, waitForPodReady } from "./helpers";

/**
 * Agentic behavior: the wake schedule screen + the one "Unanswered questions" setting (owner, 2026-12-03).
 * Drives the REAL cockpit dialog, saves through the server action, and reads the stored row back.
 * SHOTS=<dir> also writes phone + desktop screenshots for review.
 */

const SHOTS = process.env.SHOTS;
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

async function storedSettings(slug: string): Promise<{ wake: boolean; autopick: boolean; settings: unknown }> {
  const { Client } = await import("pg");
  const { dbUrl } = JSON.parse(readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8")) as { dbUrl: string };
  const c = new Client({ connectionString: dbUrl });
  await c.connect();
  try {
    const r = await c.query(`SELECT relentless_wake, relentless_autopick, relentless_settings FROM pods WHERE id = $1`, [slug]);
    return { wake: r.rows[0].relentless_wake, autopick: r.rows[0].relentless_autopick, settings: r.rows[0].relentless_settings };
  } finally {
    await c.end();
  }
}

async function openDialog(page: Page) {
  await page.getByRole("button", { name: "Change…" }).click(); // the Agentic behavior row's only action
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Agentic behavior" })).toBeVisible();
  return dialog;
}

test.describe("agentic behavior — wake schedule", () => {
  test.use({ timezoneId: "Europe/Paris", viewport: { width: 1280, height: 900 } });

  test("schedule screen + question setting save, persist, and reach the pod's row", async ({ page }) => {
    test.setTimeout(180_000);
    await login(page, "approved");
    const slug = await launchPod(page, "nextjs-starter", { name: "wake-sched" });
    await waitForPodReady(page, slug);
    await page.goto(`/dashboard/pods/${slug}?tab=control`);
    const tour = page.getByTestId("connect-walkthrough");
    if (await tour.isVisible({ timeout: 8000 }).catch(() => false)) await tour.getByRole("button", { name: /^skip$/i }).click();

    // Never saved: the old behaviour, shown as what it is.
    let dialog = await openDialog(page);
    await expect(dialog.getByTestId("wake-summary")).toContainText("Every day");
    await expect(dialog.getByTestId("wake-summary")).toContainText("20 min → 20 min → 40 min → 1 h 20 min → 2 h 40 min → 4 h, then every 4 h");
    await expect(dialog.getByRole("radio", { name: "Wait for me" })).toHaveAttribute("aria-checked", "true");

    await dialog.getByRole("switch", { name: "Relentless" }).click();
    await dialog.getByRole("switch", { name: "Wake to work" }).click();

    // Second screen.
    await dialog.getByRole("button", { name: "Edit schedule…" }).click();
    await expect(dialog.getByRole("heading", { name: "Wake schedule" })).toBeVisible();
    await dialog.getByRole("button", { name: /^Weekdays/ }).click();
    await expect(dialog.getByRole("button", { name: /^Weekdays/ })).toHaveAttribute("aria-pressed", "true");
    await expect(dialog.getByRole("button", { name: "Saturday" })).toHaveAttribute("aria-pressed", "false");
    await expect(dialog.getByText("Times are in your time zone: Europe/Paris.")).toBeVisible();
    const example = dialog.getByTestId("wake-example");
    await expect(example).toContainText("Example: idle from Fri 18:00");
    await expect(example).toContainText("Mon 08:00 (Fri 23:20 is in quiet hours)");
    await expect(example).toContainText("pauses after two wakes that changed nothing");
    await shot(page, "schedule-desktop");

    // Edits move the example live: Friday off → the 18:20 wake is postponed to Monday.
    await dialog.getByRole("button", { name: "Friday" }).click();
    await expect(dialog.getByRole("button", { name: /^Weekdays/ })).toHaveAttribute("aria-pressed", "false");
    await expect(example).toContainText("is a day off");
    await dialog.getByRole("button", { name: "Friday" }).click();
    // Add a step and then stop after the last.
    await dialog.getByRole("button", { name: "Add step" }).click();
    await expect(dialog.getByRole("combobox", { name: "Step 4" })).toContainText("8 h");
    await dialog.getByRole("button", { name: "Remove step 4" }).click();
    await dialog.getByRole("combobox", { name: "After the last step" }).click();
    await page.getByRole("option", { name: "Stop until I write" }).click();
    await expect(example).toContainText("then it waits for your next message");
    await dialog.getByRole("button", { name: "Done" }).click();

    // Back on the main screen with the new summary.
    await expect(dialog.getByTestId("wake-summary")).toContainText("Mon–Fri · not 22:00–08:00");
    await expect(dialog.getByTestId("wake-summary")).toContainText("20 min → 1 h → 4 h, then waits for you");

    await dialog.getByRole("radio", { name: "Pick the recommended option" }).click();
    await dialog.getByRole("combobox", { name: "Move to asks list after" }).click();
    await page.getByRole("option", { name: "30 min" }).click();
    await expect(dialog.getByRole("note").filter({ hasText: "never auto-answered" })).toBeVisible();
    await shot(page, "main-desktop");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(page.getByText("Unanswered questions: pick recommended after 10 min")).toBeVisible();

    await expect
      .poll(async () => (await storedSettings(slug)).settings, { timeout: 20_000 })
      .toEqual({
        schedule: { steps: [20, 60, 240], afterLast: "stop", days: [1, 2, 3, 4, 5], quiet: { from: "22:00", to: "08:00" }, tz: "Europe/Paris" },
        questions: { mode: "pick", pickAfterMin: 10, asksAfterMin: 30 },
      });
    const row = await storedSettings(slug);
    expect(row.wake).toBe(true);
    expect(row.autopick).toBe(true); // an old pod-agent still picks

    // Reload: the saved state comes back. Back drops schedule edits.
    await page.reload();
    dialog = await openDialog(page);
    await expect(dialog.getByTestId("wake-summary")).toContainText("then waits for you");
    await expect(dialog.getByRole("radio", { name: "Pick the recommended option" })).toHaveAttribute("aria-checked", "true");
    await dialog.getByRole("button", { name: "Edit schedule…" }).click();
    await dialog.getByRole("button", { name: /^Steady/ }).click();
    await dialog.getByRole("button", { name: "Back", exact: true }).first().click();
    await expect(dialog.getByTestId("wake-summary")).toContainText("Mon–Fri");

    // Phone.
    await page.setViewportSize({ width: 390, height: 844 });
    await shot(page, "main-phone");
    const overflow = await page.evaluate(() => {
      const d = document.querySelector('[role="dialog"]')!;
      return d.scrollWidth - d.clientWidth;
    });
    expect(overflow, "dialog scrolls sideways on a phone").toBeLessThanOrEqual(1);
    await dialog.getByRole("button", { name: "Edit schedule…" }).click();
    await expect(dialog.getByRole("heading", { name: "Wake schedule" })).toBeVisible();
    await shot(page, "schedule-phone");
    const overflow2 = await page.evaluate(() => {
      const d = document.querySelector('[role="dialog"]')!;
      return d.scrollWidth - d.clientWidth;
    });
    expect(overflow2, "schedule screen scrolls sideways on a phone").toBeLessThanOrEqual(1);
  });
});
