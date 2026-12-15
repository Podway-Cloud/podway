import { test, expect, devices, type Locator, type Page } from "@playwright/test";
import { login, launchPod, waitForPodReady, scriptPodGithub, connectGithubAccount, seedGithubConnection } from "./helpers";
import { USERS } from "./users";

// iPhone Safari keyboard fixes (owner, 2026-11-22). Chromium on an iPhone profile (touch, coarse pointer)
// — the pod has no WebKit. What this CANNOT prove: that a real iOS keyboard opens/stays open, or its real
// height. It proves the wiring: the tap focuses a proxy input in the gesture and focus hands off to Name;
// a non-gesture load doesn't fake a focus; the repo sheet follows window.visualViewport.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { defaultBrowserType, ...iphone } = devices["iPhone 13"];
test.use(iphone);

// Simulate the keyboard: iOS shrinks visualViewport, not innerHeight.
const KB_VISIBLE = 400;
async function simulateKeyboard(page: Page, h = KB_VISIBLE) {
  // ponytail: Chromium on an iPhone profile — no real keyboard; the stub is what the sheets react to.
  await page.evaluate((h) => {
    const vv = window.visualViewport!;
    Object.defineProperty(vv, "height", { configurable: true, get: () => h });
    Object.defineProperty(vv, "offsetTop", { configurable: true, get: () => 0 });
    vv.dispatchEvent(new Event("resize"));
  }, h);
}
/** Every sheet/dialog with an input (components/ui/dialog, alert-dialog): its bottom edge sits
 *  on the keyboard, and the input + the first thing under it are inside the visible area. */
async function expectAboveKeyboard(sheet: Locator, input: Locator, first: Locator) {
  await expect.poll(async () => { const b = (await sheet.boundingBox())!; return Math.round(b.y + b.height); }).toBeLessThanOrEqual(KB_VISIBLE);
  for (const el of [input, first]) {
    const b = (await el.boundingBox())!;
    expect(b.y).toBeGreaterThanOrEqual(0);
    expect(b.y + b.height).toBeLessThanOrEqual(KB_VISIBLE);
  }
}

test.describe("mobile keyboard", () => {
  test("tapping 'Your own project' hands the keyboard from a proxy input to Name", async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __focusLog: string[] };
      w.__focusLog = [];
      document.addEventListener("focusin", (e) => {
        const t = e.target as HTMLElement;
        w.__focusLog.push(t.hasAttribute("data-keyboard-proxy") ? "proxy" : t.id || t.tagName);
      }, true);
    });
    await login(page, "approved");
    await page.goto("/dashboard/create?all=1");
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
    await page.getByRole("link", { name: "Launch Your own project" }).tap();
    const name = page.getByLabel("Name");
    await expect(name).toBeFocused({ timeout: 30_000 });
    const log = await page.evaluate(() => (window as unknown as { __focusLog: string[] }).__focusLog);
    // The proxy took focus in the tap, then Name — nothing in between that would drop the keyboard.
    expect(log.slice(-2)).toEqual(["proxy", "pod-name"]);
    await expect(page.locator("[data-keyboard-proxy]")).toHaveCount(0); // cleaned up
  });

  test("a full page load on touch doesn't fake a focus (no ring without a keyboard)", async ({ page }) => {
    await login(page, "approved");
    await page.goto("/dashboard/pods/new?env=byo-project");
    const name = page.getByLabel("Name");
    await expect(name).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(500); // past the mount effect
    await expect(name).not.toBeFocused();
  });

  test("the repo sheet docks above a (simulated) keyboard and fits the visible height", async ({ page }) => {
    await login(page, "approved");
    await seedGithubConnection(USERS.approved.email);
    await page.goto("/dashboard/pods/new?env=byo-project");
    await page.locator("#github-repository-picker").click();
    const sheet = page.getByRole("dialog", { name: "Choose a repository" });
    await expect(sheet).toBeVisible();
    await simulateKeyboard(page);
    await expect
      .poll(() => sheet.evaluate((el) => Math.round(parseFloat(getComputedStyle(el).maxHeight))))
      .toBe(KB_VISIBLE - 8);
    await expectAboveKeyboard(sheet, sheet.getByLabel("Search repositories"), sheet.getByRole("radio").first());
  });

  // Every other sheet gets it from the dialog primitive — no per-screen wiring (owner, 2026-11-22: "all
  // bottom sheets with input"). Here: the GitHub page's repo sheet and a centred dialog (New channel).
  // The terminal's Paste box needs nothing: it renders inside .term-wrap, which pod-terminal already
  // sizes + translates to the visual viewport.
  test("GitHub page: the repo sheet stays above the keyboard; Clone becomes ONE 'Cloning…' button, same width", async ({ page }) => {
    test.setTimeout(150_000);
    await login(page, "approved");
    await connectGithubAccount(USERS.approved.email);
    const slug = await launchPod(page);
    await waitForPodReady(page, slug);
    await scriptPodGithub(slug, { gh: true, workEmpty: true });
    await page.goto(`/dashboard/pods/${slug}/github`);
    await page.getByRole("button", { name: /choose a repository/i }).tap({ timeout: 20_000 });
    const sheet = page.getByRole("dialog", { name: "Choose a repository" });
    const option = sheet.getByRole("radio", { name: /octocat\/hello-world/i });
    await expect(option).toBeVisible({ timeout: 20_000 });
    await simulateKeyboard(page);
    await expectAboveKeyboard(sheet, sheet.getByLabel("Search repositories"), sheet.getByRole("radio").first());
    await option.tap();
    await expect(sheet).toBeHidden();

    // Clone: hold the server action so the in-flight state is on screen long enough to measure.
    const clone = page.getByRole("button", { name: /clone to ~\/work/i });
    const before = (await clone.boundingBox())!;
    await page.route(`**/dashboard/pods/${slug}/github`, async (r) => {
      if (r.request().method() === "POST") await new Promise((res) => setTimeout(res, 3000));
      await r.fallback();
    });
    await clone.tap();
    const cloning = page.getByRole("button", { name: "Cloning…" });
    await expect(cloning).toBeVisible();
    await expect(cloning).toBeDisabled();
    await expect(page.getByRole("button", { name: /clon/i })).toHaveCount(1); // one button, not two
    await expect(page.getByText("Clone to ~/work")).toBeHidden();
    const after = (await cloning.boundingBox())!;
    // Same box: no width jump (the old label swap shrank it, and iOS left a ghost of the wider one).
    expect(Math.round(after.x)).toBe(Math.round(before.x));
    expect(Math.round(after.width)).toBe(Math.round(before.width));
    // Nothing else visible overlaps it.
    const overlaps = await page.evaluate((a) => {
      return [...document.querySelectorAll("button")].filter((b) => {
        const r = b.getBoundingClientRect();
        if (b.textContent?.includes("Cloning") || r.width === 0 || getComputedStyle(b).visibility === "hidden") return false;
        return r.left < a.x + a.width && r.right > a.x && r.top < a.y + a.height && r.bottom > a.y;
      }).map((b) => b.textContent);
    }, after);
    expect(overlaps).toEqual([]);
    await expect(page.getByText(/cloned octocat\/hello-world into ~\/work/i)).toBeVisible({ timeout: 30_000 });
  });

  test("a centred dialog with inputs (Agents chat → New channel) centres in the area above the keyboard", async ({ page }) => {
    await login(page, "approved");
    await page.goto("/dashboard/chat");
    await page.getByRole("button", { name: "New channel…" }).tap({ timeout: 20_000 });
    const dialog = page.getByRole("dialog", { name: "New channel" });
    await expect(dialog).toBeVisible();
    await simulateKeyboard(page);
    await expectAboveKeyboard(dialog, dialog.getByLabel("Name"), dialog.getByLabel("Goal"));
  });

  test("the full-screen 'Sign in to Claude' viewer fits above the keyboard, typing box included", async ({ page }) => {
    test.setTimeout(150_000);
    await page.routeWebSocket(/\/remote-signin/, () => {}); // never answers: the shell + typing box is enough here
    await login(page, "approved");
    await page.goto("/dashboard/create?remote_signin=1");
    await launchPod(page, "nextjs-starter", { name: "NO-SESSION keyboard viewer" });
    const viewer = page.getByRole("dialog", { name: "Sign in to Claude" });
    await expect(viewer).toBeVisible({ timeout: 30_000 });
    await simulateKeyboard(page);
    await expectAboveKeyboard(viewer, viewer.getByLabel("Type into the pod browser"), viewer.getByRole("heading", { name: "Sign in to Claude" }));
  });
});
