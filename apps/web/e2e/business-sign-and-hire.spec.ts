import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { login } from "./helpers";

/**
 * "Sign & hire" end to end (landing-agreement spec): the agreement link → /start → the create page
 * (named after the agreement) → a new pod. The agreement must be stored as the pod's hidden kickoff
 * brief and tied to the account and the pod, so the agent opens with the job and its two questions.
 */
test("Sign & hire carries the agreement into the new pod", async ({ page }) => {
  test.setTimeout(180_000);
  await login(page, "approved");
  const res = await page.request.post("/api/landing/agreement", {
    data: { text: "Answer our new Google reviews the same day, in a warm tone." },
  });
  expect(res.ok()).toBeTruthy();
  const { id, source } = (await res.json()) as { id: string; source: string };
  expect(source).toBe("preset");

  await page.goto(`/start?app=byo-project&ref=business-hero&agreement=${id}`);
  await page.waitForURL(/\/dashboard\/pods\/new\?.*agreement=/);
  await expect(page.getByRole("textbox", { name: /name/i }).first()).toHaveValue("Reviews assistant");
  await page.getByRole("button", { name: /^create my (free )?pod$/i }).click();
  await page.waitForURL((u) => /^\/dashboard\/pods\/[^/]+$/.test(u.pathname) && !u.pathname.endsWith("/new"), { timeout: 60_000 });
  const slug = new URL(page.url()).pathname.split("/").pop()!;

  const { Client } = await import("pg");
  const { dbUrl } = JSON.parse(readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8")) as { dbUrl: string };
  const c = new Client({ connectionString: dbUrl });
  await c.connect();
  try {
    const row = (await c.query(`select user_id, pod_id from landing_agreements where id = $1`, [id])).rows[0];
    expect(row.pod_id).toBe(slug);
    expect(row.user_id).toBeTruthy();
    const brief = (await c.query(`select key from pod_secrets where pod_id = $1 and key = 'PODWAY_KICKOFF_BRIEF'`, [slug])).rows;
    expect(brief).toHaveLength(1);
  } finally {
    await c.end();
  }
});
