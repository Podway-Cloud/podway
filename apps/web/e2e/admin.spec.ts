import { test, expect } from "@playwright/test";
import { login, launchPod } from "./helpers";
import { USERS } from "./users";

test.describe("admin backoffice", () => {
  test("a non-admin is denied every backoffice route", async ({ page }) => {
    await login(page, "approved");
    for (const route of ["/admin", "/admin/fleet"]) {
      await page.goto(route);
      await expect(page).toHaveURL(/\/not-admin$/);
    }
    // It says WHICH account is signed in, so a wrong-account sign-in is obvious (owner, 2026-11-02).
    await expect(page.getByRole("heading", { name: "This account is not an admin" })).toBeVisible();
    await expect(page.getByText(USERS.approved.email)).toBeVisible();
  });

  test("signed out, /admin returns to /admin after sign-in (not the /dashboard default)", async ({ page }) => {
    await page.goto("/admin/users");
    await expect(page).toHaveURL(/\/signin\?next=%2Fadmin$|\/signin\?next=\/admin$/);
    await login(page, "admin");
    // The sign-in page honors ?next= for a signed-in visitor (the same path OAuth returns through).
    await page.reload();
    await expect(page).toHaveURL(/\/admin\/users$/);
  });

  test("the backoffice renders inside the shared sidebar with the admin menu", async ({ page }) => {
    await login(page, "admin");
    await page.goto("/admin");

    // The shared shell chrome is present, carrying the admin destinations.
    await expect(page.getByTestId("sidebar")).toBeVisible();
    const navLinks = page.getByTestId("nav-link");
    // /admin is the Users page now (no approval queue since 2026-11-02).
    await expect(page).toHaveURL(/\/admin\/users$/);
    await expect(navLinks.filter({ hasText: "Access requests" })).toHaveCount(0);
    // "Fleet" is not in the admin nav (it is Users / Pods /
    // Boxes / Images / Skills / Experiments). Assert one that exists.
    await expect(navLinks.filter({ hasText: "Boxes" })).toBeVisible();
    await expect(navLinks.filter({ hasText: "Back to app" })).toBeVisible();

    // Active state follows the route: Users here, Boxes after navigating.
    await expect(navLinks.filter({ hasText: "Users" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    // Navigate to a section that IS in the nav — the test's point is that the
    // active-item marker follows navigation and the index doesn't stay active by
    // prefix match, not which section it is.
    await navLinks.filter({ hasText: "Boxes" }).click();
    await expect(page).toHaveURL(/\/admin\/boxes$/);
    await expect(navLinks.filter({ hasText: "Boxes" })).toHaveAttribute("aria-current", "page");
    // The index route must not stay active by prefix match.
    await expect(navLinks.filter({ hasText: "Users" })).not.toHaveAttribute(
      "aria-current",
      "page",
    );

    // Back to app returns to the user dashboard.
    await navLinks.filter({ hasText: "Back to app" }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test("pods list on a phone: one card per pod, and a tap opens THAT pod", async ({ page }) => {
    // The old phone table scrolled sideways and once had one row's overlay link cover every row
    // (2026-07-29). The phone now shows cards (layout B), each ONE link to its own pod.
    await page.setViewportSize({ width: 390, height: 780 });
    await login(page, "admin");
    const slug = await launchPod(page, "nextjs-starter");
    await page.goto("/admin/pods");
    await expect(async () => {
      if (!page.url().endsWith("/admin/pods")) await page.goto("/admin/pods");
      // A card shows the pod's NAME; pick THIS pod's card by where it links.
      await page.getByTestId("pods-cards").locator(`a[href="/admin/pods/${slug}"]`).click();
      await expect(page).toHaveURL(new RegExp(`/admin/pods/${slug}$`), { timeout: 20_000 });
    }).toPass({ timeout: 75_000 });
  });

  test("the drill-in offers doctor and states each fact once", async ({ page }) => {
    await login(page, "admin");
    const slug = await launchPod(page);
    await page.goto(`/admin/pods/${slug}`);

    // Tabs: Overview, Health, Timeline, Usage, Settings — and one action bar.
    await expect(page.getByTestId("pod-tabs").getByRole("link")).toHaveText(["Overview", "Health", "Timeline", "Usage", "Settings"]);
    const bar = page.getByTestId("pod-action-bar");
    await expect(bar.getByRole("link", { name: "Run doctor" })).toBeVisible({ timeout: 20_000 });
    await bar.getByRole("button", { name: /More/ }).click();
    // Owner's order (2026-11-04), with "Delete pod…" — the owner's own word, not "Destroy".
    await expect(page.getByRole("menuitem")).toHaveText(["Restart agent", "Diagnostics", "Resize…", "Suspend", "Rollback…", "Delete pod…"]);
    await page.keyboard.press("Escape");
    await expect(page.getByText(/Destroy/)).toHaveCount(0);

    // ONE sign-in answer: the live agents (it used to say "Not signed in" next to a signed-in agent).
    const signin = page.locator("div", { has: page.getByText("Sign-in", { exact: true }) }).last();
    await expect(signin).not.toContainText("Not signed in");

    // The operator can ACT: Run doctor opens Health, where adminRunDoctor runs; invasive repair is
    // owner-only and never offered here.
    await bar.getByRole("link", { name: "Run doctor" }).click();
    await expect(page).toHaveURL(/tab=health/, { timeout: 20_000 });
    await expect(page.getByRole("button", { name: "Run doctor" })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("button", { name: /replaces files/i })).toHaveCount(0);

    // ONE Resources view (two once disagreed), on the Usage tab.
    await page.goto(`/admin/pods/${slug}?tab=usage`);
    await expect(page.getByTestId("pod-tabs")).toBeVisible();
    expect(await page.getByText("Resources", { exact: true }).count()).toBeLessThanOrEqual(1);
  });

  test("usage reads as a timeline with its window, for operator and owner alike", async ({ page }) => {
    await login(page, "admin");
    const slug = await launchPod(page);

    // Suspend, then resume — so there is a real awake→asleep→awake shape to draw
    // rather than one undivided bar.
    await page.goto(`/admin/pods/${slug}`);
    const more = page.getByTestId("pod-action-bar").getByRole("button", { name: /More/ });
    await more.click();
    await page.getByRole("menuitem", { name: "Suspend" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Suspend" }).click();
    await expect(page.getByText("Suspended", { exact: true }).first()).toBeVisible({ timeout: 20_000 });
    await more.click();
    await page.getByRole("menuitem", { name: "Resume" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Resume" }).click();
    await page.goto(`/admin/pods/${slug}?tab=usage`);

    // The window is stated at BOTH ends, with the span — "since Jul 3" left the reader
    // to guess whether it ran to now, and gave no sense of scale. The timeline labels
    // each end UNDER the bar (a deliberate two-ends layout, not an arrow) and states the
    // running span in the legend.
    await expect(page.getByTestId("lifecycle-window")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/running/).first()).toBeVisible();

    // The owner sees the same picture, not a one-line summary.
    await page.goto(`/dashboard/pods/${slug}?tab=stats`);
    // Renders after launch→suspend→resume completes AND usage is recomputed — heavier late
    // in a sequential suite. 20s occasionally lost; 40s covers it without masking a defect.
    await expect(page.getByText("Running history")).toBeVisible({ timeout: 40_000 });
  });

  test("diagnostics are offered instead of a terminal, and say what they collect", async ({ page }) => {
    await login(page, "admin");
    const slug = await launchPod(page);
    await page.goto(`/admin/pods/${slug}?tab=health`);

    // The operator's escalation past doctor is a bounded collection — never a shell
    // on someone else's pod. No terminal affordance may appear here.
    await expect(page.getByRole("button", { name: "Collect" })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("link", { name: /terminal/i })).toHaveCount(0);

    // The boundary is stated to the person clicking the button, not just in the
    // script: they are the one who should know what they are about to take.
    await expect(page.getByText(/Never file contents, secret values, or agent transcripts/)).toBeVisible();

    await page.getByRole("button", { name: "Collect" }).click();
    // Sections are NAMED and shown — an unlabelled dump would be indistinguishable
    // from a shell, which is what the whole argument rests on.
    await expect(page.getByText("disk-free", { exact: true })).toBeVisible({ timeout: 30_000 });
  });

  test("fetch memory is visible, re-checkable, and states its own boundary", async ({ page }) => {
    await login(page, "admin");
    await page.goto("/admin/fetch-memory");

    // The boundary belongs where an operator reads the table, not only in a design
    // doc — this is the surface that would make someone assume it holds URLs.
    await expect(page.getByText(/never URLs, never page content, never who asked/)).toBeVisible({
      timeout: 20_000,
    });

    // An empty fleet must say why it is empty rather than looking broken — and say
    // when rows WILL appear, so nobody concludes the feature is dead.
    await expect(page.getByText(/Nothing learned yet/)).toBeVisible();
    await expect(page.getByText(/next reconcile pass/)).toBeVisible();

    // And it is reachable from the admin nav, not just by typing the URL.
    await page.goto("/admin/pods");
    await expect(page.getByRole("link", { name: /Fetch memory/i })).toBeVisible();
  });
});