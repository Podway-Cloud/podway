import { test, expect, type Page } from "@playwright/test";
import { login, launchPod, scriptPodSecretRequests, waitForPodReady, waitForHydrated } from "./helpers";

/** Dismiss the once-per-pod connect walkthrough if it's overlaying the panel. */
async function dismissWalkthrough(page: Page): Promise<void> {
  const tour = page.getByTestId("connect-walkthrough");
  if (await tour.isVisible({ timeout: 8000 }).catch(() => false)) {
    await tour.getByRole("button", { name: /^skip$/i }).click();
    await expect(tour).toBeHidden();
  }
}

/**
 * The Secrets tab beyond the `.env`-paste path: setting/replacing a single value,
 * Clear vs Delete, the required badge, and the agent-requested-secret callout.
 */
test.describe("secrets tab", () => {
  test("add an arbitrary variable, then delete it", async ({ page }) => {
    test.setTimeout(90_000);
    await login(page, "approved");
    const slug = await launchPod(page);
    await waitForPodReady(page, slug); // a pod still in setup shows the wizard, not the tabs (flaked CI 2026-10-08)
    await page.goto(`/dashboard/pods/${slug}?tab=secrets`);
    await dismissWalkthrough(page);
    await expect(page.getByRole("heading", { name: "Secrets" })).toBeVisible();

    await page.getByPlaceholder("Name").fill("FOO_TEST");
    const valueBox = page.getByPlaceholder(/Enter value/i);
    await valueBox.fill("alpha");
    // Not a password field — type="password" (owner 2026-11-16) and -webkit-text-security (iOS "Use Strong
    // Password?", 11-22) each made browsers and Bitwarden offer to save/generate one. Masked by a dots font.
    await expect(valueBox).toHaveAttribute("type", "text");
    await expect(valueBox).toHaveAttribute("data-bwignore", "true");
    const look = () =>
      valueBox.evaluate(async (el) => {
        await document.fonts.ready;
        const cs = getComputedStyle(el);
        const loaded = [...document.fonts].some((f) => f.family.replace(/"/g, "") === "text-security-disc" && f.status === "loaded");
        return { font: cs.fontFamily.replace(/"/g, ""), wts: cs.getPropertyValue("-webkit-text-security") || "none", loaded };
      });
    expect(await look()).toEqual({ font: "text-security-disc", wts: "none", loaded: true });
    // The eye shows it in the normal font.
    await page.getByRole("button", { name: /show value/i }).click();
    expect((await look()).font).not.toContain("text-security");
    await page.getByRole("button", { name: /hide value/i }).click();
    expect((await look()).font).toBe("text-security-disc");
    await page.getByRole("button", { name: /^Add$/ }).click();

    // Adding an arbitrary var reloads the list — the row is the signal (no notice).
    await expect(page.getByText("FOO_TEST", { exact: true })).toBeVisible({ timeout: 20_000 });

    // An arbitrary (undeclared) var offers Delete, not Clear.
    const row = page.locator("li", { hasText: "FOO_TEST" });
    // Delete/Clear live under the row's "…" menu, at the bottom (owner, 2026-10-29).
    await row.getByRole("button", { name: "More actions for FOO_TEST" }).click();
    await page.getByRole("menuitem", { name: /^Delete$/ }).click();
    const deleteDialog = page.getByRole("alertdialog");
    await expect(deleteDialog.getByRole("heading", { name: "Delete FOO_TEST?" })).toBeVisible();
    await deleteDialog.getByRole("button", { name: /^Delete$/ }).click();
    await expect(page.getByText("FOO_TEST", { exact: true })).toHaveCount(0, { timeout: 20_000 });
  });

  // A deploy landed while the owner was half-way through a secret: switching apps to fetch the value
  // reloaded the stale tab and erased what they had pasted (owner, 2026-11-20 and again 11-22 — the
  // first fix compared value with defaultValue, which React keeps equal on a controlled input).
  test("a stale tab never reloads over a typed value; once cleared it does", async ({ page }) => {
    test.setTimeout(120_000);
    await login(page, "approved");
    const slug = await launchPod(page);
    await waitForPodReady(page, slug);
    await page.goto(`/dashboard/pods/${slug}?tab=secrets`);
    await dismissWalkthrough(page);
    await expect(page.getByRole("heading", { name: "Secrets" })).toBeVisible();

    const setVisibility = (state: "visible" | "hidden") =>
      page.evaluate((s) => {
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => s });
        document.dispatchEvent(new Event("visibilitychange"));
      }, state);
    // "A new deploy landed": the server reports another build id than the page's.
    await page.route("**/api/version", (r) => r.fulfill({ json: { id: "a-newer-deploy" } }));
    await page.evaluate(() => ((window as unknown as { __keep?: number }).__keep = 1));

    const valueBox = page.getByPlaceholder(/Enter value/i);
    await valueBox.fill("half-pasted-secret");
    // Back on the tab: the version check runs and marks it stale.
    const checked = page.waitForRequest("**/api/version");
    await setVisibility("visible");
    await checked;
    await page.waitForTimeout(500);
    // Away to fetch the value: the typed field holds the reload.
    await setVisibility("hidden");
    await page.waitForTimeout(2000);
    expect(await page.evaluate(() => (window as unknown as { __keep?: number }).__keep), "page reloaded over a draft").toBe(1);
    await setVisibility("visible");
    await expect(valueBox).toHaveValue("half-pasted-secret");

    // Cleared, it holds nothing: the next switch-away reloads the stale tab.
    await valueBox.fill("");
    const reloaded = page.waitForEvent("load");
    await setVisibility("hidden");
    await reloaded;
    expect(await page.evaluate(() => (window as unknown as { __keep?: number }).__keep)).toBeUndefined();
  });

  test("the eye reveals a stored value in-place and re-masks it", async ({ page }) => {
    test.setTimeout(90_000);
    await login(page, "approved");
    const slug = await launchPod(page);
    await waitForPodReady(page, slug); // a pod still in setup shows the wizard, not the tabs (flaked CI 2026-10-08)
    await page.goto(`/dashboard/pods/${slug}?tab=secrets`);
    await dismissWalkthrough(page);
    await expect(page.getByRole("heading", { name: "Secrets" })).toBeVisible();

    // Store a value, then prove the owner can reveal it in the masked field.
    await page.getByPlaceholder("Name").fill("PEEK_TOKEN");
    await page.getByPlaceholder(/Enter value/i).fill("peekaboo-123");
    await page.getByRole("button", { name: /^Add$/ }).click();

    const row = page.locator("li", { hasText: "PEEK_TOKEN" });
    const field = row.getByLabel("PEEK_TOKEN value");
    // Masked by default — dots, never the value.
    await expect(field).toHaveValue(/•+/, { timeout: 20_000 });
    // Eye reveals the real value in the same field.
    await row.getByRole("button", { name: /show value/i }).click();
    await expect(field).toHaveValue("peekaboo-123", { timeout: 20_000 });
    // Eye again re-masks.
    await row.getByRole("button", { name: /hide value/i }).click();
    await expect(field).toHaveValue(/•+/);

    // Edit → empty editable input + Cancel returns to the masked field.
    await row.getByRole("button", { name: /^Edit$/ }).click();
    const editBox = row.getByPlaceholder(/New value/i);
    await expect(editBox).toBeEditable();
    await expect(editBox).toHaveValue("");
    await row.getByRole("button", { name: /^Cancel$/ }).click();
    await expect(field).toHaveValue(/•+/);

    // Shown, THEN Edit → the field opens with the value, selected and visible; typing stays visible
    // (owner, 2026-10-04). The hidden case above stays empty + masked.
    await row.getByRole("button", { name: /show value/i }).click();
    await expect(field).toHaveValue("peekaboo-123", { timeout: 20_000 });
    await row.getByRole("button", { name: /^Edit$/ }).click();
    const shownEdit = row.getByPlaceholder(/New value/i);
    await expect(shownEdit).toHaveValue("peekaboo-123");
    await expect(shownEdit).toHaveAttribute("type", "text");
    expect(await shownEdit.evaluate((el: HTMLInputElement) => el.selectionEnd! - el.selectionStart!)).toBe("peekaboo-123".length);
    await shownEdit.pressSequentially("typed-789");
    await expect(shownEdit).toHaveValue("typed-789"); // the selection was replaced
    await expect(shownEdit).toHaveAttribute("type", "text");
    await row.getByRole("button", { name: /^Cancel$/ }).click();
    await expect(field).toHaveValue(/•+/);
    // …and hidden again, Edit is empty + masked once more.
    await row.getByRole("button", { name: /^Edit$/ }).click();
    await expect(row.getByPlaceholder(/New value/i)).toHaveValue("");
    await expect(row.getByPlaceholder(/New value/i)).toHaveAttribute("data-secret-masked", "true");
    await row.getByRole("button", { name: /^Cancel$/ }).click();

    // Edit → type → Save replaces the value.
    await row.getByRole("button", { name: /^Edit$/ }).click();
    await row.getByPlaceholder(/New value/i).fill("rotated-456");
    await row.getByRole("button", { name: /^Save$/ }).click();
    await expect(row.getByRole("button", { name: /show value/i })).toBeVisible({ timeout: 20_000 });
    await row.getByRole("button", { name: /show value/i }).click();
    await expect(row.getByLabel("PEEK_TOKEN value")).toHaveValue("rotated-456", { timeout: 20_000 });
  });

  test("a declared secret shows a masked field; Clear returns it to required", async ({ page }) => {
    test.setTimeout(90_000);
    await login(page, "approved");
    // doc-qa declares a required secret; launchPod fills it, so it arrives SET.
    const slug = await launchPod(page, "doc-qa");
    await page.goto(`/dashboard/pods/${slug}?tab=secrets`);
    await dismissWalkthrough(page);

    const row = page.getByRole("listitem").filter({
      has: page.getByText("ANTHROPIC_API_KEY", { exact: true }),
    });
    // First assertion after the tab loads — its siblings below use 20s, but this one had the
    // 5s default and occasionally lost the race on a loaded sequential run (flaky, passed on
    // retry). Match the others; the page render is the slow part, not a defect.
    await expect(row).toBeVisible({ timeout: 20_000 });
    // A set secret shows the masked field + eye (no "set" pill).
    await expect(row.getByRole("button", { name: /show value/i })).toBeVisible();
    await expect(row.getByText(/^set$/i)).toHaveCount(0);

    // Clear a DECLARED secret (Clear, not Delete) → its value-entry form returns.
    await row.getByRole("button", { name: "More actions for ANTHROPIC_API_KEY" }).click();
    await page.getByRole("menuitem", { name: /^Clear$/ }).click();
    const clearDialog = page.getByRole("alertdialog");
    await expect(
      clearDialog.getByRole("heading", { name: "Clear ANTHROPIC_API_KEY?" }),
    ).toBeVisible();
    await clearDialog.getByRole("button", { name: /^Clear$/ }).click();
    await expect(row.getByPlaceholder(/Enter value/i)).toBeVisible({ timeout: 20_000 });

    // Re-set it → back to a masked field.
    await row.getByPlaceholder(/Enter value/i).fill("sk-e2e-value");
    await row.getByRole("button", { name: /^Save$/ }).click();
    await expect(row.getByRole("button", { name: /show value/i })).toBeVisible({ timeout: 20_000 });
  });

  test("agent-requested secrets are surfaced as a callout", async ({ page }) => {
    test.setTimeout(90_000);
    await login(page, "approved");
    const slug = await launchPod(page);
    await scriptPodSecretRequests(slug, [
      { key: "STRIPE_KEY", description: "to charge test cards", at: "2026-08-05T00:00:00Z" },
    ]);
    await page.goto(`/dashboard/pods/${slug}?tab=secrets`);
    await dismissWalkthrough(page);

    await expect(page.getByText(/The agent is asking for these/i)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("STRIPE_KEY", { exact: true })).toBeVisible();
  });

  // Owner report 2026-11-23: after saving the requested secret, the Secrets tab's dot stayed (it was a
  // private 60s poll the panel's save never refreshed). It must clear at once, with no reload.
  test("saving a requested secret clears the tab dot at once, no reload", async ({ page }) => {
    test.setTimeout(90_000);
    await login(page, "approved");
    const slug = await launchPod(page);
    await waitForPodReady(page, slug);
    await scriptPodSecretRequests(slug, [
      { key: "DOT_TOKEN", description: "to test the dot", at: "2026-11-23T00:00:00Z" },
    ]);
    await page.goto(`/dashboard/pods/${slug}?tab=secrets`);
    await dismissWalkthrough(page);
    const dot = page.getByRole("status", { name: "1 secret requested" });
    await expect(dot).toBeVisible({ timeout: 20_000 });

    const callout = page.locator("li").filter({ has: page.getByText("DOT_TOKEN", { exact: true }) });
    await callout.getByPlaceholder(/Enter value/i).fill("dot-value");
    await callout.getByRole("button", { name: /^Save$/ }).click();
    // Well under the old 60s poll: only an immediate refresh passes.
    await expect(dot).toHaveCount(0, { timeout: 10_000 });
  });

  // An ask for a key the env ALREADY declares was filtered out of the panel AND the dot, so the agent's
  // request never showed (owner report: "half the time no request appears"). It must mark the declared row.
  test("a request for a declared key marks that row and lights the dot", async ({ page }) => {
    test.setTimeout(90_000);
    await login(page, "approved");
    const slug = await launchPod(page, "doc-qa"); // declares ANTHROPIC_API_KEY (arrives set)
    await waitForPodReady(page, slug);
    await scriptPodSecretRequests(slug, [
      { key: "ANTHROPIC_API_KEY", description: "the old key was revoked", at: "2026-11-23T00:00:00Z" },
    ]);
    await page.goto(`/dashboard/pods/${slug}?tab=secrets`);
    await dismissWalkthrough(page);
    const row = page.getByRole("listitem").filter({ has: page.getByText("ANTHROPIC_API_KEY", { exact: true }) });
    await expect(row).toBeVisible({ timeout: 20_000 });

    // Clear it so it is declared-but-unset (a set key's request is already satisfied on the pod).
    await row.getByRole("button", { name: "More actions for ANTHROPIC_API_KEY" }).click();
    await page.getByRole("menuitem", { name: /^Clear$/ }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: /^Clear$/ }).click();

    await expect(row.getByText(/The agent is asking for this/)).toBeVisible({ timeout: 20_000 });
    await expect(row.getByText(/the old key was revoked/)).toBeVisible();
    await expect(page.getByText(/The agent is asking for these/i)).toHaveCount(0); // not duplicated in the callout
    const dot = page.getByRole("status", { name: "1 secret requested" });
    await expect(dot).toBeVisible();

    await row.getByPlaceholder(/Enter value/i).fill("sk-new");
    await row.getByRole("button", { name: /^Save$/ }).click();
    await expect(row.getByText(/The agent is asking for this/)).toHaveCount(0, { timeout: 10_000 });
    await expect(dot).toHaveCount(0);
  });

  // Move-my-project: a JSON export pasted into the Add box, or a .json file chosen, fills the SAME review
  // rows as a .env paste — never auto-saved.
  test("a JSON paste and a file import stage review rows", async ({ page }) => {
    test.setTimeout(90_000);
    await login(page, "approved");
    const slug = await launchPod(page);
    await waitForPodReady(page, slug);
    await page.goto(`/dashboard/pods/${slug}?tab=secrets`);
    await dismissWalkthrough(page);

    // A Vercel-API-style JSON array pasted into the Name box → review rows, not saved. A synthetic paste
    // is never replayed, so dispatch it only once React has hydrated the box (CI flake x4, 2026-11-10..17).
    await waitForHydrated(page.getByPlaceholder("Name"));
    await page.getByPlaceholder("Name").evaluate((el, text) => {
      const dt = new DataTransfer();
      dt.setData("text", text);
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    }, JSON.stringify([{ key: "DATABASE_URL", value: "postgres://x" }, { name: "NEXTAUTH_URL", value: "https://p" }]));
    await expect(page.getByText(/Review 2 pasted variables/i)).toBeVisible({ timeout: 20_000 });

    // A chosen .json file feeds the SAME rows (merged).
    await page.getByTestId("secrets-file-input").setInputFiles({
      name: "heroku.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ RESEND_API_KEY: "re_1", PORT: 3000 })),
    });
    await expect(page.getByText(/Review 4 pasted variables/i)).toBeVisible();
  });

  // "…" → Share with pod…: the value is copied SERVER-side into another of the owner's pods. A pod that
  // already has the key is skipped by default and overwritten only with "Replace existing values".
  test("share a secret with another pod — skip vs replace an existing value", async ({ page }) => {
    test.setTimeout(150_000);
    await login(page, "approved");
    const tag = `${Date.now().toString(36)}${test.info().retry}`;
    const a = await launchPod(page, "nextjs-starter", { name: `share-a${tag}` });
    const b = await launchPod(page, "nextjs-starter", { name: `share-b${tag}` });
    await waitForPodReady(page, a);
    await waitForPodReady(page, b);

    const addSecret = async (slug: string, value: string) => {
      await page.goto(`/dashboard/pods/${slug}?tab=secrets`);
      await dismissWalkthrough(page);
      await page.getByPlaceholder("Name").fill("SHARED_TOKEN");
      await page.getByPlaceholder(/Enter value/i).fill(value);
      await page.getByRole("button", { name: /^Add$/ }).click();
      await expect(page.getByLabel("SHARED_TOKEN value")).toBeVisible({ timeout: 20_000 });
    };
    const valueOnB = async () => {
      await page.goto(`/dashboard/pods/${b}?tab=secrets`);
      await dismissWalkthrough(page);
      const row = page.locator("li", { hasText: "SHARED_TOKEN" });
      await row.getByRole("button", { name: /show value/i }).click({ timeout: 20_000 });
      return row.getByLabel("SHARED_TOKEN value");
    };
    const openShare = async () => {
      await page.goto(`/dashboard/pods/${a}?tab=secrets`);
      await dismissWalkthrough(page);
      await page.getByRole("button", { name: "More actions for SHARED_TOKEN" }).click({ timeout: 20_000 });
      // Share sits above a divider; Delete stays at the bottom.
      const items = page.getByRole("menuitem");
      await expect(items.first()).toHaveText(/Share with pod/);
      await expect(items.last()).toHaveText(/^Delete$/);
      await items.first().click();
      const dialog = page.getByRole("dialog", { name: /Share SHARED_TOKEN with another pod/ });
      await expect(dialog).toBeVisible();
      return { dialog, podB: dialog.getByRole("checkbox", { name: new RegExp(`share-b${tag}`) }) };
    };

    // 1) B doesn't have it → copied.
    await addSecret(a, "from-a-1");
    let { dialog, podB } = await openShare();
    await expect(dialog.getByRole("button", { name: /^Share$/ })).toBeDisabled();
    await podB.check();
    await dialog.getByRole("button", { name: "Share with 1 pod" }).click();
    await expect(page.getByText(/Shared SHARED_TOKEN with 1 pod\./)).toBeVisible({ timeout: 20_000 });
    await expect(await valueOnB()).toHaveValue("from-a-1", { timeout: 20_000 });

    // 2) A's value changes; B already has one → skipped by default (can't even be ticked)…
    const row = page.locator("li", { hasText: "SHARED_TOKEN" });
    await page.goto(`/dashboard/pods/${a}?tab=secrets`);
    await dismissWalkthrough(page);
    await row.getByRole("button", { name: /^Edit$/ }).click({ timeout: 20_000 });
    await row.getByPlaceholder(/New value/i).fill("from-a-2");
    await row.getByRole("button", { name: /^Save$/ }).click();
    // The edit field closes only after the server saved the value. "show value" can be visible earlier, and
    // navigating away mid-save shared the OLD value (CI flake on #559, 2026-10-29).
    await expect(row.getByPlaceholder(/New value/i)).toHaveCount(0, { timeout: 20_000 });
    await expect(row.getByRole("button", { name: /show value/i })).toBeVisible({ timeout: 20_000 });
    ({ dialog, podB } = await openShare());
    await expect(dialog.locator("li", { hasText: `share-b${tag}` })).toContainText("Already set · skipped");
    await expect(podB).toBeDisabled();
    // …and replaced only with "Replace existing values".
    await dialog.getByRole("switch", { name: "Replace existing values" }).click();
    await expect(dialog.locator("li", { hasText: `share-b${tag}` })).toContainText("Already set · will be replaced");
    await podB.check();
    await dialog.getByRole("button", { name: "Share with 1 pod" }).click();
    await expect(page.getByText(/Shared SHARED_TOKEN with 1 pod\./)).toBeVisible({ timeout: 20_000 });
    await expect(await valueOnB()).toHaveValue("from-a-2", { timeout: 20_000 });
  });
});
