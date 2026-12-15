import { test, expect } from "@playwright/test";
import { login, launchPod } from "./helpers";

async function dropPodSecret(slug: string, key: string): Promise<void> {
  const { Client } = await import("pg");
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const state = JSON.parse(readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8")) as { dbUrl?: string };
  if (!state.dbUrl) throw new Error("e2e state has no dbUrl — is global-setup current?");
  const c = new Client({ connectionString: state.dbUrl });
  await c.connect();
  try {
    await c.query(`DELETE FROM pod_secrets WHERE pod_id = $1 AND key = $2`, [slug, key]);
  } finally {
    await c.end();
  }
}

/**
 * App first, Claude optional (owner, 2026-11-10, design A). A cloud app pod opens on its RUNNING app —
 * no Connect step — with Claude offered as an optional card that opens the same 2-step connect. A
 * "start from scratch" pod keeps the Connect step. NO-SESSION pods are served by the unauthed agent,
 * so Claude is genuinely not signed in here.
 */
test.describe("app first, Claude optional", () => {
  test("an app pod lands on its app; Claude is an optional card that opens the 2-step connect", async ({ page }) => {
    test.setTimeout(150_000);
    await login(page, "approved");
    await launchPod(page, "listmonk", { name: "NO-SESSION app first" });

    await expect(page.getByTestId("app-live")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("app-live").getByText(/Your listmonk is ready/)).toBeVisible();
    await expect(page.getByRole("link", { name: /Open listmonk/ })).toHaveAttribute("target", "_blank");
    // No set-up wizard, no Connect step: the cockpit is open.
    await expect(page.getByTestId("setup-page")).toHaveCount(0);
    await expect(page.getByRole("tab", { name: /settings/i })).toBeVisible();

    const offer = page.getByTestId("ai-admin-card");
    await expect(offer.getByText("Your listmonk works the same without it.", { exact: false })).toBeVisible();
    await offer.getByRole("button", { name: /Connect Claude/ }).click();
    // The same 2-step connect every Claude sign-in uses (the fake pod never makes a link, so its title).
    await expect(page.getByRole("heading", { name: "Connect Claude" })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("Step 1 of 2")).toBeVisible();
  });

  test("a start-from-scratch pod keeps the Connect step", async ({ page }) => {
    test.setTimeout(120_000);
    await login(page, "approved");
    await launchPod(page, "nextjs-starter", { name: "NO-SESSION scratch keeps connect" });
    await expect(page.getByTestId("setup-page")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("ai-admin-card")).toHaveCount(0);
    // The same 2-step connect every Claude sign-in uses (the fake pod never makes a link, so its title).
    await expect(page.getByRole("heading", { name: "Connect Claude" })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("Step 1 of 2")).toBeVisible();
  });

  // App funnel fixes (owner, 2026-11-17): the generated admin sign-in sits under "Open <App>".
  test("an app pod with a generated admin shows who to sign in as, and Reveal shows the password", async ({ page }) => {
    test.setTimeout(150_000);
    await login(page, "approved");
    await launchPod(page, "listmonk", { name: "NO-SESSION signin line" });
    const signIn = page.getByTestId("app-signin");
    await expect(signIn).toBeVisible({ timeout: 60_000 });
    await expect(signIn).toContainText("Sign in as admin");
    await expect(page.getByTestId("step-signin")).toContainText("Sign in as admin");
    const pw = signIn.getByLabel("Sign-in password");
    await expect(pw).toHaveText("••••••••••••");
    await signIn.getByRole("button", { name: "Reveal" }).click();
    // The generated value from the Secrets tab's own reveal action (owner-gated, audited).
    await expect(pw).not.toHaveText("••••••••••••");
    await expect(pw).toHaveText(/^\S{8,}$/);
    await signIn.getByRole("button", { name: "Hide" }).click();
    await expect(pw).toHaveText("••••••••••••");
  });

  // A pod made before its app generated the password has no stored secret: the page keeps the old line
  // instead of a sign-in row whose Reveal can only error (2026-11-17).
  test("an older app pod without its generated secret falls back to 'create your admin account'", async ({ page }) => {
    test.setTimeout(150_000);
    await login(page, "approved");
    const slug = await launchPod(page, "listmonk", { name: "NO-SESSION no stored secret" });
    await expect(page.getByTestId("app-signin")).toBeVisible({ timeout: 60_000 });
    await dropPodSecret(slug, "ADMIN_PASSWORD"); // what a pod created before `generate: true` looks like
    await page.reload();
    await expect(page.getByTestId("app-live")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("step-signin")).toContainText("Create your admin account");
    await expect(page.getByTestId("app-signin")).toHaveCount(0);
  });

  test("the dashboard card of an app pod without Claude opens the app, not Finish setup", async ({ page }) => {
    test.setTimeout(150_000);
    await login(page, "approved");
    await launchPod(page, "listmonk", { name: "NO-SESSION card opens app" });
    await expect(page.getByTestId("app-live")).toBeVisible({ timeout: 60_000 });
    await page.goto("/dashboard");
    const card = page.getByTestId("pod-card").filter({ hasText: "card opens app" });
    await expect(card.getByRole("link", { name: /Open listmonk/ })).toHaveAttribute("target", "_blank");
    await expect(card.getByText("optional, not connected")).toBeVisible();
    await expect(card.getByRole("link", { name: "Finish setup" })).toHaveCount(0);
    await expect(card.getByText(/connect your Claude account/)).toHaveCount(0);
  });

  test("Cancel on a pod in setup asks before it deletes", async ({ page }) => {
    test.setTimeout(150_000);
    await login(page, "approved");
    await launchPod(page, "nextjs-starter", { name: "NO-SESSION cancel asks" });
    await expect(page.getByTestId("setup-page")).toBeVisible({ timeout: 60_000 });
    await page.goto("/dashboard");
    const card = page.getByTestId("pod-card").filter({ hasText: "cancel asks" });
    await card.getByRole("button", { name: "Cancel", exact: true }).click();
    const confirm = page.getByRole("alertdialog");
    await expect(confirm.getByText("Delete this pod?")).toBeVisible();
    await expect(confirm.getByText("Its app and data are removed.")).toBeVisible();
    await confirm.getByRole("button", { name: "Keep it" }).click();
    await expect(confirm).toHaveCount(0);
    await page.reload();
    await expect(card).toBeVisible(); // kept
    await card.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete pod" }).click();
    await expect(card).toHaveCount(0, { timeout: 30_000 });
  });
});

// First minute on an app pod (owner picked variant A, 2026-11-29): three checkable steps by default.
test.describe("app pod first minute", () => {
  test("a 3-step checklist; Open and Reveal tick their steps, a hand tick persists", async ({ page }) => {
    test.setTimeout(150_000);
    await login(page, "approved");
    await launchPod(page, "listmonk", { name: "NO-SESSION first min" });
    const steps = page.getByTestId("first-min-steps");
    await expect(steps).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("step-first")).toContainText("Add your mail settings");
    await expect(page.getByTestId("already-running")).toContainText("Checked every 5 minutes");
    // Variant A (2026-12-06): the AI admin's three jobs for listmonk, under the steps, before the quiet strip.
    const ai = page.getByTestId("ai-admin-card");
    await expect(ai).toContainText("Import my subscriber list and sort it into lists.");
    await expect(ai).toContainText("You give it: your email service's SMTP login.");
    await expect(ai).toContainText("Needs your own paid plan: Claude Pro or Max");
    const [aiBox, stripBox] = [await ai.boundingBox(), await page.getByTestId("already-running").boundingBox()];
    expect(aiBox!.y).toBeLessThan(stripBox!.y);

    const box = (id: string) => page.getByTestId(`step-${id}`).getByRole("checkbox");
    await expect(box("open")).not.toBeChecked();
    const popup = page.waitForEvent("popup");
    await page.getByRole("link", { name: /Open listmonk/ }).click();
    await (await popup).close();
    await expect(box("open")).toBeChecked();

    await page.getByTestId("app-signin").getByRole("button", { name: "Reveal" }).click();
    await expect(box("signin")).toBeChecked();
    await box("first").click();
    await expect(page.getByRole("status").filter({ hasText: "All set" })).toBeVisible();

    await page.reload();
    for (const id of ["open", "signin", "first"]) await expect(box(id)).toBeChecked({ timeout: 60_000 });
    await box("first").click(); // untick persists too
    await page.reload();
    await expect(box("first")).not.toBeChecked({ timeout: 60_000 });
    await expect(box("open")).toBeChecked();
  });

  test("Uptime Kuma's third step is its own first action, and its AI admin jobs are app-specific", async ({ page }) => {
    test.setTimeout(150_000);
    await login(page, "approved");
    await launchPod(page, "uptime-kuma", { name: "NO-SESSION first min kuma" });
    await expect(page.getByTestId("step-first")).toContainText("Add your first monitor", { timeout: 60_000 });
    await expect(page.getByTestId("step-signin")).toContainText("Sign in as admin");
    await expect(page.getByTestId("already-running")).toContainText("Backed up every night");
    await expect(page.getByTestId("ai-admin-card")).toContainText("Warn me 14 days before any site's certificate runs out.");
    await expect(page.getByTestId("ai-admin-card")).not.toContainText("Backed up every night");
  });
});
