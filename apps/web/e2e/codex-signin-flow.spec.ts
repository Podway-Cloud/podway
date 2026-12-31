import { test, expect, devices, type Page } from "@playwright/test";
import http from "node:http";
import fs from "node:fs";
import { login, launchPod, scriptPodHealth } from "./helpers";

/**
 * The whole Codex sign-in the way the owner did it on his phone (2026-11-11), on the fake stack with the REAL
 * pod-agent forwarding the pasted link: pair a device → Codex signed out → "Sign in to Codex…" →
 * "Starting sign-in…" at once → step 1 → step 2 → paste → connected → back on the pod page with
 * "✓ Codex connected", no pairing page, and no stale device chips. Every screen is shot with its time.
 */
const SHOTS = process.env.CODEX_FLOW_SHOTS; // a dir: save the screen sequence + timings (manual runs)
const UX_SHOTS = process.env.CODEX_UX_SHOTS; // a dir: the owner-review shots of the sign-in screens

test.use({ ...devices["Pixel 7"] });

test("Codex sign-in on a phone: every step answers at once and lands back on the pod", async ({ page, context }) => {
  test.setTimeout(180_000);
  const t0 = Date.now();
  const log: { step: string; ms: number }[] = [];
  const shot = async (p: Page, step: string) => {
    log.push({ step, ms: Date.now() - t0 });
    if (SHOTS) await p.screenshot({ path: `${SHOTS}/ux2-${String(log.length).padStart(2, "0")}-${step}.png` });
  };
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await login(page, "approved");
  // Set-up offers Claude only, so the Codex pod comes from the e2e switch (unsigned), then is marked set up.
  const slug = await launchPod(page, "nextjs-starter", { name: "NO-SESSION Codex flow", agent: "codex" });
  await scriptPodHealth(slug, { codexAuthed: true, codexRcActive: true });
  expect((await page.request.post("/api/e2e/record-authed", { data: { slug } })).ok()).toBeTruthy();
  await page.goto(`/dashboard/pods/${slug}`);

  // Item 7: "Pair a device" opens the pairing page at once on a phone.
  const pair = page.getByRole("button", { name: /Pair (a|another) device/ });
  await expect(pair).toBeVisible({ timeout: 30_000 });
  await shot(page, "cockpit-before");
  let t = Date.now();
  await pair.click();
  await expect(page.getByRole("button", { name: "Generate pairing code" })).toBeVisible({ timeout: 2_000 });
  log.push({ step: "pair-opened-after", ms: Date.now() - t });
  await page.getByRole("button", { name: "Generate pairing code" }).click();
  await page.getByPlaceholder(/My phone|My desktop/).fill("My phone");
  await page.getByRole("button", { name: /I.ve paired this/ }).click();
  await expect(page.getByText("My phone").first()).toBeVisible({ timeout: 20_000 });
  await shot(page, "paired-my-phone");

  // Codex signed out (the owner's state). Its row offers the sign-in.
  await scriptPodHealth(slug, { codexAuthed: false, codexRcActive: false });
  const signin = page.getByRole("button", { name: /Sign in to Codex|Reconnect Codex/ });
  await expect(signin).toBeVisible({ timeout: 30_000 });
  t = Date.now();
  await signin.click();
  // Items 2 + 3: a visible answer within 2 s, never the "ended" box.
  await expect(page.getByText("Starting sign-in…")).toBeVisible({ timeout: 2_000 });
  log.push({ step: "pending-after", ms: Date.now() - t });
  await shot(page, "starting-sign-in");
  await expect(page.getByText(/sign-in ended before it finished/)).toHaveCount(0);

  // The pod prints the ChatGPT link; on a phone the page switches it to a device code at once (owner, 2026-11-24).
  await scriptPodHealth(slug, {
    codexAuthed: false,
    codexAuthUrl: "https://auth.openai.com/oauth/authorize?response_type=code&code_challenge=e2e&state=e2e",
    codexDeviceCodeOnRelogin: "E2E1-PHON",
    codexAuthUrlOnRelogin: "https://auth.openai.com/oauth/authorize?response_type=code&code_challenge=e2e2&state=e2e2",
  });
  await expect(page.getByText("E2E1-PHON").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("link", { name: "Open ChatGPT security settings" })).toHaveAttribute("href", "https://chatgpt.com/#settings/Security");
  await expect(page.getByRole("link", { name: /Open OpenAI sign-in/ })).toHaveAttribute("href", /auth\.openai\.com\/codex\/device/);
  await expect(page.getByRole("link", { name: /Sign in with ChatGPT/ })).toHaveCount(0);
  const method = page.getByRole("radiogroup", { name: "How to sign in to ChatGPT" });
  await expect(method.getByRole("radio", { name: /With a code/ })).toHaveAttribute("aria-checked", "true");
  await expect(method.getByText("No error page · turn on Device code login in ChatGPT once")).toBeVisible();
  if (UX_SHOTS) await page.screenshot({ path: `${UX_SHOTS}/codex-ux2-phone.png`, fullPage: true });
  await shot(page, "device-code-first");

  // "With a link": the browser sign-in, behind the warning card.
  await method.getByRole("radio", { name: /With a link/ }).click();
  await expect(page.getByRole("link", { name: /Sign in with ChatGPT/ })).toBeVisible({ timeout: 30_000 });
  const card = page.getByTestId("codex-heads-up");
  await expect(card.getByRole("heading", { name: /The next page will show an error/ })).toBeVisible();
  await expect(card.getByRole("img", { name: /127\.0\.0\.1:1455\/auth\/callback/ })).toBeVisible();
  await expect(card.getByText("127.0.0.1 refused to connect.")).toBeVisible();
  await expect(card.getByRole("link", { name: /Sign in with ChatGPT/ })).toBeVisible();
  await expect(method.getByRole("radio", { name: /With a link/ })).toHaveAttribute("aria-checked", "true");
  if (UX_SHOTS) await page.screenshot({ path: `${UX_SHOTS}/codex-ux2-phone-link.png`, fullPage: true });
  // Item 4: one title, the plan line once, no second header.
  await expect(page.getByRole("heading", { name: /ChatGPT/ })).toHaveCount(1);
  await expect(page.getByText("Codex uses your ChatGPT Plus, Pro or Business plan.")).toHaveCount(1);
  await expect(page.getByText(/running tasks are interrupted/i)).toHaveCount(0); // a first sign-in: no warning
  await shot(page, "step1");
  const popup = page.waitForEvent("popup");
  await page.getByRole("link", { name: /Sign in with ChatGPT/ }).click();
  await (await popup).close();
  await expect(page.getByRole("heading", { name: "Paste the link" })).toBeVisible();
  await shot(page, "step2");

  // The pod's `codex login`, faked on 127.0.0.1:1455: 302 to /success, and it only exits once /success loads.
  let successLoaded = false;
  const listener = http.createServer((req, res) => {
    if ((req.url ?? "").startsWith("/auth/callback")) return void res.writeHead(302, { Location: "http://localhost:1455/success" }).end();
    successLoaded ||= (req.url ?? "").startsWith("/success");
    res.writeHead(200).end("ok");
  });
  await new Promise<void>((r) => listener.listen(1455, "127.0.0.1", r));
  try {
    await page.evaluate(() => navigator.clipboard.writeText("http://localhost:1455/auth/callback?code=c1&state=s1&scope=openid"));
    await page.getByRole("button", { name: "Paste link" }).click();
    await expect(page.getByText("Link sent. Connecting Codex…")).toBeVisible({ timeout: 10_000 });
    await shot(page, "link-sent");
    await expect.poll(() => successLoaded, { timeout: 10_000 }).toBe(true); // item 1: codex login can exit
  } finally {
    await new Promise((r) => listener.close(r));
  }

  // The login lands (the swap moved auth.json in): the pod reads signed in.
  await scriptPodHealth(slug, { codexAuthed: true, codexAuthUrl: null, codexRcActive: true });
  // Item 5: back on the pod page — the Codex row's steps end in Ready (owner, 2026-11-12: the row is the one
  // place that shows progress; no separate "connected" pill) — no pairing page, no error on the way.
  await expect(page.getByText("Ready · paired devices can reach this pod")).toBeVisible({ timeout: 20_000 });
  log.push({ step: "connected", ms: Date.now() - t0 });
  await expect(page.getByRole("button", { name: "Generate pairing code" })).toHaveCount(0);
  await expect(page.getByText(/didn.t finish/)).toHaveCount(0);
  // Item 6: the self-reported "My phone" from before the new login is gone.
  await expect(page.getByText("My phone")).toHaveCount(0, { timeout: 10_000 });
  await shot(page, "back-on-pod");
  if (SHOTS) fs.writeFileSync(`${SHOTS}/ux2-timings.json`, JSON.stringify(log, null, 2));
});

test("Codex reconnect on a phone: the device code first, one header, the warning once, a pending answer at once", async ({ page }) => {
  test.setTimeout(150_000);
  await login(page, "approved");
  const slug = await launchPod(page, "nextjs-starter", { name: "NO-SESSION Codex again", agent: "codex" });
  // The fake pod prints the ChatGPT link only once the relogin reaches it, as a real pod does (scripting it up
  // front raced a cold reconnect action, which then waited for a "different" link forever).
  await scriptPodHealth(slug, {
    codexAuthed: true,
    codexRcActive: true,
    codexDeviceCodeOnRelogin: "E2E2-PHON",
  });
  expect((await page.request.post("/api/e2e/record-authed", { data: { slug } })).ok()).toBeTruthy();
  await page.goto(`/dashboard/pods/${slug}?wiz=reconnect:codex`);
  // The pending line is transient: when the pod answers fast the link replaces it before the first check, and
  // asserting the pending text alone then failed with the link already on screen (CI x4, 2026-11-12..17).
  // Either is "an answer at once"; the error below is what must never show.
  await expect(page.getByText("Starting sign-in…").or(page.getByText("E2E2-PHON").first())).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/sign-in ended before it finished/)).toHaveCount(0);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/ux2-reconnect-01-pending.png` });
  await expect(page.getByText("E2E2-PHON").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("link", { name: /Sign in with ChatGPT/ })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Sign in to ChatGPT again" })).toHaveCount(1);
  await expect(page.getByRole("heading", { name: /Reconnect your ChatGPT/ })).toHaveCount(0);
  await expect(page.getByText(/running tasks are interrupted/i)).toHaveCount(1);
  await expect(page.getByText("Codex uses your ChatGPT Plus, Pro or Business plan.")).toHaveCount(1);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/ux2-reconnect-02-step1.png` });
});

// A computer keeps the "Paste the link" sign-in first, and ChatGPT opens only from inside the warning card
// that shows the error page coming next (owner, 2026-11-24: users missed the 3 small lines).
test.describe("on a computer", () => {
  test.use({ viewport: { width: 1280, height: 860 }, isMobile: false, hasTouch: false, userAgent: devices["Desktop Chrome"].userAgent });
  test("Codex reconnect on a computer: the link first, behind the error-page warning", async ({ page }) => {
    test.setTimeout(150_000);
    await login(page, "approved");
    const slug = await launchPod(page, "nextjs-starter", { name: "NO-SESSION Codex desk", agent: "codex" });
    await scriptPodHealth(slug, {
      codexAuthed: true,
      codexRcActive: true,
      codexAuthUrlOnRelogin: "https://auth.openai.com/oauth/authorize?response_type=code&code_challenge=d&state=d",
      codexDeviceCodeOnRelogin: "E2E3-DESK",
    });
    expect((await page.request.post("/api/e2e/record-authed", { data: { slug } })).ok()).toBeTruthy();
    await page.goto(`/dashboard/pods/${slug}?wiz=reconnect:codex`);
    const card = page.getByTestId("codex-heads-up");
    await expect(card.getByRole("link", { name: /Sign in with ChatGPT/ })).toBeVisible({ timeout: 30_000 });
    await expect(card.getByRole("heading", { name: "The next page will show an error — that’s normal." })).toBeVisible();
    await expect(card.getByText("You’ll see an error page like this")).toBeVisible();
    await expect(card.getByRole("img", { name: /This site can’t be reached/ })).toBeVisible();
    await expect(page.getByRole("link", { name: /Sign in with ChatGPT/ })).toHaveCount(1); // only the one in the card
    await expect(page.getByText("E2E3-DESK")).toHaveCount(0);
    const method = page.getByRole("radiogroup", { name: "How to sign in to ChatGPT" });
    await expect(method.getByRole("radio", { name: /With a link/ })).toHaveAttribute("aria-checked", "true");
    await expect(method.getByRole("radio", { name: /With a code/ })).toHaveAttribute("aria-checked", "false");
    await expect(method.getByText("No ChatGPT setting needed · an error page opens, you copy its address")).toBeVisible();
    await expect(page.getByRole("button", { name: /Use a code instead|Use the link instead/ })).toHaveCount(0);
    if (UX_SHOTS) await page.screenshot({ path: `${UX_SHOTS}/codex-ux2-desktop.png` });
    // Keyboard: the checked option is the one tab stop; an arrow key picks the other (starting the code login).
    await method.getByRole("radio", { name: /With a link/ }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByText("E2E3-DESK").first()).toBeVisible({ timeout: 30_000 });
    await expect(method.getByRole("radio", { name: /With a code/ })).toHaveAttribute("aria-checked", "true");
    await scriptPodHealth(slug, {
      codexAuthed: false,
      codexAuthUrl: "E2E3-DESK",
      codexAuthUrlOnRelogin: "https://auth.openai.com/oauth/authorize?response_type=code&code_challenge=d2&state=d2",
    });
    await method.getByRole("radio", { name: /With a link/ }).click();
    await expect(card.getByRole("link", { name: /Sign in with ChatGPT/ })).toBeVisible({ timeout: 30_000 });
    const popup = page.waitForEvent("popup");
    await card.getByRole("link", { name: /Sign in with ChatGPT/ }).click();
    await (await popup).close();
    await expect(page.getByRole("heading", { name: "Paste the link" })).toBeVisible();
  });

  // dedistock.com, 2026-12-01: "chose the error page, it showed me the instructions, then flashed some loading text and
  // showed instructions again". The link the owner was shown died under him (its login was cancelled) and the wizard
  // silently started another: "Starting sign-in…", then a DIFFERENT link — the one he had open no longer worked.
  test("a sign-in link that dies under the owner says so — no flash, no silently swapped link", async ({ page }) => {
    test.setTimeout(150_000);
    await login(page, "approved");
    // The owner's path: a Claude pod, "Enable Codex…" → "Add Codex" → straight into Codex's sign-in.
    const slug = await launchPod(page, "nextjs-starter", { name: "Codex flash" });
    const link1 = "https://auth.openai.com/oauth/authorize?response_type=code&code_challenge=f1&state=f1";
    const link2 = "https://auth.openai.com/oauth/authorize?response_type=code&code_challenge=f2&state=f2";
    await scriptPodHealth(slug, { codexAuthed: false, codexRcActive: false, codexAuthUrl: link1, codexAuthUrlOnRelogin: link2 });
    await page.goto(`/dashboard/pods/${slug}`);
    await page.getByRole("button", { name: /enable codex/i }).click({ timeout: 30_000 });
    await page.locator("[role=alertdialog]").getByRole("button", { name: /^add codex$/i }).click();
    await expect(page).toHaveURL(/wiz=signin(:|%3A)codex/, { timeout: 20_000 });
    const card = page.getByTestId("codex-heads-up");
    await expect(card.getByRole("link", { name: /Sign in with ChatGPT/ })).toHaveAttribute("href", link1, { timeout: 30_000 });
    // From here on, record every moment the loading line shows.
    await page.evaluate(() => {
      const w = window as unknown as { __starting: number };
      w.__starting = 0;
      new MutationObserver(() => {
        if (document.body.innerText.includes("Starting sign-in…")) w.__starting++;
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    // The pod's login for link1 ends (cancelled, as on dedistock).
    await scriptPodHealth(slug, {
      codexAuthed: false,
      codexRcActive: false,
      codexAuthUrl: null,
      codexAuthUrlOnRelogin: link2,
      codexAuthState: { state: "needs-login", reason: "login-exited" },
    });
    await expect(page.getByText(/sign-in ended before it finished/)).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(4_000); // two more polls: nothing restarts behind the owner's back
    expect(await page.evaluate(() => (window as unknown as { __starting: number }).__starting)).toBe(0);
    await expect(page.getByRole("link", { name: /Sign in with ChatGPT/ })).toHaveCount(0);
    // The owner asks for a new link: now it comes.
    await page.getByRole("button", { name: "Get a new link" }).click();
    await expect(card.getByRole("link", { name: /Sign in with ChatGPT/ })).toHaveAttribute("href", link2, { timeout: 30_000 });
  });

  // PostHog, 2026-12: 13 owners pressed "Add Codex", 1 reached the sign-in link. The add was a server action, so it
  // waited in the App Router's single lane behind the page's polls of a pod still starting its app (7 s to 164 s,
  // "Enabling…" all along); an owner who left first never had Codex added at all.
  test("Add Codex opens the sign-in at once, even while a slow server action holds the page's lane", async ({ page }) => {
    test.setTimeout(150_000);
    await login(page, "approved");
    const slug = await launchPod(page, "nextjs-starter", { name: "Codex slow lane" });
    const link = "https://auth.openai.com/oauth/authorize?response_type=code&code_challenge=s1&state=s1";
    await scriptPodHealth(slug, { codexAuthed: false, codexRcActive: false, codexAuthUrl: link });
    let hold = false; // every server action from here on takes 25 s, "Add" too if it is ever one again
    await page.route(`**/dashboard/pods/${slug}**`, async (route) => {
      if (hold && route.request().method() === "POST" && route.request().headers()["next-action"])
        await new Promise((r) => setTimeout(r, 25_000));
      await route.continue().catch(() => undefined);
    });
    await page.goto(`/dashboard/pods/${slug}`);
    const enable = page.getByRole("button", { name: /enable codex/i });
    await expect(enable).toBeVisible({ timeout: 30_000 });
    hold = true;
    await enable.click();
    await page.locator("[role=alertdialog]").getByRole("button", { name: /^add codex$/i }).click();
    await expect(page.getByText("Starting sign-in…").or(page.getByRole("link", { name: /Sign in with ChatGPT/ })).first()).toBeVisible({ timeout: 3_000 });
    await expect(page.getByRole("link", { name: /Sign in with ChatGPT/ })).toHaveAttribute("href", link, { timeout: 12_000 });
  });
});
