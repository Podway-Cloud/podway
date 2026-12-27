import { test, expect, type Page } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { login, launchPod, scriptPodHealth, waitForPodReady } from "./helpers";

/**
 * Pod-page fixes from the podway ops pod's live lifecycle test (2026-11-23): free-pod wording in Resume and
 * Resize, Restart app, the app-starting and resuming states, the phone tab strip, and the doctor line.
 */
const SHOTS = path.join(process.env.HOME ?? "/home/dev", "work", ".scratch");
const e2eState = () =>
  JSON.parse(readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8")) as { dbUrl: string; fakeStateFile: string };

async function sql<T = unknown>(q: string, args: unknown[]): Promise<T[]> {
  const { Client } = await import("pg");
  const c = new Client({ connectionString: e2eState().dbUrl });
  await c.connect();
  try {
    return (await c.query(q, args)).rows as T[];
  } finally {
    await c.end();
  }
}

/** Hold a pod in "waking": the fake machine reports it, so getPod's reconcile keeps it there. */
function setFakeStatus(slug: string, status: string): void {
  const f = e2eState().fakeStateFile;
  const all = JSON.parse(readFileSync(f, "utf8")) as Record<string, { status: string }>;
  all[slug] = { ...all[slug], status };
  writeFileSync(f, JSON.stringify(all));
}

async function skipTour(page: Page): Promise<void> {
  const tour = page.getByTestId("connect-walkthrough");
  if (await tour.isVisible({ timeout: 5000 }).catch(() => false)) {
    await tour.getByRole("button", { name: /^skip$/i }).click();
  }
}

test.describe("pod lifecycle UX (podway ops, 2026-11-23)", () => {
  test("a free pod: Resize marks the current size 'Current · free', Resume says there is nothing to pay", async ({ page }) => {
    test.setTimeout(150_000);
    await login(page, "approved");
    const slug = await launchPod(page);
    await waitForPodReady(page, slug);
    await skipTour(page);
    await page.getByRole("button", { name: "Change" }).click();
    const resize = page.getByRole("alertdialog");
    await expect(resize.getByRole("button", { pressed: true })).toContainText("Current · free");
    await page.waitForTimeout(400); // let the dialog finish fading in for the screenshot
    await page.screenshot({ path: `${SHOTS}/podux-resize-dialog.png` });
    await resize.getByRole("button", { name: "Cancel" }).click();

    await page.goto(`/dashboard/pods/${slug}?tab=admin`);
    await page.getByRole("button", { name: /^suspend$/i }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: /^suspend$/i }).click();
    const resume = page.getByRole("button", { name: /^resume pod/i });
    await expect(resume).toBeVisible({ timeout: 75_000 });
    await resume.click();
    const dlg = page.getByRole("alertdialog");
    await expect(dlg).toContainText("It’s your free pod, so there’s nothing to pay.");
    await expect(dlg).not.toContainText("resumes billing");
    await page.waitForTimeout(400); // let the dialog finish fading in for the screenshot
    await page.screenshot({ path: `${SHOTS}/podux-resume-dialog.png` });
  });

  test("resuming shows a 'Resuming…' takeover, never the set-up wizard", async ({ page }) => {
    test.setTimeout(150_000);
    await login(page, "approved");
    const slug = await launchPod(page, "listmonk", { name: "NO-SESSION resuming" });
    await expect(page.getByTestId("app-live")).toBeVisible({ timeout: 60_000 });
    setFakeStatus(slug, "waking");
    await sql(`UPDATE pods SET status = 'waking' WHERE id = $1`, [slug]);
    await page.goto(`/dashboard/pods/${slug}`);
    await expect(page.getByTestId("pod-resuming")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("pod-resuming")).toContainText("Resuming…");
    await expect(page.getByTestId("setup-page")).toHaveCount(0);
    await expect(page.getByTestId("onboarding-cancel")).toHaveCount(0);
    // The machine answers → the cockpit comes back by itself (the transitional refresh).
    setFakeStatus(slug, "running");
    await expect(page.getByTestId("app-live")).toBeVisible({ timeout: 30_000 });
  });

  test("app pod: 'Your app is starting…', Restart app (confirmed, recorded), honest doctor line", async ({ page }) => {
    test.setTimeout(150_000);
    await login(page, "approved");
    const slug = await launchPod(page, "listmonk", { name: "NO-SESSION restart app" });
    await expect(page.getByTestId("app-live")).toBeVisible({ timeout: 60_000 });
    await scriptPodHealth(slug, { appListening: false });
    await page.reload();
    await expect(page.getByRole("status").filter({ hasText: "Your app is starting…" })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(/Nothing is serving the preview yet/)).toHaveCount(0);
    await expect(page.getByText("First start can take up to a minute.")).toBeVisible();
    await scriptPodHealth(slug, null);

    await page.goto(`/dashboard/pods/${slug}?tab=admin`);
    await skipTour(page);
    // No Claude is signed in on a NO-SESSION pod: the healthy line must not claim agents run.
    await expect(page.getByText("Pod healthy · no agent connected")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(/agents running/)).toHaveCount(0);

    const restart = page.getByRole("button", { name: "Restart app", exact: true });
    await expect(restart).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/podux-restart-button.png` });
    await restart.click();
    const dlg = page.getByRole("alertdialog");
    await expect(dlg.getByRole("heading", { name: "Restart the app?" })).toBeVisible();
    await page.waitForTimeout(400); // let the dialog finish fading in for the screenshot
    await page.screenshot({ path: `${SHOTS}/podux-restart-confirm.png` });
    // Cancel restarts nothing.
    await dlg.getByRole("button", { name: "Cancel" }).click();
    await expect(dlg).toBeHidden();
    expect(await sql(`SELECT 1 FROM pod_events WHERE pod_id = $1 AND type = 'app_restarted'`, [slug])).toHaveLength(0);

    await restart.click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Restart app", exact: true }).click();
    await expect(page.getByText("App restarted. Give it a minute to come back.")).toBeVisible({ timeout: 30_000 });
    expect(await sql(`SELECT 1 FROM pod_events WHERE pod_id = $1 AND type = 'app_restarted'`, [slug])).toHaveLength(1);

    // The Secrets tab has the same button: an app reads a new key only when it starts.
    await page.goto(`/dashboard/pods/${slug}?tab=secrets`);
    await skipTour(page);
    await expect(page.getByText("Added or changed a key? Restart the app so it can use it.")).toBeVisible({ timeout: 30_000 });
    await page.screenshot({ path: `${SHOTS}/podux-secrets-restart.png` });
    await page.getByRole("button", { name: "Restart app", exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Restart app", exact: true }).click();
    await expect(page.getByText("App restarted. Give it a minute to come back.")).toBeVisible({ timeout: 30_000 });
    expect(await sql(`SELECT 1 FROM pod_events WHERE pod_id = $1 AND type = 'app_restarted'`, [slug])).toHaveLength(2);
  });

  test("a workspace pod has no Restart app", async ({ page }) => {
    test.setTimeout(120_000);
    await login(page, "approved");
    const slug = await launchPod(page);
    await waitForPodReady(page, slug);
    await page.goto(`/dashboard/pods/${slug}?tab=admin`);
    await expect(page.getByRole("button", { name: /^suspend$/i })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: "Restart app", exact: true })).toHaveCount(0);
  });

  test("phone (iPhone 13 screen): ?tab=admin opens with the Admin tab in view", async ({ page }) => {
    test.setTimeout(150_000);
    await login(page, "approved");
    const slug = await launchPod(page, "listmonk", { name: "NO-SESSION phone tabs" });
    await expect(page.getByTestId("app-live")).toBeVisible({ timeout: 60_000 });
    await page.setViewportSize({ width: 390, height: 664 });
    await page.goto(`/dashboard/pods/${slug}?tab=admin`);
    await skipTour(page);
    const admin = page.getByRole("tab", { name: /admin/i });
    await expect(admin).toBeInViewport({ timeout: 20_000 });
    await expect(page.getByRole("button", { name: "Restart app", exact: true })).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/podux-phone-admin.png` });
  });

  test("every button on the Secrets tab has an accessible name", async ({ page }) => {
    test.setTimeout(120_000);
    await login(page, "approved");
    const slug = await launchPod(page);
    await waitForPodReady(page, slug);
    await page.goto(`/dashboard/pods/${slug}?tab=secrets`);
    await skipTour(page);
    await page.getByPlaceholder("Name").fill("A11Y_TEST");
    await page.getByPlaceholder(/Enter value/i).fill("v");
    await page.getByRole("button", { name: /^Add$/ }).click();
    await expect(page.getByText("A11Y_TEST", { exact: true })).toBeVisible({ timeout: 20_000 });
    const unnamed = await page.getByRole("tabpanel").evaluate((panel) =>
      [...panel.querySelectorAll("button")]
        .filter((b) => !(b.getAttribute("aria-label") || b.textContent?.trim()))
        .map((b) => b.outerHTML.slice(0, 120)),
    );
    expect(unnamed).toEqual([]);
  });
});
