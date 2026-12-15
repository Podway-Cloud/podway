import { test, expect, type Page } from "@playwright/test";
import { login, launchPod, waitForPodReady, scriptPodHealth } from "./helpers";

const SHOTS = process.env.PODWAY_UX_SHOTS ?? "/tmp/ux";
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 860 };

async function dbClient() {
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const { Client } = await import("pg");
  const state = JSON.parse(readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8")) as { dbUrl?: string };
  if (!state.dbUrl) throw new Error("e2e state has no dbUrl — is global-setup current?");
  const client = new Client({ connectionString: state.dbUrl });
  await client.connect();
  return client;
}

async function shot(page: Page, name: string) {
  for (const [kind, size] of [["phone", PHONE], ["desktop", DESKTOP]] as const) {
    await page.setViewportSize(size);
    await page.screenshot({ path: `${SHOTS}/bulk-${name}-${kind}.png` });
  }
  await page.setViewportSize(PHONE); // the flow itself is walked on a phone (owner rule)
}

/**
 * Owner, 2026-11-12: he tapped "Update 4 idle pods"; the result said "Updating 3 pods" and the button at once
 * read "Update 1 idle pod". The button now shows the SERVER's plan; the action names the pod it skipped and
 * why; that pod waits as "Update when idle" and no stray button offers it again.
 */
test("bulk update: 4 offered, 1 turns busy — named in the result, pending chip, no stray button (phone)", async ({ page }) => {
  test.setTimeout(360_000);
  await login(page, "bulkupd");
  const db = await dbClient();
  const owner = `SELECT id FROM "user" WHERE email = 'bulkupd@podway.test'`;
  const DIGEST = "sha256:e2ebulk0000000000000000";
  const BUNDLE = "e2ebulkbundle0001";
  try {
    await db.query(`UPDATE pods SET status = 'gone' WHERE owner_id IN (${owner}) AND status <> 'gone'`);
    const names = ["afisha crawler", "crm sync", "weekly digest", "landing page"];
    const ids: string[] = [];
    for (const n of names) ids.push(await launchPod(page, "nextjs-starter", { name: n }));
    for (const id of ids) await waitForPodReady(page, id);
    // Make the 4 pods (and only them) behind a current bundle: the bundle needs image ≥ 99, and only these
    // pods run the seeded 99.0.0 image. All idle for an hour.
    await db.query(`INSERT INTO pod_base_images (digest, env, version) VALUES ($1, 'pod-base', '99.0.0') ON CONFLICT (digest) DO NOTHING`, [DIGEST]);
    await db.query(
      `INSERT INTO app_bundles (id, version, core_sha256, status, requires_image_min) VALUES ($1, '99.0.1', 'e2e', 'current', '99.0.0')
       ON CONFLICT (id) DO UPDATE SET status = 'current'`,
      [BUNDLE],
    );
    await db.query(
      `UPDATE pods SET image_digest = $1, bundle_id = NULL, update_when_idle_since = NULL, last_active_at = now() - interval '1 hour' WHERE id = ANY($2)`,
      [DIGEST, ids],
    );
    for (const id of ids) await scriptPodHealth(id, { agentStatus: "idle" });

    await page.setViewportSize(PHONE);
    await page.goto("/dashboard");
    const button = page.getByRole("button", { name: "Update 4 idle pods" });
    await expect(button).toBeVisible({ timeout: 40_000 });
    await shot(page, "button");

    await button.click();
    const dialog = page.getByRole("dialog");
    for (const n of names) await expect(dialog.getByText(n, { exact: true })).toBeVisible();
    await shot(page, "modal");

    // The race the owner hit: one pod starts working while the modal is open.
    await scriptPodHealth(ids[0]!, { agentStatus: "busy" });
    await dialog.getByRole("button", { name: "Update 4 pods" }).click();

    await expect(page.getByTestId("bulk-update-result")).toHaveText(
      "Updating 3 pods. afisha crawler is busy — it updates as soon as it's idle.",
    );
    // No stray "Update 1 idle pod": the busy pod is not offered again (a fresh plan is read after the action).
    // ("Starting…" first: the button stays until the refreshed dashboard renders.)
    await expect(page.getByRole("button", { name: /Starting|idle pod/ })).toHaveCount(0);
    await shot(page, "result");

    // The skipped pod waits as "Update when idle"; the 3 others got their quick update.
    await expect.poll(async () => (await db.query(`SELECT count(*)::int AS n FROM pods WHERE id = ANY($1) AND bundle_id = $2`, [ids, BUNDLE])).rows[0].n, { timeout: 60_000 }).toBe(3);
    const planRead = page.waitForResponse((r) => r.url().includes("/api/pods/update-plan"));
    await page.reload();
    await planRead;
    const card = page.locator("li").filter({ hasText: "afisha crawler" });
    await expect(card.getByTestId("update-when-idle")).toHaveText("Update when idle");
    await expect(page.getByTestId("update-when-idle")).toHaveCount(1);
    await expect(page.getByRole("button", { name: /idle pod/ })).toHaveCount(0);
    await shot(page, "pending-chip");
  } finally {
    await db.query(`DELETE FROM app_bundles WHERE id = $1`, [BUNDLE]).catch(() => undefined);
    await db.query(`DELETE FROM pod_base_images WHERE digest = $1`, [DIGEST]).catch(() => undefined);
    await db.end();
  }
});
