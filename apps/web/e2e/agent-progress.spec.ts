import { test, expect, devices, type Page } from "@playwright/test";
import fs from "node:fs";
import { login, launchPod, scriptPodHealth } from "./helpers";

/**
 * Owner, 2026-11-12: after a reconnect the Claude row went green → yellow → grey "couldn't be verified" → green.
 * Now ONE forward-only stepper (Sign in · Start · Connect) runs in the row until Ready, on a phone.
 */
const SHOTS = process.env.PODWAY_E2E_SHOTS;
test.use({ ...devices["Pixel 7"] });

async function frames(page: Page, until: () => Promise<boolean>, log: { ms: number; frame: string }[], t0: number) {
  for (let i = 0; i < 200 && !(await until()); i++) {
    const row = page.getByTestId("agent-row-claude-code");
    const steps = await row.getByTestId("agent-steps").locator("li").evaluateAll((els) => els.map((e) => e.getAttribute("data-state")).join(","))
      .catch(() => "");
    const line = (await row.innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 80);
    const frame = steps ? `steps:${steps}` : line;
    if (log.at(-1)?.frame !== frame) log.push({ ms: Date.now() - t0, frame });
    await page.waitForTimeout(250);
  }
}

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.screenshot({ path: `${SHOTS}/built-phone-${name}.png` });
  const vp = page.viewportSize();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: `${SHOTS}/built-desktop-${name}.png` });
  if (vp) await page.setViewportSize(vp);
}

const rank = (f: string) => (f.startsWith("steps:") ? f.split(",").filter((s) => s.endsWith("done")).length : 9);

test("a Claude reconnect moves Sign in → Start → Connect → Ready, never back, never 'couldn't be verified'", async ({ page }) => {
  test.setTimeout(150_000);
  const log: { ms: number; frame: string }[] = [];
  await login(page, "approved");
  const slug = await launchPod(page);
  await scriptPodHealth(slug, { claudeAuthUrl: "https://claude.ai/oauth/authorize?reauth=1", expiresAt: Date.now() + 6 * 864e5 });
  await page.goto(`/dashboard/pods/${slug}?wiz=reconnect:claude-code`);
  await expect(page.getByRole("heading", { name: "Sign in to Claude again" })).toBeVisible({ timeout: 30_000 });
  const popup = page.waitForEvent("popup");
  await page.getByRole("link", { name: /Sign in with Claude/i }).click();
  await (await popup).close();
  await page.getByPlaceholder(/Paste the code/i).fill("e2e-reauth-code");
  await page.getByRole("button", { name: /^Connect$/ }).click();
  const t0 = Date.now();
  // The login lands; Claude restarts and remote control is still reconnecting ("unknown") for a while.
  await scriptPodHealth(slug, { claudeAuthUrl: null, expiresAt: Date.now() + 30 * 864e5, rcState: "unknown" });
  await expect(page.getByRole("tab", { name: /control/i })).toBeVisible({ timeout: 20_000 });
  const row = page.getByTestId("agent-row-claude-code");
  await expect(row.getByTestId("agent-steps")).toBeVisible({ timeout: 10_000 });
  await shot(page, "connect");
  await frames(page, async () => Date.now() - t0 > 8_000, log, t0); // remote control still coming up
  await expect(page.getByTestId("pod-status").first()).toHaveText(/Starting/);
  await scriptPodHealth(slug, { rcState: "active" });
  await frames(page, async () => (await row.innerText()).includes("Ready ·"), log, t0);
  await expect(row).toContainText("Ready · open it in the Claude app");
  await expect(row.getByTestId("agent-steps")).toHaveCount(0); // collapsed into the normal row
  await shot(page, "ready");
  log.push({ ms: Date.now() - t0, frame: "Ready" });
  if (SHOTS) fs.writeFileSync(`${SHOTS}/built-timings.json`, JSON.stringify(log, null, 2));
  // Never backwards, never the old grey sentence.
  const ranks = log.map((l) => rank(l.frame));
  for (let i = 1; i < ranks.length; i++) expect(ranks[i], JSON.stringify(log)).toBeGreaterThanOrEqual(ranks[i - 1]!);
  expect(JSON.stringify(log)).not.toMatch(/couldn.t be verified|Sign-in expired/);
});

test("2 minutes without Ready: one clear line + Retry", async ({ page }) => {
  test.setTimeout(90_000);
  await login(page, "approved");
  const slug = await launchPod(page);
  await scriptPodHealth(slug, { rcState: "unknown", rcRestoreTo: "active" });
  await page.goto(`/dashboard/pods/${slug}`);
  const old = Date.now() - 3 * 60_000; // signed in 3 min ago (what the wizard writes on finish)
  await page.evaluate(([s, t]) => sessionStorage.setItem(`podway:agent-op:${s}:claude-code`, JSON.stringify({ startedAt: t, step: 2, connectSince: t })), [slug, old] as const);
  await page.reload();
  const row = page.getByTestId("agent-row-claude-code");
  await expect(row).toContainText("Remote control didn’t start", { timeout: 20_000 });
  await expect(row.locator('[data-state="failed"]')).toHaveCount(1);
  await shot(page, "failed");
  await row.getByRole("button", { name: "Retry" }).click();
  await expect(row).toContainText("Ready · open it in the Claude app", { timeout: 20_000 });
});

test("Codex shows the same steps until remote control is on", async ({ page }) => {
  test.setTimeout(90_000);
  await login(page, "approved");
  const slug = await launchPod(page, "nextjs-starter", { name: "NO-SESSION Codex steps", agent: "codex" });
  await scriptPodHealth(slug, { codexAuthed: true, codexRcActive: false });
  expect((await page.request.post("/api/e2e/record-authed", { data: { slug } })).ok()).toBeTruthy();
  await page.goto(`/dashboard/pods/${slug}`);
  await page.evaluate((s) => sessionStorage.setItem(`podway:agent-op:${s}:codex`, JSON.stringify({ startedAt: Date.now(), step: 1, connectSince: Date.now() })), slug);
  await page.reload();
  const row = page.getByTestId("agent-row-codex");
  await expect(row.getByTestId("agent-steps")).toBeVisible({ timeout: 20_000 });
  await shot(page, "codex-connect");
  await scriptPodHealth(slug, { codexAuthed: true, codexRcActive: true });
  await expect(row).toContainText("Ready · paired devices can reach this pod", { timeout: 20_000 });
  await expect(row.getByTestId("agent-steps")).toHaveCount(0);
});
