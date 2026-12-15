import { test, expect, type Browser, type Page } from "@playwright/test";
import { login } from "./helpers";
import { WEB_PORT } from "./ports";

async function sql(q: string, args: unknown[]): Promise<void> {
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const { Client } = await import("pg");
  const { dbUrl } = JSON.parse(readFileSync(path.join(process.cwd(), ".e2e-state.json"), "utf8")) as { dbUrl: string };
  const c = new Client({ connectionString: dbUrl });
  await c.connect();
  try {
    await c.query(q, args);
  } finally {
    await c.end();
  }
}

/** A context whose gtag stub appears only 1.5s AFTER load — like next/script, which injects the real tag
 * after the dashboard's effects have run (the reason sign_up never reached GA before 2026-11-02). */
async function contextWithLateGtag(browser: Browser, consent: "granted" | "denied" | null) {
  const ctx = await browser.newContext();
  if (consent) {
    await ctx.addCookies([{ name: "pb-cookie-consent", value: consent, url: `http://localhost:${WEB_PORT}` }]);
  }
  await ctx.addInitScript(() => {
    const w = window as unknown as { gtag?: (...a: unknown[]) => void };
    const log = JSON.parse(sessionStorage.getItem("__gtag") || "[]") as unknown[][];
    setTimeout(() => {
      w.gtag = (...a: unknown[]) => {
        log.push(a);
        sessionStorage.setItem("__gtag", JSON.stringify(log));
      };
    }, 1500);
  });
  return ctx;
}
const signUps = (page: Page) =>
  page.evaluate(() => (JSON.parse(sessionStorage.getItem("__gtag") || "[]") as unknown[][]).filter((c) => c[1] === "sign_up"));

/** A brand-new account through the real sign-up API (a fresh session = the sign-up session), approved
 * directly because the e2e stack keeps the approval queue on. */
async function signUpFresh(page: Page): Promise<void> {
  const email = `signup-${Date.now()}-${Math.floor(Math.random() * 1e6)}@podway.test`;
  const r = await page.request.post("/api/auth/sign-up/email", {
    data: { email, password: "test-password-123", name: "Fresh" },
    headers: { Origin: `http://localhost:${WEB_PORT}` },
  });
  expect(r.ok()).toBe(true);
  await sql(`UPDATE "user" SET approved = true WHERE email = $1`, [email]);
}

test.describe("GA sign_up", () => {
  test("a new account with consent sends exactly one sign_up (method email), even across reloads", async ({ browser }) => {
    const ctx = await contextWithLateGtag(browser, "granted");
    const page = await ctx.newPage();
    await signUpFresh(page);
    await page.goto("/dashboard");
    await expect.poll(() => signUps(page), { timeout: 10_000 }).toEqual([["event", "sign_up", { method: "email" }]]);
    await page.reload();
    await page.waitForTimeout(3_000); // past the late gtag + a few poll ticks
    expect(await signUps(page)).toHaveLength(1);
    await ctx.close();
  });

  test("without consent no sign_up is sent", async ({ browser }) => {
    const ctx = await contextWithLateGtag(browser, "denied");
    const page = await ctx.newPage();
    await signUpFresh(page);
    await page.goto("/dashboard");
    await expect(page.getByRole("link", { name: "Pods" }).first()).toBeVisible();
    await page.waitForTimeout(3_000);
    expect(await signUps(page)).toHaveLength(0);
    await ctx.close();
  });

  test("a returning sign-in of an existing account sends none", async ({ browser }) => {
    const ctx = await contextWithLateGtag(browser, null);
    const page = await ctx.newPage();
    await login(page, "approved"); // sets consent granted; the shared account is not new to this session
    await sql(`UPDATE "user" SET created_at = now() - interval '30 days' WHERE email = $1`, ["approved@podway.test"]);
    await page.goto("/dashboard");
    await expect(page.getByRole("link", { name: "Pods" }).first()).toBeVisible();
    await page.waitForTimeout(3_000);
    expect(await signUps(page)).toHaveLength(0);
    await ctx.close();
  });
});
