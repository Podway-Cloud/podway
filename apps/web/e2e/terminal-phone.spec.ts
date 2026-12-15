import { test, expect, devices, type Page } from "@playwright/test";
import { login, launchPod } from "./helpers";

/**
 * Phone helpers in the web terminal, end to end (real shell → tmux → pod-agent → gateway → xterm),
 * on Android Chromium and iPhone WebKit:
 * - a sign-in button when an agent shows its sign-in link — even when the agent's box cuts the url
 *   off on a narrow screen (only the OSC 8 mark carries the whole url then);
 * - a "Text" sheet with the output as natively selectable text and tappable links.
 */

const CLAUDE_URL =
  "https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Ainference&code_challenge=mWMfPoJuC40KMQ_H-5iQZM2jj19Ge12MBXTyZFZHsi8&code_challenge_method=S256&state=-W72gnFI2VOrXkjbi6ECy6lOar056bZMdt3hEQI03gQ";

async function openTerminal(page: Page) {
  await login(page, "approved");
  const slug = await launchPod(page);
  await page.goto(`/pods/${slug}`);
  await expect(page.locator(".term-state-connected")).toBeVisible({ timeout: 30_000 });
}

async function run(page: Page, cmd: string) {
  await page.locator(".term").click({ timeout: 10_000 });
  await page.keyboard.type(cmd);
  await page.keyboard.press("Enter");
  // "42-DONE" is only in the OUTPUT (the command says "$((40+2))").
  await expect(page.locator(".xterm-rows > div", { hasText: "42-DONE" }).first()).toBeVisible();
}

/** Claude's sign-in box, CUT OFF: 3 indented rows of the url ending in "↓", the whole row run marked
 *  with OSC 8 (as Claude Code does) — so only the mark knows the full url. */
const printCutClaudeBox = (url: string) =>
  `clear; u='${url}'; w=$(( $(tput cols) - 4 )); printf '\\n  Browser did not open? Use the url below\\n\\n\\e]8;;%s\\e\\\\' "$u"; ` +
  `for i in 0 1 2; do printf '  %s\\n' "\${u:$((i*w)):$w}"; done; printf '\\e]8;;\\e\\\\  ↓\\n\\n  Paste code here >\\n'; echo "$((40+2))-DONE"`;

for (const [name, engine, device] of [
  ["Android Chrome", "chromium", devices["Pixel 7"]],
  ["iPhone Safari (WebKit)", "webkit", devices["iPhone 13"]],
] as const) {
  test.describe(`terminal phone helpers — ${name}`, () => {
    const { defaultBrowserType: _ignored, ...ctxOpts } = device;
    const phone = async (playwright: import("@playwright/test").PlaywrightWorkerArgs["playwright"], baseURL?: string) => {
      const browser = await playwright[engine].launch();
      const page = await (await browser.newContext({ ...ctxOpts, baseURL })).newPage();
      return { page, close: () => browser.close() };
    };

    test("a cut-off Claude sign-in box gets an Open button with the FULL url, then Paste code", async ({ playwright, baseURL }, info) => {
      const { page, close } = await phone(playwright, baseURL);
      try {
        await openTerminal(page);
        await run(page, printCutClaudeBox(CLAUDE_URL));
        const bar = page.getByRole("region", { name: "Claude sign-in" });
        await expect(bar).toBeVisible();
        const open = bar.getByRole("link", { name: "Open" });
        await expect(open).toHaveAttribute("href", CLAUDE_URL);
        await expect(open).toHaveAttribute("target", "_blank");
        await page.screenshot({ path: info.outputPath(`signin-${engine}.png`) });
        await open.evaluate((a) => a.addEventListener("click", (e) => e.preventDefault())); // stay on the page
        await open.tap();
        await bar.getByRole("button", { name: "Paste code" }).tap();
        await expect(page.getByRole("dialog", { name: /Paste into terminal/i })).toBeVisible();
      } finally {
        await page.screenshot({ path: test.info().outputPath("last-screen.png") }).catch(() => undefined);
        await close();
      }
    });

    test("the sign-in button goes away when the link leaves the screen", async ({ playwright, baseURL }) => {
      const { page, close } = await phone(playwright, baseURL);
      try {
        await openTerminal(page);
        await run(page, printCutClaudeBox(CLAUDE_URL));
        const bar = page.getByRole("region", { name: "Claude sign-in" });
        await expect(bar).toBeVisible();
        await run(page, 'clear; echo "$((40+2))-DONE"'); // signed in; the url is now only in history
        await expect(bar).toHaveCount(0);
      } finally {
        await page.screenshot({ path: test.info().outputPath("last-screen.png") }).catch(() => undefined);
        await close();
      }
    });

    test("Dismiss hides the sign-in button", async ({ playwright, baseURL }) => {
      const { page, close } = await phone(playwright, baseURL);
      try {
        await openTerminal(page);
        await run(page, printCutClaudeBox(CLAUDE_URL));
        const bar = page.getByRole("region", { name: "Claude sign-in" });
        await bar.getByRole("button", { name: "Dismiss" }).tap();
        await expect(bar).toHaveCount(0);
      } finally {
        await page.screenshot({ path: test.info().outputPath("last-screen.png") }).catch(() => undefined);
        await close();
      }
    });

    test("Text shows the output as selectable text with a tappable full link", async ({ playwright, baseURL }, info) => {
      const { page, close } = await phone(playwright, baseURL);
      try {
        await openTerminal(page);
        // A long plain url soft-wraps across rows; the sheet rejoins it into ONE link.
        // printf builds the url, so the TYPED command (which readline may hard-break, not soft-wrap) holds no
        // copy of it; \033[3J drops scrollback another test left in the shared session (CI 2026-11-05: an
        // old claude.com link + a hard-broken "https://example.co" from the echoed command).
        await run(page, `clear; printf '\\033[3J'; printf 'see https://example.com/a-very-long-path/%s?q=1 here\\n' "$(printf 'x%.0s' $(seq 80))"; echo "$((40+2))-DONE"`);
        await page.getByRole("button", { name: "Text view" }).tap();
        const sheet = page.getByRole("dialog", { name: "Terminal text" });
        await expect(sheet).toBeVisible();
        await expect(sheet.getByTestId("term-text")).toContainText("42-DONE");
        await expect(sheet.getByRole("link", { name: /example\.com\/a-very-long-path/ })).toHaveAttribute("href", `https://example.com/a-very-long-path/${"x".repeat(80)}?q=1`);
        await page.waitForTimeout(400); // let the sheet finish fading in before the screenshot
        await page.screenshot({ path: info.outputPath(`text-${engine}.png`) });
        await sheet.getByRole("button", { name: "Close" }).tap();
        await expect(sheet).toHaveCount(0);
      } finally {
        await page.screenshot({ path: test.info().outputPath("last-screen.png") }).catch(() => undefined);
        await close();
      }
    });
  });
}

/** A finger swipe on the terminal: `dy` > 0 drags DOWN (reveals older output). Dispatched as real
 *  TouchEvents (Playwright's touchscreen API only taps). */
async function swipe(page: Page, dy: number) {
  await page.locator(".term").evaluate((el, dy) => {
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y0 = r.top + r.height / 3;
    // WebKit has no Touch constructor; our handler reads only touches[0].clientX/Y, so a plain Event
    // carrying those is the same input to the code under test.
    const fire = (type: string, y: number) => {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      const pt = [{ identifier: 1, target: el, clientX: x, clientY: y }];
      Object.defineProperty(ev, "touches", { value: type === "touchend" ? [] : pt });
      Object.defineProperty(ev, "changedTouches", { value: pt });
      el.dispatchEvent(ev);
    };
    fire("touchstart", y0);
    for (let i = 1; i <= 10; i++) fire("touchmove", y0 + (dy * i) / 10);
    fire("touchend", y0 + dy);
  }, dy);
}

const printLines = `clear; for i in $(seq 1 200); do echo line-$i; done; echo "$((40+2))-DONE"`;
// A whole-word match: tmux's copy-mode position marker ("[12/167]") can share the top row.
const rowWith = (page: Page, text: string) => page.locator(".xterm-rows > div", { hasText: new RegExp(`(^|\\s)${text}(\\s|$)`) });

test.describe("terminal scroll-back — desktop", () => {
  test("the wheel scrolls tmux history; typing returns to live and reaches the shell", async ({ page }) => {
    await openTerminal(page);
    await run(page, printLines);
    await expect(rowWith(page, "line-150")).toHaveCount(0);
    await page.locator(".term").hover();
    for (let i = 0; i < 12 && !(await rowWith(page, "line-150").count()); i++) {
      await page.mouse.wheel(0, -600); // ~12 lines in Chromium; smaller steps may not scroll at all
      await page.waitForTimeout(700); // let the pod's scroll settle before checking (no pile-up)
    }
    await expect(rowWith(page, "line-150")).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Back to live" })).toBeVisible();
    await page.keyboard.type('echo "$((50+5))-LIVE"');
    await page.keyboard.press("Enter");
    await expect(page.locator(".xterm-rows > div", { hasText: "55-LIVE" }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Back to live" })).toHaveCount(0);
  });
});

for (const [name, engine, device] of [
  ["Android Chrome", "chromium", devices["Pixel 7"]],
  ["iPhone Safari (WebKit)", "webkit", devices["iPhone 13"]],
] as const) {
  test.describe(`terminal scroll-back — ${name}`, () => {
    const { defaultBrowserType: _ignored, ...ctxOpts } = device;
    test("a swipe scrolls tmux history; Back to live returns", async ({ playwright, baseURL }) => {
      const browser = await playwright[engine].launch();
      const page = await (await browser.newContext({ ...ctxOpts, baseURL })).newPage();
      try {
        await openTerminal(page);
        await run(page, printLines);
        await expect(rowWith(page, "line-150")).toHaveCount(0);
        // Small swipes, each allowed to SETTLE (the pod scrolls asynchronously): back-to-back swipes on
        // a slow CI runner piled up and overshot past line-150 (CI, 2026-10-23).
        const live = page.getByRole("button", { name: "Back to live" });
        for (let i = 0; i < 12 && !(await rowWith(page, "line-150").count()); i++) {
          await swipe(page, 150);
          await expect(live).toBeVisible();
          await page.waitForTimeout(400);
        }
        await expect(rowWith(page, "line-150")).toHaveCount(1);
        await expect(live).toBeVisible();
        await live.tap();
        await expect(live).toHaveCount(0);
        await expect(rowWith(page, "42-DONE")).toHaveCount(1);
      } finally {
        await page.screenshot({ path: test.info().outputPath("last-screen.png") }).catch(() => undefined);
        await browser.close();
      }
    });
  });
}
