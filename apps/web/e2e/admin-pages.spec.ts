import { test, expect } from "@playwright/test";
import { login, launchPod, seedReport, scriptPodUsage, seedRelayConnection } from "./helpers";

/**
 * The admin backoffice sub-pages. Each is read-mostly, and none had e2e coverage —
 * so this asserts each renders for an admin, states its boundary where it has one, and
 * exposes its key controls. Denial for non-admins is covered in admin.spec.ts /
 * access.spec.ts; here we prove the pages themselves work.
 */
test.describe("admin backoffice pages", () => {
  test("Users console lists users, with no approval controls, and the free-pod offer counts", async ({ page, browser }) => {
    // Seed a non-admin so there is a row to see, independent of run order.
    const ctx = await browser.newContext();
    await login(await ctx.newPage(), "approved");
    await ctx.close();

    await login(page, "admin");
    await page.goto("/admin/users");
    await expect(page.getByRole("heading", { name: "Users" })).toBeVisible();
    await expect(page.getByText("approved@podway.test")).toBeVisible();
    // Sign-up is open (2026-11-02): no approve/revoke anywhere.
    await expect(page.getByRole("button", { name: /^(Revoke|Approve|Later)$/ })).toHaveCount(0);
    // The offer counts moved to Funnel (owner, 2026-11-04); the Users page keeps 6 columns.
    await expect(page.getByText(/Free-pod offers claimed/)).toHaveCount(0);
    await page.goto("/admin/funnel");
    await expect(page.getByRole("heading", { name: "Free-pod offers claimed" })).toBeVisible();
  });

  test("users: sortable headers (aria-sort), filter chips and search all live in the URL", async ({ page, browser }) => {
    const ctx = await browser.newContext();
    await login(await ctx.newPage(), "approved");
    await ctx.close();
    await login(page, "admin");
    await page.goto("/admin/users");
    const table = page.getByTestId("users-table");
    // Default: newest registered first, and ONLY that header carries aria-sort.
    await expect(table.locator("th[aria-sort]")).toHaveCount(1);
    await expect(table.locator('th[aria-sort="descending"]')).toContainText(/Registered/i);
    await table.getByRole("button", { name: /^User/ }).click();
    await expect(page).toHaveURL(/sort=user&dir=asc/, { timeout: 20_000 });
    await expect(table.locator('th[aria-sort="ascending"]')).toContainText(/User/i);
    await page.getByRole("link", { name: /^No Claude yet \d+$/ }).click();
    await expect(page).toHaveURL(/f=noClaude/);
    await page.goto("/admin/users?q=approved%40podway");
    await expect(table.getByText("approved@podway.test")).toBeVisible();
    await expect(table.getByText("admin@podway.test")).toHaveCount(0);
  });

  test("users: the WHOLE row opens the user (a tap on the Pods cell works), and the phone shows cards", async ({ page, browser }) => {
    const ctx = await browser.newContext();
    await login(await ctx.newPage(), "approved");
    await ctx.close();
    await login(page, "admin");
    await page.goto("/admin/users?q=approved%40podway");
    const row = page.getByTestId("users-table").locator("tbody tr").first();
    await row.locator("td").nth(4).click(); // the Pods count, not the name
    await expect(page).toHaveURL(/\/admin\/users\/[^/?]+$/, { timeout: 20_000 });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/admin/users?q=approved%40podway");
    await expect(page.getByTestId("users-table")).toBeHidden();
    await expect(page.getByRole("combobox", { name: "Sort by" })).toBeVisible();
    await page.getByTestId("users-cards").getByRole("link").first().click();
    await expect(page).toHaveURL(/\/admin\/users\/[^/?]+$/, { timeout: 20_000 });
  });

  test("a user row opens that user's page: ref, free pod, and their pods table", async ({ page, browser }) => {
    // The approved user claims a partner offer through its link and launches a pod.
    const ctx = await browser.newContext();
    const up = await ctx.newPage();
    await login(up, "approved");
    await up.goto("/start?ref=noted-jeremy");
    await launchPod(up);
    await ctx.close();

    await login(page, "admin");
    await page.goto("/admin/users");
    // Free pod / ref moved to the user page (Users list = 6 columns).
    await expect(page.getByRole("columnheader", { name: "Free pod" })).toHaveCount(0);
    await page.getByRole("link", { name: /approved@podway\.test/ }).first().click();
    await expect(page).toHaveURL(/\/admin\/users\/[^/]+$/);
    await expect(page.getByText("Came from (ref)")).toBeVisible();
    await expect(page.getByText("Free pod · Noted.lol partner", { exact: false })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Pods" })).toBeVisible();
    await expect(page.getByRole("link", { name: /e2e-pod/ }).first()).toBeVisible(); // the shared pods table
    // Add credit sits on the user page (the same control as /admin/billing/[id]).
    await expect(page.getByRole("heading", { name: "Add credit" })).toBeVisible();
    await expect(page.getByRole("spinbutton", { name: "Credit amount in dollars" })).toBeVisible();
    await page.screenshot({ path: "test-results/admin-user-page.png", fullPage: true });
    await page.goto("/admin/users");
    await page.screenshot({ path: "test-results/admin-users.png", fullPage: true });
  });

  test("Funnel page shows the sign-up funnel by ref, with window filters", async ({ page, browser }) => {
    // A non-admin sign-up so the window is not empty (admins are excluded from the funnel).
    const ctx = await browser.newContext();
    await login(await ctx.newPage(), "approved");
    await ctx.close();
    await login(page, "admin");
    await page.goto("/admin/funnel?days=90");
    await expect(page.getByRole("heading", { name: "Sign-up funnel" })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Created a pod" })).toBeVisible();
    await expect(page.getByRole("cell", { name: "All", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "7 days" })).toHaveAttribute("href", "/admin/funnel?days=7");
  });

  test("Revenue page shows paid revenue by app AND by sign-up ref, with the 30% share", async ({ page }) => {
    await login(page, "admin");
    await page.goto("/admin/revenue?month=2026-10");
    await expect(page.getByRole("heading", { name: "Revenue", exact: true })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "App", exact: true })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Sign-up ref" })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "30% share" })).toHaveCount(2);
    await expect(page.getByRole("link", { name: /2026-09/ })).toHaveAttribute("href", "/admin/revenue?month=2026-09");
  });

  test("Incidents page renders its fleet view", async ({ page }) => {
    await login(page, "admin");
    await page.goto("/admin/incidents");
    await expect(page.getByRole("heading", { name: "Incidents" })).toBeVisible();
  });

  test("Boxes shows host vitals and the pod-fit visualisation", async ({ page }) => {
    await login(page, "admin");
    await page.goto("/admin/boxes");
    // Capacity in GB (no slots): free RAM, RAM sold, the projection, and a pods table that links each
    // pod to its admin page.
    await expect(page.getByText("Free RAM")).toBeVisible();
    await expect(page.getByText("Sold", { exact: true })).toBeVisible();
    await expect(page.getByText(/slot/i)).toHaveCount(0);
    await expect(page.getByRole("link", { name: "saas-app-1" })).toHaveAttribute("href", "/admin/pods/saas-app-1");
    await expect(page.getByRole("cell", { name: "8.8 / 16 GB" })).toBeVisible(); // XL at 55%
  });

  test("Bug reports: triage a report without touching the database", async ({ page }) => {
    await seedReport("e2efp000000000000000001", "podway msg send accepted a too-long message", "cli", 3);
    await login(page, "admin");
    await page.goto("/admin/reports");
    const row = page.locator("li", { hasText: "podway msg send accepted a too-long message" });
    await expect(row).toContainText("×3");
    await expect(row).toContainText("open");
    await row.getByRole("button", { name: /^Mark fixed$/ }).click();
    await expect(row.getByRole("button", { name: /^Reopen$/ })).toBeVisible({ timeout: 15_000 });
    await expect(row).toContainText("fixed");
    await row.getByRole("button", { name: /^Reopen$/ }).click();
    await expect(row.getByRole("button", { name: /^Mark fixed$/ })).toBeVisible({ timeout: 15_000 });
  });

  test("Images shows the pod-base image history", async ({ page }) => {
    await login(page, "admin");
    await page.goto("/admin/images");
    await expect(page.getByText("Pod-base images")).toBeVisible();
  });

  test("Skills registry renders", async ({ page }) => {
    await login(page, "admin");
    await page.goto("/admin/skills");
    await expect(page.getByRole("heading", { name: "Skills" }).first()).toBeVisible();
  });

  test("Relay fleet view renders its summary and empty state", async ({ page }) => {
    await login(page, "admin");
    await page.goto("/admin/relay");
    await expect(page.getByText("Relays").first()).toBeVisible();
    // The summary strip labels; with no relay connected the table says so.
    await expect(page.getByText("Connected").first()).toBeVisible();
    await expect(page.getByText(/No relays connected/i)).toBeVisible();
  });

  test("Relay fleet view shows each relay's health report and flags it", async ({ page }) => {
    await login(page, "admin"); // creates the user the seed attaches the relay to
    const relay = await seedRelayConnection("admin@podway.test", { version: "0.2.7", rssMb: 280, uptimeSec: 60, restarts: 1, lastExitReason: "memory above the cap" });
    try {
      await page.goto("/admin/relay");
      const row = page.locator("tr", { hasText: "admin@podway.test" });
      await expect(row.locator('[data-flag="outdated"]')).toHaveText("v0.2.7");
      await expect(row.locator('[data-flag="memory-high"]')).toHaveText("280 MB");
      await expect(row).toContainText("1↻");
    } finally {
      await relay.cleanup();
    }
  });

  test("Homepage traffic: an admin changes the split and a NEW visitor follows it", async ({ page, browser }) => {
    await login(page, "admin");
    await page.goto("/admin/experiments");
    await expect(page.getByRole("heading", { name: "Homepage landing" })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("traffic-live")).toContainText("Split test");

    // A SPLIT change (not "one landing"): visitors who already have an arm cookie — e.g. the
    // landing-ab spec running in parallel — keep their landing, so this cannot disturb them.
    const save = page.getByRole("button", { name: /save change/i });
    // Set each landing's slider to 0 (Home) or 100 (End); retried until hydrated.
    const apply = async (to: "selfhost" | "agent-computer") => {
      await expect(async () => {
        for (const v of ["agent-computer", "business", "selfhost"]) {
          await page.getByTestId(`traffic-slider-${v}`).press(v === to ? "End" : "Home");
        }
        await expect(page.getByTestId("traffic-total")).toHaveText("Total 100%", { timeout: 1_000 });
        await expect(save).toBeEnabled({ timeout: 1_000 });
      }).toPass({ timeout: 20_000 });
      await save.click();
      await page.getByRole("alertdialog").getByRole("button", { name: /apply now/i }).click();
      const line = to === "selfhost"
        ? "0% Agent computer · 0% Small business · 100% Self-host"
        : "100% Agent computer · 0% Small business · 0% Self-host";
      await expect(page.getByTestId("traffic-live")).toContainText(line, { timeout: 15_000 });
    };
    await apply("selfhost");
    await expect(page.getByTestId("traffic-log")).toContainText("Split 0% Agent computer · 0% Small business · 100% Self-host");

    // The middleware caches the split for ≤15s, so a fresh visitor may need one more try.
    await expect(async () => {
      const visitor = await browser.newContext();
      try {
        const v = await visitor.newPage();
        await v.goto("/");
        // Either selfhost first screen: half the arm sees the "upkeep" hero (A/B by visitor id, #457).
        await expect(v.getByRole("heading", { level: 1 })).toHaveText(/Self-host anything|without the sysadmin work/, { timeout: 5_000 });
      } finally {
        await visitor.close();
      }
    }).toPass({ timeout: 40_000 });

    await apply("agent-computer"); // restore the default split for the rest of the suite
  });

  test("Fetch memory states its boundary and empty state", async ({ page }) => {
    await login(page, "admin");
    await page.goto("/admin/fetch-memory");
    await expect(page.getByText(/never URLs, never page content, never who asked/i)).toBeVisible();
  });
});

/**
 * The admin pods table + drill-in image controls that suspend/resume + doctor tests
 * don't touch: the table's sort, and that the drill-in renders the update/rollback lever.
 */
test.describe("admin pods table + drill-in", () => {
  test("pods table: one flat table, sortable, owner name filters, views keep the refine", async ({ page }) => {
    await login(page, "admin");
    const slug = await launchPod(page);
    await page.goto("/admin/pods");
    const table = page.getByTestId("pods-table");
    await expect(table.getByRole("cell", { name: new RegExp(slug) }).first()).toBeVisible();
    await expect(page.getByRole("region", { name: /Pods of/ })).toHaveCount(0); // no more owner groups
    // Sortable headers are BUTTONS in the th (W3C APG); the sort lands in the URL.
    await table.getByRole("button", { name: /^RAM/ }).click();
    await expect(page).toHaveURL(/\/admin\/pods\?sort=memory&dir=desc/, { timeout: 20_000 });
    await expect(page.locator('th[aria-sort="descending"]')).toContainText(/RAM/i);
    // The owner name FILTERS (a pill appears); the icon beside it opens the user page.
    const row = table.getByRole("row").filter({ hasText: slug });
    await expect(row.getByRole("link", { name: /Open Admin's user page/ })).toHaveAttribute("href", /^\/admin\/users\//);
    await row.getByRole("link", { name: "Admin", exact: true }).click();
    await expect(page).toHaveURL(/owner=/, { timeout: 20_000 });
    await expect(page.getByRole("link", { name: "Remove filter: Owner is Admin" })).toBeVisible();
    // A view tab keeps the refine; removing the pill keeps the view.
    await page.getByTestId("pod-views").getByRole("link", { name: /^Needs update/ }).click();
    await expect(page).toHaveURL(/view=update/);
    await expect(page).toHaveURL(/owner=/);
    await page.getByRole("link", { name: "Remove filter: Owner is Admin" }).click();
    await expect(page).toHaveURL(/view=update/);
    await expect(page).not.toHaveURL(/owner=/);
    await expect(page.getByTestId("pod-views").getByRole("link", { name: /^Needs update/ })).toHaveAttribute("aria-current", "page");
  });

  test("CPU/disk bars: a busy pod is Heavy, an older pod-agent shows a dash, the pod page shows the bars", async ({ page }) => {
    // Two launches + waiting out the 30 s sweep cache do not fit the default 90 s.
    test.setTimeout(180_000);
    await login(page, "admin");
    const busy = await launchPod(page, "nextjs-starter", { name: "busy bars pod" });
    const old = await launchPod(page, "nextjs-starter", { name: "old agent pod" });
    await scriptPodUsage(busy, { cpuPct: 91, homeUsedMb: 18_000, homeTotalMb: 20_480, rootUsedMb: 6_000, rootTotalMb: 20_480 });
    await scriptPodUsage(old, null);
    // The usage comes from the fleet health sweep, cached 30 s — reload until this run's values show.
    await expect(async () => {
      await page.goto("/admin/pods?view=heavy");
      const row = page.getByTestId("pods-table").getByRole("row").filter({ hasText: busy });
      await expect(row.getByRole("meter", { name: "CPU used" })).toHaveAttribute("aria-valuenow", "91", { timeout: 2_000 });
      await expect(row.getByRole("meter", { name: "Disk used" })).toHaveAttribute("aria-valuenow", "88", { timeout: 2_000 });
    }).toPass({ timeout: 120_000 });
    await page.goto("/admin/pods");
    const oldRow = page.getByTestId("pods-table").getByRole("row").filter({ hasText: old });
    await expect(oldRow.getByRole("meter", { name: "CPU used" })).toHaveCount(0);
    await expect(oldRow.getByText("—").first()).toBeVisible();
    await page.goto(`/admin/pods/${busy}`);
    const bars = page.getByTestId("pod-usage-bars");
    await expect(bars.getByRole("meter", { name: "CPU used" })).toHaveAttribute("aria-valuenow", "91");
    await expect(bars.getByRole("meter", { name: "Disk /home/dev used" })).toHaveAttribute("aria-valuenow", "88");
    await expect(bars.getByRole("meter", { name: "Disk / used" })).toHaveAttribute("aria-valuenow", "29");
  });
});
