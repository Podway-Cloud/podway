import { test, expect } from "@playwright/test";
import { login, launchPod, waitForPodReady } from "./helpers";

async function dbClient() {
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const { Client } = await import("pg");
  const state = JSON.parse(
    readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8"),
  ) as { dbUrl?: string };
  if (!state.dbUrl) throw new Error("e2e state has no dbUrl — is global-setup current?");
  const client = new Client({ connectionString: state.dbUrl });
  await client.connect();
  return client;
}

/** The persisted badge column (null = default by plan). */
async function podBadge(slug: string): Promise<boolean | null> {
  const c = await dbClient();
  try {
    const r = await c.query<{ badge: boolean | null }>(`SELECT badge FROM pods WHERE id = $1`, [slug]);
    return r.rows[0]?.badge ?? null;
  } finally {
    await c.end();
  }
}

/** "Made with Podway" badge toggle in pod Settings: ON by default for a free (no-card) pod, and an
 * explicit off persists to the pod row (the gateway reads it for public-site injection). */
test("pod Settings — Made with Podway badge: on for a free pod, turning it off persists", async ({ page }) => {
  await login(page, "approved");
  const slug = await launchPod(page);
  await waitForPodReady(page, slug);
  await page.goto(`/dashboard/pods/${slug}?tab=settings`);

  const toggle = page.getByRole("switch", { name: "Made with Podway badge" });
  await expect(toggle).toBeChecked(); // no card on file → free pod → default on
  await expect(page.getByText("Shows a small badge on your public site. Visitors can hide it.", { exact: false })).toBeVisible();
  expect(await podBadge(slug)).toBeNull(); // default, not a stored choice

  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect.poll(() => podBadge(slug), { timeout: 15_000 }).toBe(false);
  await page.reload();
  await expect(page.getByRole("switch", { name: "Made with Podway badge" })).not.toBeChecked();
});
