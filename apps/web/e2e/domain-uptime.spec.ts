import { test, expect } from "@playwright/test";
import { login, launchPod } from "./helpers";

const SHOTS = process.env.PODWAY_UX_SHOTS ?? "/tmp/ux";

/** Run a statement on the e2e database (the run's real url from .e2e-state.json). */
async function sql(text: string, params: unknown[] = []): Promise<{ rows: Record<string, unknown>[] }> {
  const { Client } = await import("pg");
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const { dbUrl } = JSON.parse(readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8")) as { dbUrl: string };
  const c = new Client({ connectionString: dbUrl });
  await c.connect();
  try {
    return await c.query(text, params);
  } finally {
    await c.end();
  }
}

const min = (agoMin: number) => Math.floor((Date.now() - agoMin * 60_000) / 60_000);

/**
 * Custom-domain uptime (domain-uptime.ts): the cockpit's "Uptime" row under a live domain, its path
 * setting, and the banner while the site is down. The gateway's watch is not running here, so the
 * test writes the state it would write. Needs the custom-domain edge env (like custom-domains-ux).
 */
test.describe("custom-domain uptime in the cockpit", () => {
  test.beforeEach(() => {
    test.skip(
      !process.env.PODWAY_DOMAIN_CNAME_TARGET || !process.env.PODWAY_DOMAIN_ANYCAST_IP,
      "needs a provisioned edge — see docs/runbooks/custom-domains-edge.md",
    );
  });

  test("the Uptime line, the path setting, and the down banner", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await login(page, "approved");
    const slug = await launchPod(page);
    const host = `uptime-${slug}.example.com`;
    const domainId = `dom-${slug}`;
    const up = {
      last: { at: new Date(Date.now() - 2 * 60_000).toISOString(), status: 200, ms: 312, problem: null },
      fails: 0, failSince: null, downSince: null, told: false,
      h: [...Array.from({ length: 199 }, (_, i) => [min(5 * (i + 2)), 1]), [min(1000), 0]],
    };
    await sql(
      `INSERT INTO custom_domains (id, pod_id, owner_id, hostname, status, verify_token, cert_status, uptime)
       SELECT $1, id, owner_id, $2, 'active', 'x', 'issued', $3::jsonb FROM pods WHERE id = $4`,
      [domainId, host, JSON.stringify(up), slug],
    );

    await page.goto(`/dashboard/pods/${slug}?tab=settings`);
    const row = page.getByTestId("uptime-row");
    await expect(row).toBeVisible({ timeout: 20_000 });
    await expect(row.getByTestId("uptime-state")).toHaveText("Up");
    await expect(row).toContainText("200 · 312 ms");
    await expect(row).toContainText("99.5% in 24 h");
    await expect(row).toContainText("checked 2m ago");
    await expect(row).toContainText(`${host}/`);
    await row.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/uptime-1-up-desktop.png` });

    // The path setting: saved on the domain, shown on the row.
    await row.getByRole("button", { name: "Check path…" }).click();
    const dlg = page.getByRole("dialog");
    await dlg.getByLabel("Path").fill("/api/v1/offers?limit=1");
    await dlg.getByLabel("Expected status (optional)").fill("200");
    await page.waitForTimeout(400); // the dialog's open animation
    await page.screenshot({ path: `${SHOTS}/uptime-2-path-dialog-desktop.png` });
    await dlg.getByRole("button", { name: "Save" }).click();
    await expect(dlg).toHaveCount(0);
    await expect(row).toContainText(`${host}/api/v1/offers?limit=1 → 200`);
    const saved = (await sql(`SELECT uptime_path, uptime_expect_status FROM custom_domains WHERE id = $1`, [domainId])).rows[0];
    expect(saved).toEqual({ uptime_path: "/api/v1/offers?limit=1", uptime_expect_status: 200 });

    // A bad path is refused in the dialog, and nothing is saved.
    await row.getByRole("button", { name: "Check path…" }).click();
    await dlg.getByLabel("Path").fill("api/no-slash");
    await dlg.getByRole("button", { name: "Save" }).click();
    await expect(dlg.getByText("The path must start with / and have no spaces.")).toBeVisible();
    await dlg.getByRole("button", { name: "Cancel" }).click();

    // Down: the watch opened an incident → a red tag + the banner at the top of the cockpit.
    const since = new Date(Date.now() - 12 * 60_000).toISOString();
    const down = {
      ...up,
      last: { at: new Date(Date.now() - 60_000).toISOString(), status: 200, ms: 7100, problem: "it took 7.1 seconds to answer" },
      fails: 3, failSince: since, downSince: since, told: true,
    };
    await sql(`UPDATE custom_domains SET uptime = $1::jsonb WHERE id = $2`, [JSON.stringify(down), domainId]);
    await sql(
      `INSERT INTO pod_events (id, pod_id, owner_id, type, at, meta)
       SELECT $1, id, owner_id, 'uptime_down', now() - interval '7 minutes', $2::jsonb FROM pods WHERE id = $3`,
      [`ev-${slug}`, JSON.stringify({ hostname: host, problem: "it took 7.1 seconds to answer", emailed: true }), slug],
    );
    await page.reload();
    await expect(page.getByText(`${host} is down — it took 7.1 seconds to answer`).first()).toBeVisible({ timeout: 20_000 });
    await page.screenshot({ path: `${SHOTS}/uptime-3-down-banner-desktop.png` });
    await expect(row.getByTestId("uptime-state")).toHaveText("Down");
    await expect(row).toContainText("It took 7.1 seconds to answer.");
    await row.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/uptime-4-down-row-desktop.png` });

    await page.setViewportSize({ width: 390, height: 844 });
    await row.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/uptime-5-down-row-phone.png` });
    await row.getByRole("button", { name: "Check path…" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/uptime-6-path-dialog-phone.png` });
    await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();

    // Back up: the banner goes, the row is green again.
    await sql(`UPDATE custom_domains SET uptime = $1::jsonb WHERE id = $2`, [JSON.stringify(up), domainId]);
    await sql(
      `INSERT INTO pod_events (id, pod_id, owner_id, type, at, meta)
       SELECT $1, id, owner_id, 'uptime_up', now(), $2::jsonb FROM pods WHERE id = $3`,
      [`ev2-${slug}`, JSON.stringify({ hostname: host, minutes: 12 }), slug],
    );
    await page.reload();
    await expect(row.getByTestId("uptime-state")).toHaveText("Up", { timeout: 20_000 });
    await expect(page.getByText(`${host} is down — it took 7.1 seconds to answer`)).toHaveCount(0);
    await row.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/uptime-7-up-phone.png` });

    await sql(`DELETE FROM custom_domains WHERE id = $1`, [domainId]); // leave the shared user without a domain
  });
});
