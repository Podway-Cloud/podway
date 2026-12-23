import { test, expect, type Page } from "@playwright/test";
import { waitForHydrated } from "./helpers";

// The sign-in bot check (Turnstile) is a signal only (owner, 2026-12-23): whatever happens to Cloudflare's script,
// "Continue with GitHub" goes to GitHub, at most about a second later, with no page error. The real /signin page and
// the real auth endpoint; Cloudflare's script and github.com are stubbed.

const SCRIPT = "https://challenges.cloudflare.com/turnstile/**";
const js = (body: string) => ({ contentType: "text/javascript", headers: { "access-control-allow-origin": "*" }, body });
/** window.turnstile whose render() runs `onRender(opts)`. */
const stub = (onRender: string) => js(`window.turnstile = { render(el, opts) { ${onRender}; return "w1"; }, reset() {}, remove() {} };`);

/** Click through to (fake) GitHub: how long it took, the token sent, and any uncaught page error. */
async function clickThrough(page: Page): Promise<{ ms: number; token: string | undefined; errors: string[] }> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("https://github.com/**", (r) => r.fulfill({ contentType: "text/html", body: "<h1>fake github</h1>" }));
  await page.goto("/signin");
  const button = page.getByRole("button", { name: "Continue with GitHub" });
  await waitForHydrated(button);
  await expect(page.getByTestId("turnstile")).toBeHidden(); // attached, but with no size: the page looks the same
  await page.waitForTimeout(1000); // the script has loaded or failed by now, as for a real visitor
  const started = page.waitForRequest("**/api/auth/sign-in/social");
  const t0 = Date.now();
  await button.click();
  const req = await started;
  const ms = Date.now() - t0;
  await expect(page.getByRole("heading", { name: "fake github" })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("state")).toBeTruthy();
  return { ms, token: req.headers()["x-captcha-response"], errors };
}

test.describe("sign-in goes on whatever the bot check does", () => {
  test("the script is blocked", async ({ page }) => {
    await page.route(SCRIPT, (r) => r.abort("blockedbyclient"));
    const r = await clickThrough(page);
    expect(r.token).toBeUndefined();
    expect(r.errors).toEqual([]);
    expect(r.ms).toBeLessThan(900); // known to be blocked: no wait at all
  });

  test("the widget reports an error", async ({ page }) => {
    // Turnstile throws when error-callback is absent or does not return true; so does this stub.
    await page.route(SCRIPT, (r) =>
      r.fulfill(stub(`setTimeout(() => { if (!(opts["error-callback"] && opts["error-callback"]("110200"))) throw new Error("[Cloudflare Turnstile] Error: 110200."); }, 50)`)),
    );
    const r = await clickThrough(page);
    expect(r.token).toBeUndefined();
    expect(r.errors).toEqual([]);
    expect(r.ms).toBeLessThan(900);
  });

  test("the script itself crashes", async ({ page }) => {
    await page.route(SCRIPT, (r) => r.fulfill(js(`setTimeout(() => { throw new Error("late crash"); }, 50); throw new Error("crash");`)));
    const r = await clickThrough(page);
    expect(r.token).toBeUndefined();
    expect(r.errors).toEqual([]);
  });

  test("the token never comes: the click waits about a second, then goes on", async ({ page }) => {
    await page.route(SCRIPT, (r) => r.fulfill(stub("")));
    const r = await clickThrough(page);
    expect(r.token).toBeUndefined();
    expect(r.errors).toEqual([]);
    expect(r.ms).toBeGreaterThan(900);
    expect(r.ms).toBeLessThan(3000);
  });

  test("a ready token goes with the sign-in at once", async ({ page }) => {
    await page.route(SCRIPT, (r) => r.fulfill(stub(`opts.callback("tok-1")`)));
    const r = await clickThrough(page);
    expect(r.token).toBe("tok-1");
    expect(r.errors).toEqual([]);
    expect(r.ms).toBeLessThan(900);
  });
});
