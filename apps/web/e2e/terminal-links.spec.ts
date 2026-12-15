import { test, expect, devices, type Page } from "@playwright/test";
import { login, launchPod } from "./helpers";

/**
 * Links in the web terminal, end to end: real shell → tmux → pod-agent → gateway → xterm.
 * The 2026-10-22 bug (ogo.co.il dev): on a phone, Claude's sign-in URL — drawn as indented,
 * hard-wrapped rows — opened only on a SECOND tap, and then as its first row alone
 * ("Missing client_id parameter"). Every case asserts the EXACT url opened, and that it opened once.
 */

const CLAUDE_URL =
  "https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Ainference&code_challenge=mWMfPoJuC40KMQ_H-5iQZM2jj19Ge12MBXTyZFZHsi8&code_challenge_method=S256&state=-W72gnFI2VOrXkjbi6ECy6lOar056bZMdt3hEQI03gQ";
const MARKED_URL = "https://example.com/marked/osc8-link?full=1&state=END";

/** Record window.open instead of opening tabs. */
async function trapOpen(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { __opened: string[] }).__opened = [];
    window.open = ((u?: string | URL) => {
      (window as unknown as { __opened: string[] }).__opened.push(String(u));
      return null;
    }) as typeof window.open;
  });
}
const opened = (page: Page) => page.evaluate(() => (window as unknown as { __opened: string[] }).__opened);

async function openTerminal(page: Page) {
  await test.step("trap window.open", () => trapOpen(page));
  await test.step("login", () => login(page, "approved"));
  const slug = await test.step("launch pod", () => launchPod(page));
  await test.step("open terminal", async () => {
    await page.goto(`/pods/${slug}`);
    await expect(page.locator(".term-state-connected")).toBeVisible({ timeout: 30_000 });
  });
}

/** Run a shell command in the pod (typed into the live terminal). */
async function run(page: Page, cmd: string) {
  await page.locator(".term").click({ timeout: 10_000 });
  await page.keyboard.type(cmd);
  await page.keyboard.press("Enter");
  // "42-DONE" appears only in the OUTPUT (the command line says "$((40+2))"), so the screen is
  // the cleared result, not the typed command that also contains the url/label text.
  await expect(row(page, "42-DONE")).toBeVisible();
}

/** Claude's sign-in box: the URL in rows of (cols-4), each indented 2 — hard line breaks. */
const printClaudeBox = (url: string) =>
  `clear; u='${url}'; w=$(( $(tput cols) - 4 )); printf '\\n  Browser did not open? Use the url below\\n\\n'; ` +
  `while [ -n "$u" ]; do printf '  %s\\n' "\${u:0:$w}"; u=\${u:$w}; done; printf '\\n  Paste code here >\\n'; echo "$((40+2))-DONE"`;

/** An OSC 8 link whose visible label is NOT the url. */
const printMarked = (url: string) =>
  `clear; printf '\\n\\e]8;;${url}\\e\\\\OPEN-MARKED-LINK\\e]8;;\\e\\\\\\n'; echo "$((40+2))-DONE"`;

const row = (page: Page, text: string) => page.locator(".xterm-rows > div", { hasText: text }).first();
/** A real finger tap at a point of `loc` (the touchscreen, not an element click — the xterm
 * screen layer covers the row divs, exactly as it does for a real finger). */
async function fingerTap(page: Page, loc: import("@playwright/test").Locator, x: number) {
  // WebKit can shift the page after the terminal takes focus; a stale box taps the top bar instead
  // (its Dashboard link navigates away). Tap only once the point is over the terminal and stable.
  let pt = { x: 0, y: 0 };
  await expect
    .poll(async () => {
      const b = (await loc.boundingBox())!;
      const next = { x: b.x + x, y: b.y + b.height / 2 };
      const stable = next.x === pt.x && next.y === pt.y;
      pt = next;
      const overTerm = await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest(".term"), pt);
      return stable && overTerm;
    })
    .toBe(true);
  await page.touchscreen.tap(pt.x, pt.y);
}
/** The screen row `offset` rows below the first row containing `text`. */
async function rowBelow(page: Page, text: string, offset: number) {
  const rows = page.locator(".xterm-rows > div");
  const idx = await rows.evaluateAll((els, t) => els.findIndex((e) => (e.textContent ?? "").includes(t)), text);
  expect(idx, `a row containing ${text}`).toBeGreaterThanOrEqual(0);
  return rows.nth(idx + offset);
}

test.describe("terminal links — desktop", () => {
  test("a click on an OSC 8 marked link opens its exact url", async ({ page }) => {
    await openTerminal(page);
    await run(page, printMarked(MARKED_URL));
    const label = row(page, "OPEN-MARKED-LINK");
    await expect(label).toBeVisible();
    const box = (await label.boundingBox())!;
    await page.mouse.move(box.x + 30, box.y + box.height / 2);
    await page.mouse.click(box.x + 30, box.y + box.height / 2);
    await expect.poll(() => opened(page)).toEqual([MARKED_URL]);
  });

  test("a click on the 3rd row of an indented, hard-wrapped url opens the FULL url", async ({ page }) => {
    await openTerminal(page);
    await run(page, printClaudeBox(CLAUDE_URL));
    await expect(row(page, "Paste code here")).toBeVisible();
    const third = await rowBelow(page, "claude.com/cai", 2);
    const box = (await third.boundingBox())!;
    await page.mouse.move(box.x + 60, box.y + box.height / 2);
    await page.mouse.click(box.x + 60, box.y + box.height / 2);
    await expect.poll(() => opened(page)).toEqual([CLAUDE_URL]);
  });
});

// Phones: a REAL touch context per engine — Chromium (Android) and WebKit (iPhone Safari's engine).
// WebKit can't be picked with test.use inside a group, so each test launches its engine itself.
for (const [name, engine, device] of [
  ["Android Chrome", "chromium", devices["Pixel 7"]],
  ["iPhone Safari (WebKit)", "webkit", devices["iPhone 13"]],
] as const) {
  test.describe(`terminal links — ${name}`, () => {
    const { defaultBrowserType: _ignored, ...ctxOpts } = device;
    const phone = async (playwright: import("@playwright/test").PlaywrightWorkerArgs["playwright"], baseURL?: string) => {
      const browser = await playwright[engine].launch();
      const page = await (await browser.newContext({ ...ctxOpts, baseURL })).newPage();
      return { page, close: () => browser.close() };
    };

    test("ONE tap on the 3rd row of Claude's indented sign-in url opens the FULL url, once", async ({ playwright, baseURL }) => {
      const { page, close } = await phone(playwright, baseURL);
      try {
        await openTerminal(page);
        await run(page, printClaudeBox(CLAUDE_URL));
        await expect(row(page, "Paste code here")).toBeVisible();
        await fingerTap(page, await rowBelow(page, "claude.com/cai", 2), 60);
        await expect.poll(() => opened(page)).toEqual([CLAUDE_URL]);
        await page.waitForTimeout(500); // the emulated mouse click must not open it a second time
        expect(await opened(page)).toEqual([CLAUDE_URL]);
      } finally {
        await page.screenshot({ path: test.info().outputPath("last-screen.png") }).catch(() => undefined);
        await close();
      }
    });

    test("ONE tap on an OSC 8 marked link opens its exact url", async ({ playwright, baseURL }) => {
      const { page, close } = await phone(playwright, baseURL);
      try {
        await openTerminal(page);
        await run(page, printMarked(MARKED_URL));
        await fingerTap(page, row(page, "OPEN-MARKED-LINK"), 30);
        await expect.poll(() => opened(page)).toEqual([MARKED_URL]);
        expect(await opened(page)).toHaveLength(1);
      } finally {
        await page.screenshot({ path: test.info().outputPath("last-screen.png") }).catch(() => undefined);
        await close();
      }
    });
  });
}
