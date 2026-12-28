import { test, expect } from "@playwright/test";
import { waitForHydrated } from "./helpers";

/**
 * The homepage A/B/C (landing-computer-default-2026-11) SERVES each visitor their assigned arm at `/`:
 * agent-computer (the default, 100%), business, or selfhost. Assignment itself is unit-tested; this proves the root renders the arm.
 */
const COOKIE = "pb_landing_computer_default_variant";
// A NEW visitor gets either agent-computer hero (the 50/50 hero A/B below).
const EITHER_COMPUTER_HERO = /a computer that never sleeps|Claude Code keeps going/;

for (const [variant, heading] of [
  ["business", /Hire an AI that works while you sleep/],
  ["selfhost", /Self-host anything/],
  ["agent-computer", /a computer that never sleeps/],
] as const) {
  test(`the ${variant} arm is served at /`, async ({ page, context, baseURL }) => {
    await context.addCookies([
      { name: COOKIE, value: variant, url: baseURL! },
      // Even last hex digit → today's first screen (the selfhost arm's hero split, below).
      { name: "pb_landing_visitor", value: "visitor_1234567890abcdee", url: baseURL! },
    ]);
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(heading);
  });
}

// Owner picked Draft B (2026-10-14): inside the selfhost arm, an ODD last hex digit of the visitor id
// gets the "upkeep" first screen, and its exposure is stored with item "hero-upkeep".
test("half the selfhost arm sees the upkeep first screen, recorded on the exposure", async ({ page, context, baseURL }) => {
  const visitor = "visitor_1234567890abcdef";
  await context.addCookies([
    { name: COOKIE, value: "selfhost", url: baseURL! },
    { name: "pb_landing_visitor", value: visitor, url: baseURL! },
  ]);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/without the sysadmin work/);
  const { Client } = await import("pg");
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const { dbUrl } = JSON.parse(readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8")) as { dbUrl: string };
  const c = new Client({ connectionString: dbUrl });
  await c.connect();
  try {
    await expect
      .poll(async () => (await c.query(
        `select item from landing_experiment_events where visitor_id = $1 and type = 'landing_exposure'`, [visitor],
      )).rows.map((r) => r.item))
      .toContain("hero-upkeep");
  } finally {
    await c.end();
  }
});

test("a DIRECT visit to /agent-computer is counted for that landing (even at 0% of the home split)", async ({ page, context }) => {
  await page.goto("/agent-computer");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(EITHER_COMPUTER_HERO);
  const variant = (await context.cookies()).find((c) => c.name === COOKIE)?.value;
  expect(variant).toBe("agent-computer");
  const visitor = (await context.cookies()).find((c) => c.name === "pb_landing_visitor")!.value;
  // The exposure beacon lands in the experiment table under the agent-computer arm.
  const { Client } = await import("pg");
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const { dbUrl } = JSON.parse(readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8")) as { dbUrl: string };
  const c = new Client({ connectionString: dbUrl });
  await c.connect();
  try {
    await expect
      .poll(async () => (await c.query(
        `select variant from landing_experiment_events where visitor_id = $1 and type = 'landing_exposure'`, [visitor],
      )).rows.map((r) => r.variant))
      .toEqual(["agent-computer"]);
  } finally {
    await c.end();
  }
});

test("a new visitor gets the agent-computer landing at / by default, and /business counts for business", async ({ page, context }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(EITHER_COMPUTER_HERO);
  await page.goto("/business");
  expect((await context.cookies()).find((c) => c.name === COOKIE)?.value).toBe("business");
});

// Signed out, the agent-computer CTA opens the public catalog (workspaces first), not the sign-in wall (2026-10-14).
test("the /agent-computer main button opens the public catalog, signed out", async ({ page }) => {
  await page.goto("/agent-computer");
  // A Link clicked before hydration is dropped under `next dev` (no request at all, then a 90 s timeout:
  // CI 2026-11-17 twice, and reproduced locally) — click once React owns it.
  const cta = page.getByRole("link", { name: "Create my free pod" }).first();
  await waitForHydrated(cta);
  await cta.click();
  await page.waitForURL(/\/start\?ref=agent-computer/);
  const y = async (n: string) => (await page.getByRole("heading", { name: n }).boundingBox())!.y;
  await expect(page.getByRole("heading", { name: "Start a workspace" })).toBeVisible();
  expect(await y("Start a workspace")).toBeLessThan(await y("Popular apps"));
});

// Hero A/B inside the agent-computer arm (owner, 2026-12-17): an ODD last hex digit of the visitor id gets
// "Close your laptop. Claude Code keeps going." (server-rendered), and the exposure is stored with its item.
for (const [visitor, heading, item] of [
  ["visitor_1234567890abcde1", /Close your laptop\. Claude Code keeps going\./, "hero-close-laptop"],
  ["visitor_1234567890abcde2", /a computer that never sleeps/, "hero-current"],
] as const) {
  test(`/agent-computer hero A/B: visitor …${visitor.slice(-1)} sees ${item}, recorded on the exposure`, async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: "pb_landing_visitor", value: visitor, url: baseURL! }]);
    const html = await (await page.request.get("/agent-computer")).text();
    // The server HTML already carries this visitor's hero (no flash of the other one).
    expect(html.includes("Close your laptop.")).toBe(item === "hero-close-laptop");
    expect(html.includes("<h1>Give ")).toBe(item === "hero-current");
    await page.goto("/agent-computer");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(heading);
    const { Client } = await import("pg");
    const { readFileSync } = await import("node:fs");
    const path = await import("node:path");
    const { dbUrl } = JSON.parse(readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8")) as { dbUrl: string };
    const c = new Client({ connectionString: dbUrl });
    await c.connect();
    try {
      await expect
        .poll(async () => (await c.query(
          `select item from landing_experiment_events where visitor_id = $1 and type = 'landing_exposure'`, [visitor],
        )).rows.map((r) => r.item))
        .toEqual([item]);
    } finally {
      await c.end();
    }
  });
}
