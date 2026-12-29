import { test, expect, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { agePod, login, launchPod, scriptPodHealth } from "./helpers";
import { UNAUTHED_AGENT_PORT } from "./ports";

/**
 * After a pasted sign-in code the owner sees a result within 30 s (activation funnel, 2026-12): signed in,
 * a specific failure (rejected / expired), or a timeout with one next step, "Get a new link". Each outcome
 * is one event: paste_ok | paste_rejected | paste_timeout. Real DOM, real components (fake pod only).
 *
 * PODWAY_PASTE_SHOTS=<dir> also saves a mobile (390 px) and a desktop (1280 px) screenshot of each state,
 * with emails and pod names masked.
 */
const SHOTS = process.env.PODWAY_PASTE_SHOTS;

async function shoot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  const mask = [page.getByText(/@/), page.getByText(/NO-SESSION/)];
  for (const [label, width] of [["mobile", 390], ["desktop", 1280]] as const) {
    await page.setViewportSize({ width, height: label === "mobile" ? 844 : 800 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOTS, `${name}-${label}.png`), fullPage: true, mask });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

function trackPastes(page: Page) {
  return page.addInitScript(() => {
    const w = window as unknown as { __pastes: string[] };
    w.__pastes = [];
    window.addEventListener("podway:track", (e) => {
      const d = (e as CustomEvent<{ event: string; props: Record<string, unknown> }>).detail;
      if (d.event.startsWith("paste_")) w.__pastes.push(d.props.reason ? `${d.event}:${d.props.reason}` : d.event);
    });
  });
}
const pastes = (page: Page) => page.evaluate(() => (window as unknown as { __pastes: string[] }).__pastes);

/** The set-up page of a new pod, at step 2 with a code pasted and sent. */
async function pasteOnSetup(page: Page, name: string): Promise<string> {
  await login(page, "approved");
  const slug = await launchPod(page, "nextjs-starter", { name });
  await expect(page.getByRole("heading", { name: "Connect Claude", exact: true })).toBeVisible({ timeout: 30_000 });
  expect((await page.request.post("/api/e2e/record-auth-url", { data: { slug, url: "https://claude.ai/oauth/authorize?paste=1" } })).ok()).toBeTruthy();
  const popup = page.waitForEvent("popup");
  await page.getByRole("link", { name: /Sign in with Claude/i }).click();
  await (await popup).close();
  await page.getByPlaceholder(/Paste the code/i).fill("e2e-paste-code-that-never-answers");
  await page.getByRole("button", { name: /^Connect$/ }).click();
  await expect(page.getByText(/Code sent\. Connecting Claude|Connecting…/).first()).toBeVisible({ timeout: 10_000 });
  return slug;
}

test.describe("paste feedback: a result within 30 s", () => {
  test("set-up page: no answer → 'That didn't connect' + Get a new link, then a fresh step 1", async ({ page }) => {
    test.setTimeout(150_000);
    await trackPastes(page);
    // Every NO-SESSION pod shares ONE e2e pod-agent shell. onboarding.spec leaves "OAuth error: Invalid code" on it,
    // and the pod-agent re-counts that screen as a rejected code whenever the pane changes (e.g. this page's terminal
    // attaching) — which, landing just after the paste, rightly reads "rejected", not "no answer" (CI shard 2,
    // 2026-12-02). Start from a clean screen, and let the pod-agent see it (one 3 s tick) before the page opens.
    const clean = await fetch(`http://127.0.0.1:${UNAUTHED_AGENT_PORT}/agent/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agent: "claude-code", text: "clear" }),
    });
    expect(clean.ok).toBeTruthy();
    await page.waitForTimeout(4_000); // no-expect-ok: one pod-agent tick so its gate state clears
    const slug = await pasteOnSetup(page, "NO-SESSION paste timeout");
    await shoot(page, "paste-0-connecting");
    const t0 = Date.now();
    const result = page.locator('[data-testid="paste-result"][data-outcome="timeout"]');
    await expect(result).toContainText("That didn’t connect. Get a new link and try again.", { timeout: 40_000 });
    expect(Date.now() - t0, "the result shows within about 30 s").toBeLessThan(36_000);
    await expect.poll(() => pastes(page)).toEqual(["paste_timeout"]);
    await shoot(page, "paste-2-timeout");
    // The one next step: a new link → back to step 1 (open the new link), the failure gone.
    await scriptPodHealth(slug, { claudeAuthUrlOnRelogin: "https://claude.ai/oauth/authorize?paste=2" }); // what a real pod prints
    await page.getByRole("button", { name: "Get a new link" }).click();
    await expect(page.getByRole("link", { name: /Sign in with Claude/i })).toHaveAttribute("href", /paste=2/, { timeout: 20_000 });
    await expect(result).toHaveCount(0);
  });

  test("set-up page: signed in after the paste → past Connect, one paste_ok", async ({ page }) => {
    test.setTimeout(120_000);
    await trackPastes(page);
    const slug = await pasteOnSetup(page, "NO-SESSION paste ok");
    expect((await page.request.post("/api/e2e/record-authed", { data: { slug } })).ok()).toBeTruthy();
    await expect(page.getByRole("heading", { name: "Paste the code from Claude" })).toHaveCount(0, { timeout: 30_000 });
    await expect.poll(() => pastes(page), { timeout: 30_000 }).toEqual(["paste_ok"]);
    await page.waitForTimeout(1500);
    await shoot(page, "paste-4-success");
  });

  test("set-up page: the code is rejected (a new link arrives) → says so, at step 1 with the new link", async ({ page }) => {
    test.setTimeout(120_000);
    await trackPastes(page);
    const slug = await pasteOnSetup(page, "NO-SESSION paste rejected");
    await page.request.post("/api/e2e/record-auth-url", { data: { slug, url: "https://claude.ai/oauth/authorize?paste=2" } });
    await expect(page.locator('[data-testid="paste-result"][data-outcome="rejected"]')).toContainText(
      "Claude did not accept that code. Get a new link and sign in again.",
      { timeout: 20_000 },
    );
    await expect(page.getByRole("link", { name: /Sign in with Claude/i })).toHaveAttribute("href", /paste=2/);
    await expect.poll(() => pastes(page)).toEqual(["paste_rejected:new-link"]);
    await shoot(page, "paste-1-rejected");
  });

  test("sign-in wizard: the login ends while the code is on its way → 'That link expired' + Get a new link", async ({ page }) => {
    test.setTimeout(120_000);
    await trackPastes(page);
    await login(page, "approved");
    const slug = await launchPod(page, "nextjs-starter", { name: "NO-SESSION paste expired" });
    await agePod(slug, 2); // past set-up: Sign in opens the sign-in wizard
    await scriptPodHealth(slug, { claudeAuthUrl: "https://claude.ai/oauth/authorize?wiz=paste" });
    await page.goto(`/dashboard/pods/${slug}?wiz=signin:claude-code`);
    const popup = page.waitForEvent("popup");
    await page.getByRole("link", { name: /Sign in with Claude/i }).click({ timeout: 30_000 });
    await (await popup).close();
    await page.getByPlaceholder(/Paste the code/i).fill("e2e-paste-code-expired");
    await page.getByRole("button", { name: /^Connect$/ }).click();
    await expect(page.getByText(/Signing in/i)).toBeVisible({ timeout: 10_000 });
    await scriptPodHealth(slug, { claudeAuthState: { state: "needs-login", reason: "login-exited" } });
    const result = page.locator('[data-testid="paste-result"][data-outcome="expired"]');
    await expect(result).toContainText("That link expired. Get a new link and sign in again.", { timeout: 20_000 });
    await expect(page.getByRole("button", { name: "Get a new link" })).toBeVisible();
    await expect.poll(() => pastes(page)).toEqual(["paste_rejected:expired"]);
    await shoot(page, "paste-3-expired");
  });

  test("sign-in wizard: signed in after the paste → back to the pod, one paste_ok", async ({ page }) => {
    test.setTimeout(120_000);
    await trackPastes(page);
    await login(page, "approved");
    const slug = await launchPod(page, "nextjs-starter", { name: "NO-SESSION paste wiz ok" });
    await agePod(slug, 2); // past set-up: Sign in opens the sign-in wizard
    await scriptPodHealth(slug, { claudeAuthUrl: "https://claude.ai/oauth/authorize?wiz=ok" });
    await page.goto(`/dashboard/pods/${slug}?wiz=signin:claude-code`);
    const popup = page.waitForEvent("popup");
    await page.getByRole("link", { name: /Sign in with Claude/i }).click({ timeout: 30_000 });
    await (await popup).close();
    await page.getByPlaceholder(/Paste the code/i).fill("e2e-paste-code-ok");
    await page.getByRole("button", { name: /^Connect$/ }).click();
    await scriptPodHealth(slug, { claudeAuthState: { state: "signed-in" } });
    await expect(page).not.toHaveURL(/wiz=/, { timeout: 20_000 });
    await expect.poll(() => pastes(page)).toEqual(["paste_ok"]);
  });
});
