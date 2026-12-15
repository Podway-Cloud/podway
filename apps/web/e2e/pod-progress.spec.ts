import { test, expect } from "@playwright/test";
import { login, launchPod, trackPageErrors } from "./helpers";

const SHOTS = process.env.PODWAY_UX_SHOTS ?? "/tmp/ux";

// honest-pod-progress: the progress screen renders the operation's step log — real states, plain
// reasons, durations — never a guess from one stage string. Driven through the dev harness, which
// renders the real PodUpdating with fixed step logs.
test.describe("honest pod progress screen", () => {
  test("a resize shows the skipped hand-off with its reason, the active step, and the OOM warning", async ({ page }) => {
    await page.goto("/dev-harness/progress?case=resize");
    const steps = page.getByTestId("operation-steps").locator("li");
    await expect(steps).toHaveText([/Hand off/, /Stop the pod/, /Resize the machine/, /Boot the pod/, /Wait for the agent/]);
    await expect(steps.nth(0)).toHaveAttribute("data-state", "skipped");
    await expect(steps.nth(0)).toContainText("Handoff skipped: the agent's window was not accepting input");
    await expect(steps.nth(1)).toHaveAttribute("data-state", "active");
    await expect(steps.nth(1)).toContainText("Taking longer than usual (usually 30 s, limit 90 s)");
    await expect(page.getByRole("note")).toContainText("ran out of memory 9 times today");
    await expect(page.getByText(/step 2 of 5/)).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.screenshot({ path: `${SHOTS}/progress-A-desktop.png`, fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: `${SHOTS}/progress-A-phone.png`, fullPage: true });
  });

  test("a quick update hands off first, then its own two steps, never 'new pod image'", async ({ page }) => {
    // Owner, 2026-11-11: every quick update runs the handoff first ("a little longer, but safer").
    await page.goto("/dev-harness/progress?case=quick");
    const steps = page.getByTestId("operation-steps").locator("li");
    await expect(steps).toHaveText([/Hand off/, /Download and switch the code/, /Check the agent/]);
    await expect(page.getByText(/new pod image/)).toHaveCount(0);
    await expect(page.getByText(/Your apps keep running/)).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/progress-quick.png`, fullPage: true });
  });

  test("an interrupted update names the step that ran past its limit", async ({ page }) => {
    await page.goto("/dev-harness/progress?case=interrupted");
    const boot = page.locator('li[data-step="boot"]');
    await expect(boot).toHaveAttribute("data-state", "failed");
    await expect(boot).toContainText("Took longer than its 240 s limit");
    await expect(page.locator('li[data-step="handoff"]')).toContainText("Handoff written");
    await page.screenshot({ path: `${SHOTS}/progress-interrupted.png`, fullPage: true });
  });

  test("the real cockpit's resize screen logs no errors (the dev overlay showed '1 Issue')", async ({ page }) => {
    const errors = trackPageErrors(page);
    await login(page, "approved");
    const slug = await launchPod(page);
    await page.goto(`/dashboard/pods/${slug}?tab=settings`);
    await page.getByRole("button", { name: "Change" }).click();
    await page.getByRole("button", { name: /Large/ }).first().click();
    await page.getByRole("button", { name: /^Resize to/ }).click();
    await expect(page.getByTestId("operation-steps")).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(4_000); // let a few progress polls land
    // A FRESH phone page loaded mid-operation (where the dev overlay showed "1 Issue").
    const phone = await page.context().newPage();
    const phoneErrors = trackPageErrors(phone, "phone ");
    await phone.setViewportSize({ width: 390, height: 844 });
    await phone.goto(page.url());
    await expect(phone.getByTestId("operation-steps")).toBeVisible();
    await phone.waitForTimeout(4_000);
    await phone.close();
    expect([...errors, ...phoneErrors], [...errors, ...phoneErrors].join("\n")).toEqual([]);
  });

  // Owner, 2026-11-04: "why is the progress card WHITE in podway theme?" The harness ran in the default
  // (light) theme. Set the theme the way the app stores it, and check the screen's parts USE the
  // theme's tokens (computed colours equal the token's computed colour), in both dark themes.
  for (const theme of ["podway", "dark"] as const) {
    test(`the resize progress screen uses the ${theme} theme's tokens`, async ({ page }) => {
      await page.addInitScript((t) => localStorage.setItem("podway-theme", t), theme);
      await login(page, "approved");
      const slug = await launchPod(page);
      await page.goto(`/dashboard/pods/${slug}?tab=settings`);
      await page.getByRole("button", { name: "Change" }).click();
      await page.getByRole("button", { name: /Large/ }).first().click();
      await page.getByRole("button", { name: /^Resize to/ }).click();
      const steps = page.getByTestId("operation-steps");
      await expect(steps).toBeVisible({ timeout: 30_000 });
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      const check = await page.evaluate(() => {
        const token = (v: string) => {
          const d = document.createElement("div");
          d.style.backgroundColor = `var(${v})`;
          document.body.append(d);
          const c = getComputedStyle(d).backgroundColor;
          d.remove();
          return c;
        };
        const list = document.querySelector('[data-testid="operation-steps"]')!;
        const card = list.closest('[class*="bg-card"]')!;
        const bar = document.querySelector('[data-testid="operation-bar"]')!;
        return {
          card: getComputedStyle(card).backgroundColor,
          cardToken: token("--card"),
          bar: getComputedStyle(bar).backgroundColor,
          borderToken: token("--border"),
          // What is actually painted behind the card: the first ancestor with a non-transparent background.
          // (body keeps the landing's --bg on purpose; the dashboard shell paints --background.)
          page: (() => {
            for (let el = card.parentElement; el; el = el.parentElement) {
              const c = getComputedStyle(el).backgroundColor;
              if (c !== "rgba(0, 0, 0, 0)" && c !== "transparent") return c;
            }
            return "none";
          })(),
          pageToken: token("--background"),
        };
      });
      expect(check.card).toBe(check.cardToken);
      expect(check.bar).toBe(check.borderToken);
      expect(check.page).toBe(check.pageToken);
      expect(check.card).not.toBe("rgb(250, 250, 250)"); // the light theme's card — what the owner saw
      await page.screenshot({ path: `${SHOTS}/progress-${theme}-desktop.png`, fullPage: true });
      const phone = await page.context().newPage();
      await phone.setViewportSize({ width: 390, height: 844 });
      await phone.goto(page.url());
      await expect(phone.getByTestId("operation-steps")).toBeVisible();
      await phone.screenshot({ path: `${SHOTS}/progress-${theme}-phone.png`, fullPage: true });
      // The warning note (OOM) only appears with real OOM events: check it in the harness, same theme.
      await phone.goto("/dev-harness/progress?case=resize");
      const note = phone.getByRole("note");
      await expect(note).toBeVisible();
      const noteColors = await note.evaluate((el) => {
        const d = document.createElement("div");
        d.style.color = "var(--warning)";
        document.body.append(d);
        const want = getComputedStyle(d).color;
        d.remove();
        return { got: getComputedStyle(el).color, want };
      });
      expect(noteColors.got).toBe(noteColors.want);
      await phone.screenshot({ path: `${SHOTS}/progress-${theme}-harness-phone.png`, fullPage: true });
      await phone.close();
    });
  }
});
