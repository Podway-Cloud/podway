import { test, expect } from "@playwright/test";
import { login, launchPod, scriptPodHealth } from "./helpers";

/**
 * Alerts option B, "owner vs agent split" (owner, 2026-11-15). crypto sail club's background job
 * t01-shadow exited at once; the owner got a red "keeps failing" card, a yellow "was restarted" banner
 * above the pod name, and an empty gap when that banner hid itself. "What am I supposed to do with
 * those alerts?" Owner problems: one card, one button. Agent problems: a grey row in Admin › Pod health.
 */

/** Record a fresh pod event straight into the DB (what the reconcile's repair ingest writes). */
async function addEvent(slug: string, type: string, meta: Record<string, unknown>): Promise<void> {
  const { Client } = await import("pg");
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const { dbUrl } = JSON.parse(readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8")) as { dbUrl: string };
  const c = new Client({ connectionString: dbUrl });
  await c.connect();
  try {
    await c.query(
      `INSERT INTO pod_events (id, pod_id, owner_id, type, at, meta)
       SELECT $2, id, owner_id, $3, now(), $4::jsonb FROM pods WHERE id = $1`,
      [slug, `e2e-${type}-${Math.random().toString(36).slice(2)}`, type, JSON.stringify({ ...meta, at: new Date().toISOString() })],
    );
  } finally {
    await c.end();
  }
}

const gaveUp = (slug: string) => ({
  id: `repair-gave-up:startup:${slug}`,
  severity: "critical",
  title: `'${slug}' keeps failing to start`,
  detail: `It kept failing, so podway backed off — it retries automatically. Recover it now with 'podway startup restart ${slug}' (or 'podway doctor --fix').`,
  fixable: true,
});

test.describe("pod alerts: owner vs agent", () => {
  test("dedistock.com: a pod too old for Codex shows ONE Update card, not 'could not restart'", async ({ page }) => {
    await login(page, "approved");
    const slug = await launchPod(page);
    // What the 0.8.127 bundle reported after Codex was added and signed in (2026-12-01). No `agent` field: this
    // Claude pod's record does not list Codex, and the control plane hides issues of unlisted agents.
    await scriptPodHealth(slug, {
      issues: [
        { id: "agent-dead:codex", severity: "warn", title: "Codex stopped running", detail: "Use Repair.", fixable: true },
        { id: "codex-runtime-missing", severity: "warn", title: "Codex remote control can’t start on this pod", detail: "Update this pod.", fixable: false },
      ],
    });
    await page.goto(`/dashboard/pods/${slug}`);
    const cards = page.getByTestId("owner-card");
    await expect(cards).toHaveCount(1, { timeout: 30_000 });
    await expect(cards).toContainText("Codex can't connect on this pod until the pod is updated.");
    await expect(page.getByText(/could not restart it on its own/)).toHaveCount(0);
    await cards.getByRole("button", { name: "Update…" }).click();
    await expect(page).toHaveURL(/tab=settings/, { timeout: 10_000 });
  });

  test("an agent's own failing job: no Control card, no banner, no gap — a grey row in Admin › Pod health", async ({ page }) => {
    await login(page, "approved");
    const slug = await launchPod(page);
    await page.goto(`/dashboard/pods/${slug}`);
    await expect(page.getByRole("tab", { name: /admin/i })).toBeVisible({ timeout: 25_000 });

    // Exactly what an OLD bundle reports for t01-shadow (critical, CLI advice), plus the watchdog's restart.
    await scriptPodHealth(slug, { issues: [gaveUp("t01-shadow")], doctor: { checked: 1, issues: [{ ...gaveUp("t01-shadow"), fixed: false }] } });
    await addEvent(slug, "pod_repaired", { target: "startup:t01-shadow", reason: "process_dead" });
    await page.reload();
    await expect(page.getByRole("tab", { name: /admin/i })).toBeVisible({ timeout: 25_000 });
    await page.waitForTimeout(1500); // let the strip's first poll land

    await expect(page.getByTestId("health-strip")).toHaveCount(0);
    await expect(page.getByTestId("incident-banner")).toHaveCount(0);

    await page.getByRole("tab", { name: /admin/i }).click();
    const row = page.getByTestId("agent-job-row");
    await expect(row).toHaveCount(1, { timeout: 25_000 });
    await expect(row).toContainText("t01-shadow keeps exiting");
    await expect(row).toContainText("nothing for you to do");
    // No fix button for it: doctor no longer "fixes" an agent's job by restarting it.
    await expect(page.getByRole("button", { name: /fix what/i })).toHaveCount(0);
  });

  test("a banner the strip covers leaves no empty gap above the pod name", async ({ page }) => {
    await login(page, "approved");
    const slug = await launchPod(page);
    await page.goto(`/dashboard/pods/${slug}`);
    await expect(page.getByRole("tab", { name: /admin/i })).toBeVisible({ timeout: 25_000 });

    // The dev server's restart is owner-relevant (a banner) — but its live "keeps crashing" card covers it.
    await scriptPodHealth(slug, { issues: [gaveUp("dev-server")] });
    await addEvent(slug, "pod_repaired", { target: "startup:dev-server", reason: "process_dead" });
    await page.reload();
    await expect(page.getByTestId("health-strip")).toHaveCount(1, { timeout: 25_000 });
    await page.waitForTimeout(500); // the banner hears the strip's issue list and hides
    // The old page wrapped the banner in <div class="mb-4">, which stayed (empty) when the banner hid.
    expect(await page.locator("main div.mb-4:empty").count()).toBe(0);
    await expect(page.getByTestId("incident-banner")).toHaveCount(0);
    await expect(page.getByTestId("owner-card")).toContainText(/Your app keeps crashing/);
  });

  test("an agent stopped at a prompt is ONE owner card with ONE button", async ({ page }) => {
    await login(page, "approved");
    const slug = await launchPod(page);
    await scriptPodHealth(slug, {
      issues: [
        {
          id: "agent-menu-stuck:claude-code",
          severity: "warn",
          title: "Claude is waiting on you",
          detail: "Claude is stopped at a permission prompt in its terminal and can't continue until you answer it (open the terminal tab).",
          fixable: false,
          agent: "claude-code",
        },
      ],
    });
    await page.goto(`/dashboard/pods/${slug}`);
    const card = page.getByTestId("owner-card");
    await expect(card).toHaveCount(1, { timeout: 25_000 });
    await expect(card).toContainText("Claude is waiting for your answer to a question.");
    // The pod has a Claude session link, so the one button opens Claude (where the owner answers it); terminal is the fallback.
    await expect(card.getByRole("link", { name: /open in claude/i })).toHaveAttribute("href", /claude\.ai\/code\/session_/);
  });
});
