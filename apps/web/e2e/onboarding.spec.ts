import { test, expect, devices } from "@playwright/test";
import { login, launchPod, agePod, openMoreOptions } from "./helpers";
import type { Page, WebSocketRoute } from "@playwright/test";

/** A minimal RFB 3.8 server (no auth, a 64x64 screen) — enough for noVNC to report "connect".
 * `keys` (optional) collects the client's KeyEvents after the handshake as [down, keysym]. */
function fakeVnc(ws: WebSocketRoute, onLive?: () => void, keys?: [number, number][]) {
  let step = 0;
  let buf = Buffer.alloc(0);
  ws.onMessage((m) => {
    if (step >= 3 && keys) {
      // Client→server messages after init, by type: SetPixelFormat 20, SetEncodings 4+4n,
      // FramebufferUpdateRequest 10, KeyEvent 8, PointerEvent 6, ClientCutText 8+len.
      buf = Buffer.concat([buf, Buffer.from(m as Buffer)]);
      for (;;) {
        const t = buf[0];
        const need =
          t === 0 ? 20 : t === 2 && buf.length >= 4 ? 4 + 4 * buf.readUInt16BE(2) : t === 3 ? 10 : t === 4 ? 8 : t === 5 ? 6 : t === 6 && buf.length >= 8 ? 8 + buf.readUInt32BE(4) : Infinity;
        if (buf.length === 0 || buf.length < need) break;
        if (t === 4) keys.push([buf[1], buf.readUInt32BE(4)]);
        buf = buf.subarray(need);
      }
      return;
    }
    step++;
    if (step === 1) ws.send(Buffer.from([1, 1])); // one security type: None
    else if (step === 2) ws.send(Buffer.from([0, 0, 0, 0])); // SecurityResult: OK
    else if (step === 3) {
      const pf = [32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0];
      ws.send(Buffer.from([0, 64, 0, 64, ...pf, 0, 0, 0, 3, ...Buffer.from("pod")])); // ServerInit
      onLive?.();
    }
  });
  ws.send(Buffer.from("RFB 003.008\n"));
}

/** Answer the viewer's sockets in the test. noVNC only accepts a socket whose OWN prototype has the
 * WebSocket members, and Playwright's mock keeps them one class up — so copy them down. */
async function routeRemoteSignin(page: Page, handler: (ws: WebSocketRoute) => void) {
  await page.routeWebSocket(/\/remote-signin/, handler);
  await page.addInitScript(() => {
    const own = WebSocket.prototype;
    const parent = Object.getPrototypeOf(own);
    for (const k of Object.getOwnPropertyNames(parent))
      if (!Object.hasOwn(own, k)) Object.defineProperty(own, k, Object.getOwnPropertyDescriptor(parent, k)!);
  });
}

/**
 * The onboarding hero — the guided setup a pod shows BEFORE it's ready. Normally
 * `PODWAY_FAKE_SESSION_URL` makes fake pods reach ready instantly, so this whole surface
 * was untested. A pod NAMED with the NO-SESSION sentinel never gets a session URL, so it
 * stays in the "login" phase (deriveSetupStep) and the sign-in hero renders.
 *
 * What's covered: the guided-setup hero is REACHED (a pod without a session does NOT skip
 * to the ready cockpit) and it advances through the setup phases, durably across reload.
 * What's NOT (deferred, see docs/plans/e2e-coverage-plan.md area 8): the exact sign-in
 * step's auth-link → paste-code → submit, and the live AgentCards sign-in states. Those
 * are driven by the pod-agent greeter's control frames (auth URL, authed) — the fake
 * stack runs a real pod-agent that reports "authed", so the pure "login" step can't be
 * held without simulating those frames. Bounded here to the hero being reached.
 */
test.describe("onboarding hero", () => {
  test("a pod without a session shows guided setup, not the ready cockpit", async ({ page }) => {
    test.setTimeout(90_000);
    await login(page, "approved");
    await launchPod(page, "nextjs-starter", { name: "NO-SESSION onboarding" });

    // It sits in guided setup — the numbered set-up checklist (create-wizard-v1) — rather than the
    // ready control room.
    await expect(page.getByTestId("setup-page")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(/^Ready$/).first()).toBeVisible(); // the step bar's final step
    // Crucially it has NOT jumped to the ready cockpit — no tab strip.
    await expect(page.getByRole("tab", { name: /settings/i })).toHaveCount(0);

    // The phase is server-derived, so a reload stays in guided setup (a pod with no
    // session never advances to ready).
    await page.reload();
    await expect(page.getByTestId("setup-page")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("tab", { name: /settings/i })).toHaveCount(0);
  });

  // "Sign in through your pod" (agent-credentials: remote sign-in) is for networks that block
  // claude.ai and only exists behind ?remote_signin=1. The fake stack can't run the pod browser
  // (Xvfb + Chrome), so the viewer's socket is answered HERE by a minimal RFB server (fakeVnc): this
  // covers the flag flow, the viewer shell, re-dialling and Close — not the remote picture.
  test("a NEW visitor's ?remote_signin=1 survives the logged-out catalog and sign-in, up to their first pod", async ({ page }) => {
    test.setTimeout(150_000);
    await routeRemoteSignin(page, (ws) => {
      if (!ws.url().includes("stop=1")) fakeVnc(ws);
    });
    // Logged out, the link lands on the public catalog. The tab remembers the flag.
    await page.goto("/start?remote_signin=1");
    await expect(page.getByRole("heading", { name: "Create a pod" })).toBeVisible();
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem("podway.remote_signin"))).toBe("1");
    // Sign-in is an OAuth round trip in THIS tab (GitHub/Google); sessionStorage survives it. Then the
    // create flow runs with no flag in any URL, so only the tab's memory can carry it.
    await login(page, "approved");
    await page.goto("/dashboard/create");
    await launchPod(page, "nextjs-starter", { name: "NO-SESSION new-user remote signin" });
    await expect(page).toHaveURL(/[?&]remote_signin=1/);
    await expect(page.getByRole("dialog", { name: "Sign in to Claude" })).toBeVisible({ timeout: 30_000 });
  });

  test("a create link's ?remote_signin=1 reaches the pod, which opens the pod browser as THE sign-in", async ({ page, context }) => {
    test.setTimeout(150_000);
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const dialled: string[] = [];
    const keys: [number, number][] = [];
    await routeRemoteSignin(page, (ws) => {
      dialled.push(ws.url());
      if (!ws.url().includes("stop=1")) fakeVnc(ws, undefined, keys);
    });
    await login(page, "approved");
    // The FIRST wizard screen carries the flag; the gallery → wizard hop drops the query on purpose
    // here (launchPod opens /dashboard/pods/new?env=… itself), so the tab's memory must carry it.
    await page.goto("/dashboard/create?remote_signin=1");
    const slug = await launchPod(page, "nextjs-starter", { name: "NO-SESSION remote signin" });
    await expect(page).toHaveURL(/[?&]remote_signin=1/);

    // The Connect step opens the viewer by itself, and it is the only sign-in offered.
    const viewer = page.getByRole("dialog", { name: "Sign in to Claude" });
    await expect(viewer.getByText(/runs on your pod, not on this phone/)).toBeVisible({ timeout: 30_000 });
    await expect(viewer.getByPlaceholder("Tap to type…")).toBeVisible();
    await expect(viewer.getByRole("button", { name: "Enter" })).toBeEnabled(); // the RFB session is live
    expect(dialled[0]).toMatch(new RegExp(`/pods/${slug}/remote-signin\\?w=\\d+&h=\\d+&s=`));

    // The pod's Chrome is started in THIS browser's time zone and language.
    const tz = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(dialled[0]).toContain(`&${new URLSearchParams({ tz, lang: await page.evaluate(() => navigator.language) })}`);

    // The typing box is a password field (the phone's password manager can fill it) with an eye.
    const box = viewer.getByLabel("Type into the pod browser");
    await expect(box).toHaveAttribute("type", "password");
    await expect(box).toHaveAttribute("autocomplete", "current-password");
    await viewer.getByRole("button", { name: "Show text" }).click();
    await expect(box).toHaveAttribute("type", "text");
    await viewer.getByRole("button", { name: "Hide text" }).click();
    await expect(box).toHaveAttribute("type", "password");

    // Ctrl+V on the pod screen types this device's clipboard into the pod — modifiers released
    // first, so it is not a Ctrl+letter shortcut there.
    await page.evaluate(() => navigator.clipboard.writeText("pw!"));
    await viewer.getByTestId("remote-signin-screen").locator("canvas").click();
    keys.length = 0;
    await page.keyboard.press("Control+V");
    const typed = () => keys.filter(([down]) => down === 1).map(([, k]) => k);
    await expect.poll(typed).toEqual([0xffe3, 0x70, 0x77, 0x21]); // Ctrl went down before we saw the V
    expect(keys).toContainEqual([0, 0xffe3]);
    expect(keys.findIndex(([d, k]) => d === 0 && k === 0xffe3)).toBeLessThan(keys.findIndex(([d, k]) => d === 1 && k === 0x70));

    // Close stops the pod browser at once, and the step offers one way back in.
    await viewer.getByRole("button", { name: "Close" }).click();
    await expect(viewer).toHaveCount(0);
    await expect.poll(() => dialled.filter((u) => u.includes("stop=1")).length).toBe(1);
    expect(dialled.find((u) => u.includes("stop=1"))).toMatch(new RegExp(`/pods/${slug}/remote-signin\\?stop=1`));
    await expect(page.getByRole("heading", { name: "Connect Claude", exact: true })).toBeVisible();
    await expect(page.getByText("Sign in with Claude")).toHaveCount(0);
    await expect(page.getByPlaceholder(/Paste the code/i)).toHaveCount(0);
    await page.getByRole("button", { name: "Open sign-in" }).click();
    await expect(viewer.getByRole("button", { name: "Enter" })).toBeEnabled({ timeout: 30_000 });

    // Without the flag (a fresh tab, no memory of it) nothing changes: the link + paste steps, no viewer.
    const plain = await context.newPage();
    await plain.goto(`/dashboard/pods/${slug}`);
    await expect(plain.getByRole("heading", { name: "Connect Claude", exact: true })).toBeVisible({ timeout: 30_000 });
    await plain.request.post("/api/e2e/record-auth-url", { data: { slug, url: "https://claude.ai/oauth/authorize?plain=1" } });
    await expect(plain.getByRole("link", { name: /Sign in with Claude/ })).toBeVisible({ timeout: 20_000 });
    await expect(plain.getByRole("button", { name: "Open sign-in" })).toHaveCount(0);
    await expect(plain.getByRole("dialog")).toHaveCount(0);
  });

  test("the pod browser viewer re-dials by itself when its socket drops (a phone app switch)", async ({ page }) => {
    test.setTimeout(120_000);
    const dialled: string[] = [];
    await routeRemoteSignin(page, (ws) => {
      dialled.push(ws.url());
      if (ws.url().includes("stop=1")) return;
      // The FIRST connection goes live, then drops; later ones stay.
      fakeVnc(ws, dialled.length === 1 ? () => setTimeout(() => void ws.close(), 300) : undefined);
    });
    await login(page, "approved");
    await launchPod(page, "nextjs-starter", { name: "NO-SESSION remote redial" });
    await page.goto(`${new URL(page.url()).pathname}?remote_signin=1`);
    const viewer = page.getByRole("dialog", { name: "Sign in to Claude" });
    await expect.poll(() => dialled.filter((u) => !u.includes("stop=1")).length, { timeout: 30_000 }).toBe(2);
    await expect(viewer.getByRole("button", { name: "Enter" })).toBeEnabled();
    await expect(viewer.getByText(/Can.t reach the browser/)).toHaveCount(0);
    expect(dialled.filter((u) => u.includes("stop=1"))).toEqual([]); // a drop is not a Close
  });

  test("the Claude sign-in step shows the auth link and accepts a pasted code", async ({ page }) => {
    test.setTimeout(150_000);
    // The sign-in funnel events (lib/track.ts also fires them as a DOM event, for this check).
    await page.addInitScript(() => {
      const w = window as unknown as { __tracked: string[] };
      w.__tracked = [];
      window.addEventListener("podway:track", (e) => {
        const d = (e as CustomEvent<{ event: string; props: Record<string, unknown> }>).detail;
        if (d.event.startsWith("agent_")) w.__tracked.push(d.props.reason ? `${d.event}:${d.props.reason}` : d.event);
      });
    });
    const tracked = () => page.evaluate(() => (window as unknown as { __tracked: string[] }).__tracked);
    await login(page, "approved");
    const slug = await launchPod(page, "nextjs-starter", { name: "NO-SESSION signin" });

    // The pod routes to the UNAUTHED agent, so it holds in the sign-in step.
    await expect(page.getByRole("heading", { name: "Connect Claude", exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("heading", { name: "Connect Claude", exact: true })).toBeVisible();
    await expect(page.getByText("Build your pod")).toHaveCount(0); // only the current step is shown
    // Team/Enterprise: the footer's "Claude Team / Enterprise" opens a window with the Owner steps and a
    // copyable link (2026-10-18; a footer link since 2026-10-31).
    await expect(page.getByText(/Other ways to connect:/)).toBeVisible();
    await page.getByRole("button", { name: "Claude Team / Enterprise" }).click();
    const help = page.getByRole("dialog", { name: "Team or Enterprise account?" });
    await expect(help.getByRole("link", { name: /Open admin settings/ })).toHaveAttribute(
      "href",
      "https://claude.ai/admin-settings/claude-code",
    );
    await expect(help.getByRole("button", { name: /Copy link/ })).toBeVisible();
    await help.getByRole("button", { name: "Got it" }).click();
    await expect(help).toHaveCount(0);

    // Simulate the greeter emitting the Claude sign-in URL (what the gateway scrapes from a
    // real login). The cockpit polls the pod's authUrl, so the link appears without a reload.
    const res = await page.request.post("/api/e2e/record-auth-url", {
      data: { slug, url: "https://claude.ai/oauth/authorize?e2e=1" },
    });
    expect(res.ok()).toBeTruthy();

    // Step 1 (owner-approved redesign, 2026-11-10): ONE "Sign in with Claude" button to the injected link,
    // and no paste box yet.
    const link = page.getByRole("link", { name: /Sign in with Claude/i });
    await expect(link).toBeVisible({ timeout: 20_000 });
    await expect(link).toHaveAttribute("href", /claude\.ai\/oauth/);
    await expect(page.getByPlaceholder(/Paste the code/i)).toHaveCount(0);

    // Tapping it switches IN PLACE to step 2, focus on its title; the typed path submits with Connect.
    const popup = page.waitForEvent("popup");
    await link.click();
    await (await popup).close();
    const step2 = page.getByRole("heading", { name: "Paste the code from Claude" });
    await expect(step2).toBeFocused();
    await expect(page.getByText("Step 2 of 2")).toBeVisible();
    // A paste that is clearly not a code (Senkat pasted 3 characters, 2026-11-10) is caught here, never sent.
    await page.getByPlaceholder(/Paste the code/i).fill("abc");
    await page.getByRole("button", { name: /^Connect$/ }).click();
    await expect(page.locator('[role="alert"][data-reason="not-a-code"]')).toBeVisible();
    await page.getByPlaceholder(/Paste the code/i).fill("e2e-auth-code-123");
    await page.getByRole("button", { name: /^Connect$/ }).click();
    await expect(page.getByText(/Code sent\. Connecting Claude|Connecting…/).first()).toBeVisible({ timeout: 10_000 });

    // The code is rejected: the pod restarts the login with a NEW link → back to step 1, which says so.
    await page.request.post("/api/e2e/record-auth-url", {
      data: { slug, url: "https://claude.ai/oauth/authorize?e2e=2" },
    });
    await expect(page.locator('[data-testid="paste-result"][data-outcome="rejected"]')).toContainText("Claude did not accept that code", { timeout: 20_000 });
    await expect(link).toHaveAttribute("href", /e2e=2/);

    // Rejected again with the SAME link (claude 2.1.296 retries in place): the pod-agent sees "OAuth error"
    // on the screen, counts it, and step 2 says so at once. The "code" makes the fake shell print it.
    const popup2 = page.waitForEvent("popup");
    await link.click();
    await (await popup2).close();
    await page.getByPlaceholder(/Paste the code/i).fill("echo OAuth error: Invalid code");
    await page.getByRole("button", { name: /^Connect$/ }).click();
    await expect(page.locator('[data-testid="paste-result"][data-outcome="rejected"]')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: "Get a new link" })).toBeVisible();
    await expect(page.getByRole("link", { name: /No code yet\? Open Claude again/ })).toHaveAttribute("href", /e2e=2/);
    await expect(page.getByPlaceholder(/Paste the code/i)).toHaveValue("");

    // Every step of the funnel was recorded, in order (rejections tagged with their reason).
    await expect
      .poll(tracked)
      .toEqual([
        "agent_signin_link_shown",
        "agent_signin_link_opened",
        "agent_code_submitted",
        "agent_code_rejected:new-link",
        "agent_signin_link_opened",
        "agent_code_submitted",
        "agent_code_rejected:pod",
      ]);
    // Sign-in succeeds (the gateway records authed) → the cockpit moves past Connect → one event.
    expect((await page.request.post("/api/e2e/record-authed", { data: { slug } })).ok()).toBeTruthy();
    await expect.poll(async () => (await tracked()).filter((e) => e === "agent_signed_in").length, { timeout: 30_000 }).toBe(1);
  });

  test("an OLD pod with no login opens the cockpit (Settings reachable), not the setup wizard", async ({ page }) => {
    // t3tt, 2026-09-25: a reconnect cleared the pod's login markers and the full-page setup wizard
    // came back, hiding Settings → Update — the one fix for its old image.
    test.setTimeout(90_000);
    await login(page, "approved");
    const slug = await launchPod(page, "nextjs-starter", { name: "NO-SESSION old" });
    await expect(page.getByRole("button", { name: /^Delete pod$/ })).toBeVisible({ timeout: 30_000 }); // new pod: setup wizard
    await agePod(slug, 2);
    await page.reload();
    await expect(page.getByRole("tab", { name: /settings/i })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: /^Delete pod$/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Sign in to Claude/i })).toBeVisible();
  });

  test("the Codex sign-in step shows the device code and OpenAI link", async ({ page }) => {
    test.setTimeout(90_000);
    await login(page, "approved");
    // Codex as the PRIMARY agent (agents:["codex"]) → the cockpit shows the Codex step.
    // NO-SESSION keeps it on the unauthed agent so it holds pre-login.
    const slug = await launchPod(page, "nextjs-starter", { name: "NO-SESSION codex", agent: "codex" });

    await expect(page.getByText("Connect your ChatGPT account")).toBeVisible({ timeout: 30_000 });

    // For a Codex pod the "auth URL" field carries the DEVICE CODE (the gateway scrapes it
    // from `codex/device` output). Inject it the same way the greeter would surface it.
    const res = await page.request.post("/api/e2e/record-auth-url", {
      data: { slug, url: "E2E-CODE-4242" },
    });
    expect(res.ok()).toBeTruthy();

    // The code renders, alongside the static OpenAI device link.
    await expect(page.getByText("E2E-CODE-4242").first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("link", { name: /Open OpenAI sign-in/i })).toHaveAttribute(
      "href",
      /auth\.openai\.com\/codex\/device/,
    );
  });
  // Codex "Paste the link" (owner, 2026-11-10): the same two steps as Claude. A wrong paste is refused on
  // the page; a well-formed link goes to the pod-agent, which replays it to the pod's codex login on
  // 127.0.0.1:1455 — nothing listens there in e2e, so the pod answers "expired" and the page says so.
  test("Codex Paste the link: sign in with ChatGPT, then paste the address of the page that did not load", async ({ page }) => {
    test.setTimeout(120_000);
    await login(page, "approved");
    const slug = await launchPod(page, "nextjs-starter", { name: "NO-SESSION codex paste", agent: "codex" });
    await expect(page.getByText("Connect your ChatGPT account")).toBeVisible({ timeout: 30_000 });
    const link = "https://auth.openai.com/oauth/authorize?response_type=code&code_challenge=e2e&state=e2e";
    expect((await page.request.post("/api/e2e/record-auth-url", { data: { slug, url: link } })).ok()).toBeTruthy();

    await expect(page.getByRole("heading", { name: "Connect ChatGPT", exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("heading", { name: "The next page will show an error — that’s normal." })).toBeVisible();
    await expect(page.getByRole("img", { name: /127\.0\.0\.1:1455\/auth\/callback/ })).toBeVisible();
    await expect(page.getByRole("radio", { name: /With a code/ })).toHaveAttribute("aria-checked", "false");
    const popup = page.waitForEvent("popup");
    await page.getByRole("link", { name: /Sign in with ChatGPT/i }).click();
    await (await popup).close();
    await expect(page.getByRole("heading", { name: "Paste the link" })).toBeFocused();
    await page.getByText("How do I copy it?").click();
    await expect(page.getByText(/iPhone: tap the address bar/)).toBeVisible();

    const box = page.getByPlaceholder(/127\.0\.0\.1:1455/);
    await box.fill("https://chatgpt.com/");
    await box.press("Enter");
    await expect(page.locator('[role="alert"][data-reason="link"]')).toContainText("That isn’t the link from the page that didn’t load");

    await box.fill("http://localhost:1455/auth/callback?code=e2e_code&state=e2e_state");
    await box.press("Enter");
    await expect(page.locator('[role="alert"][data-reason="link"]')).toContainText("That link is old — sign in again", { timeout: 30_000 });
  });

  // The 2-step Connect's "Paste code" (owner-approved redesign, 2026-11-10): it reads the clipboard and
  // submits at once; a blocked clipboard says so and hands focus to the box.
  test("Paste code reads the clipboard and sends the code; a blocked clipboard falls back to typing", async ({ page, context }) => {
    test.setTimeout(120_000);
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await login(page, "approved");
    const slug = await launchPod(page, "nextjs-starter", { name: "NO-SESSION paste" });
    await expect(page.getByRole("heading", { name: "Connect Claude", exact: true })).toBeVisible({ timeout: 30_000 });
    await page.request.post("/api/e2e/record-auth-url", { data: { slug, url: "https://claude.ai/oauth/authorize?paste=1" } });
    const popup = page.waitForEvent("popup");
    await page.getByRole("link", { name: /Sign in with Claude/i }).click();
    await (await popup).close();
    await expect(page.getByRole("heading", { name: "Paste the code from Claude" })).toBeFocused();

    // Blocked first: an error with role=alert, and the box gets focus.
    await page.evaluate(() => {
      const c = navigator.clipboard as unknown as { readText: () => Promise<string> };
      (window as unknown as { __realRead: unknown }).__realRead = c.readText.bind(c);
      c.readText = () => Promise.reject(new DOMException("denied", "NotAllowedError"));
    });
    await page.getByRole("button", { name: "Paste code" }).click();
    await expect(page.locator('[role="alert"][data-reason="clipboard"]')).toContainText("Couldn’t read the clipboard");
    await expect(page.getByPlaceholder(/Paste the code/i)).toBeFocused();

    // Allowed: the trimmed clipboard code goes to the pod at once, with no Connect press.
    await page.evaluate(async () => {
      const c = navigator.clipboard as unknown as { readText: unknown };
      c.readText = (window as unknown as { __realRead: unknown }).__realRead;
      await navigator.clipboard.writeText("  pasted-code-42\n");
    });
    await page.getByRole("button", { name: "Paste code" }).click();
    await expect
      .poll(async () => ((await (await page.request.get(`/api/e2e/sent-input?slug=${slug}`)).json()) as { texts: string[] }).texts, { timeout: 20_000 })
      .toEqual(["pasted-code-42"]);
    await expect(page.locator('[role="alert"][data-reason="clipboard"]')).toHaveCount(0);

    // Signed in → the set-up moves on and says Claude is connected.
    expect((await page.request.post("/api/e2e/record-authed", { data: { slug } })).ok()).toBeTruthy();
    await expect(page.getByTestId("claude-connected")).toBeVisible({ timeout: 30_000 });
  });

  // Codex left set-up (owner, 2026-11-10): its device code lost 2 of 3 new users. A new owner meets
  // Claude only — no Codex choice in the wizard, on Connect, or in the delete confirm.
  test("set-up offers Claude only: no Codex in the wizard, on Connect, or in the delete confirm", async ({ page }) => {
    test.setTimeout(120_000);
    await login(page, "approved");
    await page.goto("/dashboard/pods/new?env=nextjs-starter");
    await openMoreOptions(page);
    await expect(page.getByText(/You can add Codex later from your pod/)).toBeVisible();
    await expect(page.getByRole("button", { name: /^codex$/i })).toHaveCount(0);

    const slug = await launchPod(page, "nextjs-starter", { name: "NO-SESSION claude-only" });
    await expect(page.getByRole("heading", { name: "Connect Claude", exact: true })).toBeVisible({ timeout: 30_000 });
    const footer = page.getByText(/Other ways to connect:/);
    await expect(footer.getByRole("button", { name: "Claude Team / Enterprise" })).toBeVisible();
    await expect(page.getByText(/ChatGPT|Codex/)).toHaveCount(0);

    await page.getByRole("button", { name: /^Delete pod$/ }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog.getByText("Delete this pod?")).toBeVisible();
    await expect(dialog.getByRole("button", { name: /Codex/ })).toHaveCount(0);
    // The safe button is a plain Cancel, which keeps the pod…
    await dialog.getByRole("button", { name: /^Cancel$/ }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("setup-page")).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/dashboard/pods/${slug}`));

    // …and Delete deletes it.
    await page.getByRole("button", { name: /^Delete pod$/ }).click();
    await dialog.getByRole("button", { name: /^Delete$/ }).click();
    // 30 s: on the CI dev server every cockpit poll is a server action of 1.6-3.6 s, and Next runs server
    // actions one at a time, so the delete waits behind the polls, then the /dashboard render takes ~4 s.
    // CI 2026-11-05 measured ~14.7 s from click to /dashboard (prod: ~0.1 s per action).
    await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });
    await expect(page.locator("[data-testid=pod-card]", { hasText: "NO-SESSION claude-only" })).toHaveCount(0);
  });
});

test.describe("Claude sign-in on a phone", () => {
  // Pixel 7's viewport, touch and Android UA (its defaultBrowserType can't be set per describe; Chromium is it anyway).
  const { defaultBrowserType: _browser, ...pixel } = devices["Pixel 7"];
  void _browser;
  test.use(pixel);

  test("a code pasted after an app switch reaches the pod, and the outcome is tracked (Android, 2026-10-15)", async ({ page }) => {
    // didhdin1 on Android: opened the Claude sign-in page, came back, pressed Submit — and nothing happened.
    // Leaving for the Claude page suspends the tab and closes the terminal socket; the cockpit typed the code
    // into that socket, and a closed socket drops input. Here the socket dies when the link is opened and
    // stays dead (a tab Android froze), and the code must still arrive.
    test.setTimeout(150_000);
    let dead = false;
    const sockets: WebSocketRoute[] = [];
    await page.routeWebSocket(/\/pods\/[^/?]+(\?|$)/, (ws) => {
      if (dead) return void ws.close();
      sockets.push(ws);
      ws.connectToServer();
    });
    await page.addInitScript(() => {
      const w = window as unknown as { __results: string[] };
      w.__results = [];
      window.addEventListener("podway:track", (e) => {
        const d = (e as CustomEvent<{ event: string; props: Record<string, unknown> }>).detail;
        if (d.event === "claude_signin_result") w.__results.push(JSON.stringify(d.props));
      });
    });
    await login(page, "approved");
    const slug = await launchPod(page, "nextjs-starter", { name: "NO-SESSION phone signin" });
    await expect(page.getByRole("heading", { name: "Connect Claude", exact: true })).toBeVisible({ timeout: 30_000 });
    expect((await page.request.post("/api/e2e/record-auth-url", { data: { slug, url: "https://claude.ai/oauth/authorize?e2e=phone" } })).ok()).toBeTruthy();
    const link = page.getByRole("link", { name: /Sign in with Claude/i });
    await expect(link).toBeVisible({ timeout: 20_000 });

    const popup = page.waitForEvent("popup");
    await link.click();
    dead = true; // the app switch: the browser froze this tab and its socket closed
    for (const ws of sockets) await ws.close();
    await (await popup).close();

    await page.getByPlaceholder(/Paste the code/i).fill("phone-code-123");
    await page.getByRole("button", { name: /^Connect$/ }).click();
    await expect
      .poll(async () => ((await (await page.request.get(`/api/e2e/sent-input?slug=${slug}`)).json()) as { texts: string[] }).texts, { timeout: 20_000 })
      .toEqual(["phone-code-123"]);

    // Success is tracked once, with no secret in it.
    expect((await page.request.post("/api/e2e/record-authed", { data: { slug } })).ok()).toBeTruthy();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __results: string[] }).__results), { timeout: 30_000 })
      .toEqual([JSON.stringify({ result: "success", agent: "claude", plan: null })]);
  });
});
