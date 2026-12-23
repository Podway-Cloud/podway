import { test, expect } from "@playwright/test";
import { login } from "./helpers";
import { USERS } from "./users";

/** Pods (not gone) of an env this user owns — "exactly one pod" is checked in the database. */
async function podCount(email: string, env: string): Promise<number> {
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const { Client } = await import("pg");
  const state = JSON.parse(readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8")) as { dbUrl?: string };
  const c = new Client({ connectionString: state.dbUrl });
  await c.connect();
  try {
    const r = await c.query<{ n: string }>(
      `SELECT count(*) n FROM pods p JOIN "user" u ON u.id = p.owner_id WHERE u.email = $1 AND p.environment_name = $2 AND p.status <> 'gone'`,
      [email, env],
    );
    return Number(r.rows[0]?.n ?? 0);
  } finally {
    await c.end();
  }
}

/** Names of the (not gone) pods of an env this user owns. */
async function podNames(email: string, env: string): Promise<string[]> {
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const { Client } = await import("pg");
  const state = JSON.parse(readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8")) as { dbUrl?: string };
  const c = new Client({ connectionString: state.dbUrl });
  await c.connect();
  try {
    const r = await c.query<{ name: string }>(
      `SELECT p.name FROM pods p JOIN "user" u ON u.id = p.owner_id WHERE u.email = $1 AND p.environment_name = $2 AND p.status <> 'gone'`,
      [email, env],
    );
    return r.rows.map((x) => x.name);
  } finally {
    await c.end();
  }
}

// Sign-in fix 3 (owner, 2026-11-12): design A (no second Create) + design C (first-pod screen).
test.describe("autostart + first pod", () => {
  test("a deep-link visitor taps Create once: after sign-in the pod is made with no second tap, exactly once", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 }); // owner rule: walk the path on a phone
    const t0 = Date.now();
    await page.goto("/start?app=uptime-kuma&ref=e2e-autostart");
    await expect(page.getByRole("link", { name: "Wrong app? Cancel and choose another" })).toBeVisible();
    await page.getByLabel("Name").fill("auto pick");
    await page.getByRole("button", { name: "Sign in and create" }).click();
    await page.waitForURL(/\/signin\?next=/);
    const next = new URL(page.url()).searchParams.get("next")!;
    expect(new URL(next, "http://localhost").searchParams.get("go")).toBe("1");
    const tForm = Date.now() - t0;

    // Signed in (test login stands in for OAuth); following `next` is what the OAuth callback does.
    await login(page, "autostart");
    const t1 = Date.now();
    await page.goto(next);
    // No second tap: the wizard sends the saved draft by itself and lands on the pod page.
    await page.waitForURL((u) => /^\/dashboard\/pods\/[^/]+$/.test(u.pathname) && !u.pathname.endsWith("/new"), { timeout: 120_000 });
    const tCreated = Date.now() - t1;
    expect(await podCount(USERS.autostart.email, "uptime-kuma")).toBe(1);
    // The name typed before sign-in survives it (the auto-create used to send the default name).
    expect(await podNames(USERS.autostart.email, "uptime-kuma")).toEqual(["auto pick"]);

    // The same link again within 10 minutes opens that pod — never a second one.
    await page.goto("/start?app=uptime-kuma&ref=e2e-autostart");
    await page.waitForURL(/\/dashboard\/pods\/new\?/);
    await page.getByRole("button", { name: /^create my (free )?pod$/i }).click();
    await page.waitForURL((u) => /^\/dashboard\/pods\/[^/]+$/.test(u.pathname) && !u.pathname.endsWith("/new"), { timeout: 120_000 });
    expect(await podCount(USERS.autostart.email, "uptime-kuma")).toBe(1);

    // A user WITH a pod keeps the full catalog.
    await page.goto("/dashboard/create");
    await expect(page.getByRole("heading", { name: "Create a pod" })).toBeVisible();
    await expect(page.getByText("Start your first pod")).toHaveCount(0);
    test.info().annotations.push({ type: "timings", description: `signed-out form→sign-in ${tForm} ms; sign-in→pod page ${tCreated} ms` });
  });

  test("a signed-in user with no pods and no app in the link sees the first-pod screen", async ({ page }) => {
    await login(page, "firstpod");
    await page.goto("/start?tab=apps"); // the landing's main button, signed in, no app
    await page.waitForURL(/\/dashboard\/create/);
    await expect(page.getByRole("heading", { name: "Start your first pod" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Start my workspace" })).toHaveAttribute("href", /env=byo-project/);
    await expect(page.getByRole("link", { name: /^Launch / })).toHaveCount(4);
    await page.getByRole("link", { name: /See all apps/ }).click();
    await page.waitForURL(/\/dashboard\/create\?all=1&tab=apps$/);
    await expect(page.getByRole("heading", { name: "Create a pod" })).toBeVisible();
    // The app list, not the Workspaces tab (#993).
    await expect(page.getByRole("tab", { name: "Apps" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("searchbox", { name: "Search apps" })).toBeVisible();
    expect(await podCount(USERS.firstpod.email, "byo-project")).toBe(0);
  });
});
