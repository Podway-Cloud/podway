import { test, expect } from "@playwright/test";
import { login, launchPod, openMoreOptions, seedGithubConnection } from "./helpers";
import { USERS } from "./users";

test.describe("launch wizard", () => {
  // create-wizard-v1: "Name it" is ONE screen — name, the env's own inputs (here a required secret),
  // a closed "More options", and "Create my pod". No Next/Back, no Review step.
  test("Name it: one screen, the required secret gates Create, then launches", async ({ page }, testInfo) => {
    // A retry (or --repeat-each) runs as the same user, so it must not find an earlier attempt's pod by name: a CI retry after
    // a dropped page load failed on "e2e Chef resolved to 2 elements" (2026-10-29).
    const podName = `e2e Chef ${testInfo.retry}-${Date.now().toString(36)}`;
    // Creating a pod (real in-process pod-agent/gateway stack) compiles several routes in dev mode and
    // boots an agent — slow on a constrained pod. Give it generous room beyond the 30s default.
    test.setTimeout(180_000);
    await login(page, "approved");

    await page.goto("/dashboard/pods/new?env=doc-qa");
    await expect(page.getByRole("heading", { name: /new pod — ask your docs/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /^(next|back)$/i })).toHaveCount(0);
    await expect(page.getByText("More options", { exact: true })).toBeVisible();

    const launch = page.getByRole("button", { name: /^create my pod$/i });
    await page.getByLabel("Name").fill(podName);
    await expect(launch).toBeDisabled(); // doc-qa's ANTHROPIC_API_KEY is required
    await page.locator('input[data-secret-masked]').first().fill("sk-e2e-placeholder");
    await expect(launch).toBeEnabled();
    await launch.click();

    // Once the pod exists we land on its durable setup page (slug in the URL).
    await page.waitForURL(
      (u) => /^\/dashboard\/pods\/[^/]+$/.test(u.pathname) && !u.pathname.endsWith("/new"),
      { timeout: 120_000 },
    );
    await expect(page.locator("[data-testid=cockpit-name]")).toBeVisible();

    // The launched pod carries the name we set (shown on the dashboard cards).
    await page.goto("/dashboard");
    await expect(page.getByText(podName)).toBeVisible({ timeout: 15_000 });
  });

  // GA funnel (2026-10-19): a successful create sends `pod_created`. Real GA is production-only, so a stub
  // gtag installed before the page loads records the calls.
  test("a created pod sends the pod_created event", async ({ page }) => {
    test.setTimeout(180_000);
    await page.addInitScript(() => {
      const w = window as unknown as { __gtag: unknown[][]; gtag: (...a: unknown[]) => void };
      w.__gtag = [];
      w.gtag = (...a: unknown[]) => void w.__gtag.push(a);
    });
    await login(page, "approved");
    await launchPod(page, "nextjs-starter", { name: "e2e ga event" });
    const calls = await page.evaluate(() => (window as unknown as { __gtag: unknown[][] }).__gtag);
    expect(calls).toContainEqual(["event", "pod_created", { environment: "nextjs-starter" }]);
  });

  test("the Name it screen survives a reload — fields restore", async ({ page }) => {
    test.setTimeout(60_000);
    await login(page, "approved");

    await page.goto("/dashboard/pods/new?env=doc-qa");
    await page.getByLabel("Name").fill("e2e Chef");
    await page.locator('input[data-secret-masked]').first().fill("sk-e2e-placeholder");

    await page.reload();
    await expect(page.getByLabel("Name")).toHaveValue("e2e Chef");
    await expect(page.getByRole("button", { name: /^create my pod$/i })).toBeEnabled();
  });

  test("a ?size= link beats an older draft in the same tab; a later reload keeps the draft", async ({ page }) => {
    await login(page, "approved");
    const pressed = (label: string) => page.getByRole("button", { name: new RegExp(`\\b${label}\\b`) });

    // An earlier visit in this tab picked XL (saved as the session draft).
    await page.goto("/dashboard/pods/new?env=nextjs-starter");
    await page.getByLabel("Name").fill("e2e size draft");
    await openMoreOptions(page);
    await pressed("XL").click();
    await expect(pressed("XL")).toHaveAttribute("aria-pressed", "true");

    // A landing deep link asks for Small: the explicit choice in the URL wins over the stale draft.
    await page.goto("/dashboard/pods/new?env=nextjs-starter&size=s");
    await openMoreOptions(page);
    await expect(pressed("Small")).toHaveAttribute("aria-pressed", "true");

    // Without ?size (a plain reload), the draft still restores.
    await page.goto("/dashboard/pods/new?env=nextjs-starter");
    await openMoreOptions(page);
    await expect(pressed("Small")).toHaveAttribute("aria-pressed", "true");
  });

  test("the connected repository: search + pick a repo under the name; the repo is optional (mobile)", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await login(page, "approved");
    await seedGithubConnection(USERS.approved.email);

    await page.goto("/dashboard/pods/new?env=byo-project");
    await page.getByLabel("Name").fill("e2e BYO");

    // Exactly one Repository label (the field renders its own; launch-configure no longer duplicates
    // it). The visible text is "Repository *" with an sr-only " required", so target it by id.
    const repoLabel = page.locator("#github-repository-label");
    await expect(repoLabel).toHaveCount(1);
    await expect(repoLabel).toContainText("Repository");
    // Optional since 2026-10-24: a Create locked behind "connect GitHub + pick a repo" lost an
    // outreach visitor in 5 seconds. Create works before a repo is picked.
    await expect(repoLabel).toContainText("(optional)");
    await expect(page.getByLabel("GitHub connected as @octocat")).toBeVisible();
    const create = page.getByRole("button", { name: /^create my pod$/i });
    await expect(create).toBeEnabled();
    // One field + sheet: the field opens a single-select list; picking a repo closes the sheet and
    // the field shows it.
    const field = page.locator("#github-repository-picker");
    await expect(field).toContainText("Choose a repository");
    await field.click();
    const sheet = page.getByRole("dialog", { name: "Choose a repository" });
    await expect(sheet).toBeVisible();
    const radios = sheet.getByRole("radio");
    await expect(radios.first()).toHaveAccessibleName(/octocat\/hello-world/); // newest first
    await sheet.getByRole("radio", { name: /octocat\/secret-lab/ }).click();
    await expect(sheet).toBeHidden();
    await expect(field).toContainText("octocat/secret-lab");
    await expect(create).toBeEnabled();
    // The ORDER never changes on pick: reopen → the newest repo is still first, the pick is checked
    // in place (the old picker floated the pick to the top, which read as the list reshuffling).
    await field.click();
    await expect(radios.first()).toHaveAccessibleName(/octocat\/hello-world/);
    await expect(sheet.getByRole("radio", { name: /octocat\/secret-lab/ })).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    // Optional repo → the field can be cleared back to empty.
    await page.getByRole("button", { name: "Clear repository" }).click();
    await expect(field).toContainText("Choose a repository");
    await expect(page.getByRole("button", { name: "Clear repository" })).toHaveCount(0);
    await expect(create).toBeEnabled();
    await expect(page.getByText("Your repository", { exact: false })).toHaveCount(0);
    await expect(page.getByText("The repo to work on", { exact: false })).toHaveCount(0);
    if (process.env.VISUAL_OUT) {
      await page.screenshot({ path: `${process.env.VISUAL_OUT}/byo-repository-mobile.png`, fullPage: true });
    }
  });

  test("a BYO pod can be created WITHOUT connecting GitHub (repo added later)", async ({ page }) => {
    await login(page, "approved");
    await page.goto("/dashboard/pods/new?env=byo-project");
    await page.getByLabel("Name").fill("e2e BYO no repo");
    await expect(page.locator("#github-repository-label")).toContainText("(optional)");
    await page.getByRole("button", { name: /^create my pod$/i }).click();
    await expect(page).toHaveURL(/\/dashboard\/pods\/[a-z]+-[a-z]+-[0-9a-f]{4}/, { timeout: 30_000 });
  });

  test("a failed GitHub status request offers a retry, not 'isn't configured', and Create still works", async ({ page }) => {
    await login(page, "approved");
    // githubAccountStatus is a server action: fail every action POST while the field loads.
    const fail = (route: import("@playwright/test").Route) =>
      route.request().method() === "POST" && route.request().headers()["next-action"] ? route.abort() : route.fallback();
    await page.route("**/dashboard/pods/new**", fail);
    await page.goto("/dashboard/pods/new?env=byo-project");
    await expect(page.getByText(/couldn.t load your repositories/i)).toBeVisible();
    await expect(page.getByText(/isn.t configured/i)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
    await page.unroute("**/dashboard/pods/new**", fail);
    // The repo is optional: Create goes ahead with the field still in its failed state.
    await page.getByLabel("Name").fill("e2e BYO flaky github");
    await page.getByRole("button", { name: /^create my pod$/i }).click();
    await expect(page).toHaveURL(/\/dashboard\/pods\/[a-z]+-[a-z]+-[0-9a-f]{4}/, { timeout: 30_000 });
  });

  test("Try again on a failed GitHub status request recovers the field", async ({ page }) => {
    await login(page, "approved");
    const fail = (route: import("@playwright/test").Route) =>
      route.request().method() === "POST" && route.request().headers()["next-action"] ? route.abort() : route.fallback();
    await page.route("**/dashboard/pods/new**", fail);
    await page.goto("/dashboard/pods/new?env=byo-project");
    await expect(page.getByText(/couldn.t load your repositories/i)).toBeVisible();
    await page.unroute("**/dashboard/pods/new**", fail);
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByText(/couldn.t load your repositories/i)).toHaveCount(0);
    await expect(page.locator("#github-repository-label")).toContainText("(optional)");
  });

  test("wizard without an env redirects to the create-a-pod gallery", async ({ page }) => {
    await login(page, "approved");
    await page.goto("/dashboard/pods/new");
    await expect(page).toHaveURL(/\/dashboard\/create/);
  });
});
