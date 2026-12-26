import { test, expect, type Page } from "@playwright/test";
import { agePod, login, launchPod, scriptPodHealth } from "./helpers";

/**
 * A pod runs no Claude and no Codex until the owner opens Connect (owner, 2026-12-22). The fake pod reports
 * `connected: false` and prints a link only once /agent/relogin reaches it, so every link seen here was asked for.
 */
const CLAUDE = "https://claude.ai/oauth/authorize?asked=1";
const CLAUDE2 = "https://claude.ai/oauth/authorize?asked=2";
const CODEX = "https://auth.openai.com/oauth/authorize?response_type=code&code_challenge=asked&state=s";
const link = (page: Page) => page.getByRole("link", { name: /Sign in with Claude/i });

test("set-up page: opening Connect starts the login; a login that ended offers a new link", async ({ page }) => {
  test.setTimeout(240_000);
  await login(page, "approved");
  const slug = await launchPod(page, "nextjs-starter", { name: "NO-SESSION on connect" });
  await scriptPodHealth(slug, { connected: false, claudeAuthUrlOnRelogin: CLAUDE });
  await expect(link(page)).toHaveAttribute("href", CLAUDE, { timeout: 30_000 });
  // The owner leaves it open; the pod ends the login. The page notices on its own (after its minute of slack).
  await scriptPodHealth(slug, { connected: false, claudeAuthUrlOnRelogin: CLAUDE2 });
  const expired = page.locator('[data-testid="paste-result"][data-outcome="expired"]');
  await expect(expired).toBeVisible({ timeout: 90_000 });
  await expect(link(page)).toHaveCount(0); // never the dead link
  await expired.getByRole("button", { name: "Get a new link" }).click();
  await expect(link(page)).toHaveAttribute("href", CLAUDE2, { timeout: 30_000 });
});

test("set-up page: a good link is not called expired while the owner is on Claude's page", async ({ page }) => {
  test.setTimeout(240_000);
  await login(page, "approved");
  const slug = await launchPod(page, "nextjs-starter", { name: "NO-SESSION hidden tab" });
  await scriptPodHealth(slug, { connected: false });
  await page.waitForResponse("**/api/pods/live-signals"); // the page now holds "not connected"
  await page.waitForTimeout(500);
  const hide = (state: string) =>
    page.evaluate((s) => {
      Object.defineProperty(document, "visibilityState", { value: s, configurable: true });
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    }, state);
  await hide("hidden"); // the poll stops, like behind Claude's tab
  await scriptPodHealth(slug, { connected: false, claudeAuthUrlOnRelogin: CLAUDE });
  await expect(link(page)).toHaveAttribute("href", CLAUDE, { timeout: 90_000 }); // the ask before the link was scripted must time out first
  await page.waitForTimeout(65_000);
  await expect(page.getByTestId("paste-result")).toHaveCount(0);
  await hide("visible");
  await page.waitForTimeout(3_000);
  await expect(page.getByTestId("paste-result")).toHaveCount(0);
  await expect(link(page)).toHaveAttribute("href", CLAUDE);
});

test("cockpit: the pod reads as not connected, and Sign in starts the login at once", async ({ page }) => {
  test.setTimeout(180_000);
  await login(page, "approved");
  const slug = await launchPod(page, "nextjs-starter", { name: "NO-SESSION cockpit connect" });
  await scriptPodHealth(slug, { connected: false });
  await agePod(slug, 2); // past set-up: the cockpit, with its agent row
  await page.goto("/dashboard");
  await expect(page.getByText("Claude — not connected yet").first()).toBeVisible({ timeout: 30_000 });
  await page.goto(`/dashboard/pods/${slug}`);
  const signin = page.getByRole("button", { name: /Sign in to Claude/i });
  await expect(signin).toBeVisible({ timeout: 30_000 });
  await scriptPodHealth(slug, { connected: false, claudeAuthUrlOnRelogin: CLAUDE });
  const t = Date.now();
  await signin.click();
  await expect(page.getByText(/Getting your sign-in link/)).toBeVisible({ timeout: 5_000 });
  await expect(link(page)).toHaveAttribute("href", CLAUDE, { timeout: 7_500 }); // not the wizard's 8 s stall retry
  console.log(`click → link: ${Date.now() - t} ms`);
  // The pod ends it while the owner is away.
  await scriptPodHealth(slug, { connected: false, claudeAuthUrlOnRelogin: CLAUDE2 });
  await expect(page.getByText(/That sign-in ended before it finished/)).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Get a new link" }).click();
  await expect(link(page)).toHaveAttribute("href", CLAUDE2, { timeout: 30_000 });
});

test("Codex: Sign in starts its login and shows the ChatGPT link", async ({ page }) => {
  test.setTimeout(180_000);
  await login(page, "approved");
  const slug = await launchPod(page, "nextjs-starter", { name: "NO-SESSION codex connect", agent: "codex" });
  await scriptPodHealth(slug, { connected: false, codexAuthed: false, codexAuthUrlOnRelogin: CODEX });
  await expect(page.getByRole("link", { name: /Sign in with ChatGPT/ })).toHaveAttribute("href", CODEX, { timeout: 30_000 });
});
