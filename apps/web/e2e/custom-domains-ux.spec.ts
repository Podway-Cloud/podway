import { test, expect } from "@playwright/test";
import { login, launchPod, connectCloudflareAccount, failPodDomain } from "./helpers";
import { CLOUDFLARE_FAKE_PORT } from "./ports";
import { USERS } from "./users";

const SHOTS = process.env.PODWAY_UX_SHOTS ?? "/tmp/ux";

/**
 * Not a regression test — this exists to SHOW the owner what a user actually sees, because
 * "the app layer is built" is not something you can review from a diff. It drives the real
 * pages and writes screenshots.
 *
 * Run with the edge env vars SET, or every shot is an empty row (which is the point of the gate).
 */
test.describe("custom domains — what the user sees", () => {
  test("the Settings row and the wizard", async ({ page }) => {
    // SKIPPED in CI, and that is the correct behaviour, not a gap: this spec captures screenshots
    // of a feature that is GATED OFF unless the TLS edge is provisioned. CI has no edge, so the
    // row is (rightly) absent and asserting it visible would fail — which is exactly what happened
    // the first time this ran on CI. Run it with the two PODWAY_DOMAIN_* vars set.
    test.skip(
      !process.env.PODWAY_DOMAIN_CNAME_TARGET || !process.env.PODWAY_DOMAIN_ANYCAST_IP,
      "needs a provisioned edge — see docs/runbooks/custom-domains-edge.md",
    );
    await page.setViewportSize({ width: 1280, height: 1000 });
    await login(page, "approved");
    const slug = await launchPod(page);

    await page.goto(`/dashboard/pods/${slug}`);
    await page.getByRole("tab", { name: /settings/i }).click();

    const row = page.getByText("Custom domain", { exact: false }).first();
    await expect(row).toBeVisible({ timeout: 20_000 });
    await row.scrollIntoViewIfNeeded();
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${SHOTS}/1-settings-row.png`, fullPage: false });

    // The row's own button — "Set up domain…" when there is no domain yet.
    const cta = page.getByRole("link", { name: /set up domain|manage/i }).first();
    await expect(cta).toBeVisible();
    await cta.click();
    await page.waitForLoadState("networkidle");
    await page.screenshot({ path: `${SHOTS}/2-wizard-empty.png`, fullPage: true });

    // Type a hostname and advance, so the DNS-records step is captured.
    const input = page.getByRole("textbox").first();
    if (await input.isVisible().catch(() => false)) {
      await input.fill("app.acme.com");
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${SHOTS}/3-wizard-typed.png`, fullPage: true });
      const submit = page.getByRole("button", { name: /add|continue|next|save/i }).first();
      if (await submit.isEnabled().catch(() => false)) {
        await submit.click();
        await page.waitForTimeout(2500);
        await page.screenshot({ path: `${SHOTS}/4-wizard-dns-records.png`, fullPage: true });
        await page.goto(`/dashboard/pods/${slug}`);
        await page.getByRole("tab", { name: /settings/i }).click();
        await page.getByText("Custom domain", { exact: false }).first().scrollIntoViewIfNeeded();
        await page.waitForTimeout(800);
        await page.screenshot({ path: `${SHOTS}/5-settings-row-verifying.png` });
      }
    }
  });

  test("while verifying, each record and each step shows its own status (owner, 2026-11-02)", async ({ page }) => {
    test.skip(
      !process.env.PODWAY_DOMAIN_CNAME_TARGET || !process.env.PODWAY_DOMAIN_ANYCAST_IP,
      "needs a provisioned edge — see docs/runbooks/custom-domains-edge.md",
    );
    await page.setViewportSize({ width: 1280, height: 1000 });
    await login(page, "approved");
    const slug = await launchPod(page);
    await page.goto(`/dashboard/pods/${slug}/domain`);
    await page.getByLabel("Your domain").fill("nowhere.podway-e2e.invalid");
    await page.getByRole("button", { name: "Continue" }).click();
    // Nothing resolves for an .invalid name yet, but it was JUST added: waiting for DNS, nothing red
    // (2026-12-13 — a creator saw a red error on video that cleared itself 2 minutes later).
    await expect(page.getByText("1 · Address record")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("2 · Ownership")).toBeVisible();
    await expect(page.getByText("After the records")).toBeVisible();
    await expect(page.getByTestId("dns-waiting")).toContainText("Waiting for DNS… This usually takes a few minutes. We check again automatically.");
    await expect(page.getByText("Not found", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Not found yet", { exact: true })).toHaveCount(4); // 2 steps + 2 record cards
    await expect(page.getByTestId("dns-error")).toHaveCount(0);
    await expect(page.getByText(/is a subdomain, so it needs a CNAME record named/)).toContainText("nowhere");
    await expect(page.getByText(/Checked (just now|\d+ seconds ago) · we check again every 15 seconds/)).toBeVisible();
    await expect(page.getByText(/Verifying — leave this/)).toHaveCount(0);
    await expect(page.getByRole("button", { name: /re-check/i })).toHaveCount(0);
    await page.screenshot({ path: `${SHOTS}/8-wizard-per-record-status.png`, fullPage: true });
    // An hour on, the poller has marked it an error: red, with the reason and the fix.
    const reason = "Your CNAME isn't pointing to us. Check that the CNAME below is saved with this exact Name and Target. On Cloudflare, set it to DNS only.";
    await failPodDomain(slug, reason);
    await page.reload();
    await expect(page.getByTestId("dns-error")).toHaveText(reason, { timeout: 20_000 });
    await expect(page.getByTestId("dns-waiting")).toHaveCount(0);
    await expect(page.getByText("Not found", { exact: true })).toHaveCount(4);
    await page.screenshot({ path: `${SHOTS}/8b-wizard-dns-error.png`, fullPage: true });
    // Not live yet, so the button cancels the setup, and it asks first.
    await page.getByRole("button", { name: "Cancel setup" }).click();
    const dlg = page.getByRole("alertdialog");
    await expect(dlg).toContainText("Your DNS records stay at your DNS provider");
    await page.screenshot({ path: `${SHOTS}/9-cancel-setup-confirm.png`, fullPage: true });
    await dlg.getByRole("button", { name: "Keep setting up" }).click();
    await expect(page.getByText("1 · Address record")).toBeVisible();
    await page.getByRole("button", { name: "Cancel setup" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel setup" }).click();
    await expect(page.getByText("1 · Address record")).toHaveCount(0, { timeout: 20_000 });
  });

  test("a stuck certificate says why, and the domain keeps waiting (2026-12-22)", async ({ page }) => {
    test.skip(
      !process.env.PODWAY_DOMAIN_CNAME_TARGET || !process.env.PODWAY_DOMAIN_ANYCAST_IP,
      "needs a provisioned edge — see docs/runbooks/custom-domains-edge.md",
    );
    await page.setViewportSize({ width: 1280, height: 1000 });
    await login(page, "approved");
    const slug = await launchPod(page);
    // An .invalid name never resolves; answer "both records found", as they are when only the certificate is stuck.
    await page.route(`**/dashboard/pods/${slug}/domain`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const res = await route.fetch();
      await route.fulfill({ response: res, body: (await res.text()).replaceAll('"pointer":false,"txt":false', '"pointer":true,"txt":true') });
    });
    await page.goto(`/dashboard/pods/${slug}/domain`);
    await page.getByLabel("Your domain").fill("app.acme-shop.invalid");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText("1 · Address record")).toBeVisible();
    const value = 'issue "letsencrypt.org; accounturi=https://acme-v02.api.letsencrypt.org/acme/acct/1234567"';
    const reason = "CAA records on your domain block the certificate. Delete the CAA records you added at your DNS provider, or add this one:";
    await failPodDomain(slug, `${reason}\n${value}`, "verifying");
    await page.reload();
    const box = page.getByTestId("cert-reason");
    await expect(box).toContainText(reason);
    await expect(box.locator("code")).toHaveText(value);
    await expect(page.getByText("Waiting for a fix")).toBeVisible();
    await expect(page.getByText(/Being issued/)).toHaveCount(0);
    await expect(page.getByTestId("dns-error")).toHaveCount(0);
    await page.screenshot({ path: `${SHOTS}/15-cert-reason.png`, fullPage: true });
    await page.goto(`/dashboard/pods/${slug}`);
    await page.getByRole("tab", { name: /settings/i }).click();
    await expect(page.getByText(reason, { exact: false })).toBeVisible();
  });

  test("stay connected: a stored Cloudflare connection writes, replaces and removes the records (2026-11-03)", async ({ page }) => {
    test.skip(
      !process.env.PODWAY_DOMAIN_CNAME_TARGET || !process.env.PODWAY_DOMAIN_ANYCAST_IP,
      "needs a provisioned edge — see docs/runbooks/custom-domains-edge.md",
    );
    const fake = `http://127.0.0.1:${CLOUDFLARE_FAKE_PORT}`;
    const records = async () => ((await (await fetch(`${fake}/__state`)).json()) as { records: { type: string; name: string; content: string }[] }).records;
    await fetch(`${fake}/__reset`, { method: "POST" });
    await page.setViewportSize({ width: 1280, height: 1000 });
    await login(page, "approved");
    await connectCloudflareAccount(USERS.approved.email);
    const slug = await launchPod(page);
    await page.goto(`/dashboard/pods/${slug}/domain`);

    // Saving a domain writes its CNAME + TXT into Cloudflare with no new consent.
    await page.getByLabel("Your domain").fill("shop.acme-e2e.test");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText("Connected to Cloudflare. Podway adds and removes these records for you.")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("Cloudflare records updated. Verifying now.")).toBeVisible();
    await expect.poll(async () => (await records()).map((r) => `${r.type} ${r.name}`).sort()).toEqual([
      "CNAME shop.acme-e2e.test",
      "TXT _podway-challenge.shop.acme-e2e.test",
    ]);
    await page.screenshot({ path: `${SHOTS}/10-cloudflare-connected.png`, fullPage: true });

    // Replacing it removes the old records and writes the new ones.
    await page.getByLabel("Your domain").fill("blog.acme-e2e.test");
    await page.getByRole("button", { name: "Save" }).click();
    await expect.poll(async () => (await records()).map((r) => r.name).sort()).toEqual([
      "_podway-challenge.blog.acme-e2e.test",
      "blog.acme-e2e.test",
    ]);

    // Cancel setup removes them; the confirm says so.
    await page.getByRole("button", { name: "Cancel setup" }).click();
    await expect(page.getByRole("alertdialog")).toContainText("Podway also removes its records from your Cloudflare account.");
    await page.screenshot({ path: `${SHOTS}/11-cloudflare-cancel-confirm.png`, fullPage: true });
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel setup" }).click();
    await expect.poll(async () => (await records()).length).toBe(0);

    // Disconnect forgets the connection: the wizard offers Connect again.
    await page.getByLabel("Your domain").fill("shop.acme-e2e.test");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Disconnect", exact: true }).click();
    await expect(page.getByRole("button", { name: "Connect Cloudflare" })).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/12-cloudflare-disconnected.png`, fullPage: true });
  });

  test("a name a Cloudflare Worker owns: ONE status saying what blocks it and what to do (2026-12-02)", async ({ page }) => {
    test.skip(
      !process.env.PODWAY_DOMAIN_CNAME_TARGET || !process.env.PODWAY_DOMAIN_ANYCAST_IP,
      "needs a provisioned edge — see docs/runbooks/custom-domains-edge.md",
    );
    const fake = `http://127.0.0.1:${CLOUDFLARE_FAKE_PORT}`;
    const worker = (name: string) => ({ type: "AAAA", name, content: "100::", proxied: true, meta: { read_only: true, origin_worker_id: "w1" } });
    await fetch(`${fake}/__reset`, { method: "POST" });
    await fetch(`${fake}/__seed`, {
      method: "POST",
      body: JSON.stringify({
        records: [worker("acme-e2e.test"), worker("www.acme-e2e.test")],
        workers: [{ hostname: "acme-e2e.test", service: "acme" }, { hostname: "www.acme-e2e.test", service: "acme" }],
      }),
    });
    const line =
      'acme-e2e.test and www.acme-e2e.test are used by your Cloudflare Worker "acme". In Cloudflare, open Workers → acme → Settings → Domains & Routes, remove acme-e2e.test and www.acme-e2e.test, then click Add records now.';
    await login(page, "approved");
    await connectCloudflareAccount(USERS.approved.email);
    const slug = await launchPod(page);
    await page.goto(`/dashboard/pods/${slug}/domain`);

    // Saving (stored connection) is blocked by the Worker: one red status in the Cloudflare box, no "Connected".
    await page.getByLabel("Your domain").fill("acme-e2e.test");
    await page.getByRole("button", { name: "Continue" }).click();
    const status = page.getByTestId("cf-status");
    await expect(status.getByRole("alert")).toHaveText(line, { timeout: 20_000 });
    await expect(page.getByText("Connected to Cloudflare. Podway adds and removes these records for you.")).toHaveCount(0);
    await expect(page.getByText(/didn't complete/)).toHaveCount(0);
    // Nothing was half-written next to the Worker's records.
    const recs = ((await (await fetch(`${fake}/__state`)).json()) as { records: { type: string }[] }).records;
    expect(recs.map((r) => r.type)).toEqual(["AAAA", "AAAA"]);

    // The OAuth callback's bounce (?cf=blocked …) renders the same single line, for desktop and phone.
    await page.goto(
      `/dashboard/pods/${slug}/domain?cf=blocked&cfreason=worker_domain&cfname=acme-e2e.test,www.acme-e2e.test&cfworker=acme`,
    );
    await expect(status.getByRole("alert")).toHaveText(line, { timeout: 20_000 });
    await expect(page.getByText(/didn't complete|Connected to Cloudflare/)).toHaveCount(0);
    await expect(page.getByText(line)).toHaveCount(1);
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.screenshot({ path: `${SHOTS}/13-cloudflare-worker-blocked.png`, fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: `${SHOTS}/14-cloudflare-worker-blocked-mobile.png`, fullPage: true });

    // A bounce with no reason (?cf=error) while connected is still ONE status, in the box.
    await page.goto(`/dashboard/pods/${slug}/domain?cf=error`);
    await expect(status.getByRole("alert")).toHaveText("Cloudflare connect didn't complete. Add the records below by hand.", { timeout: 20_000 });
    await expect(page.getByText(/didn't complete/)).toHaveCount(1);
    await expect(page.getByText("Connected to Cloudflare. Podway adds and removes these records for you.")).toHaveCount(0);

    // The owner removes the Worker's domains; "Add records now" succeeds and the status turns back to connected.
    await fetch(`${fake}/__reset`, { method: "POST" });
    await page.getByRole("button", { name: "Add records now" }).click();
    await expect(page.getByText("Cloudflare records added. Verifying now.")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("Connected to Cloudflare. Podway adds and removes these records for you.")).toBeVisible();
    await expect(status.getByRole("alert")).toHaveCount(0);
    // Leave the shared user as the next test expects it: no domain, no Cloudflare connection.
    await page.getByRole("button", { name: "Disconnect", exact: true }).click();
    await expect(page.getByRole("button", { name: "Connect Cloudflare" })).toBeVisible();
    await page.getByRole("button", { name: "Cancel setup" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel setup" }).click();
  });

  test("adding a domain makes the preview public and locks it (owner, 2026-10-27)", async ({ page }) => {
    test.skip(
      !process.env.PODWAY_DOMAIN_CNAME_TARGET || !process.env.PODWAY_DOMAIN_ANYCAST_IP,
      "needs a provisioned edge — see docs/runbooks/custom-domains-edge.md",
    );
    await page.setViewportSize({ width: 1280, height: 1000 });
    await login(page, "approved");
    const slug = await launchPod(page);
    await page.goto(`/dashboard/pods/${slug}/domain`);
    await page.getByLabel("Your domain").fill("lock.acme.com");
    await expect(page.getByTestId("domain-public-note")).toHaveText(/Your app becomes public/);
    await page.screenshot({ path: `${SHOTS}/6-wizard-public-note.png`, fullPage: true });
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText(/Add these records at your DNS provider/)).toBeVisible({ timeout: 20_000 });

    await page.goto(`/dashboard/pods/${slug}`);
    await page.getByRole("tab", { name: /settings/i }).click();
    const locked = page.getByTestId("preview-locked");
    await expect(locked).toHaveText("Locked while lock.acme.com is attached.", { timeout: 20_000 });
    await expect(page.getByRole("button", { name: "Make private" })).toBeDisabled();
    await locked.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/7-settings-preview-locked.png` });
  });

  test("with the edge UNPROVISIONED the row is absent", async ({ page }) => {
    test.skip(process.env.PODWAY_UX_UNPROVISIONED !== "1", "second pass only");
    await login(page, "approved");
    const slug = await launchPod(page);
    await page.goto(`/dashboard/pods/${slug}`);
    await page.getByRole("tab", { name: /settings/i }).click();
    await expect(page.getByRole("tab", { name: /settings/i })).toBeVisible();
    await page.waitForTimeout(1500);
    await expect(page.getByText("Custom domain", { exact: false })).toHaveCount(0);
    await page.screenshot({ path: `${SHOTS}/0-settings-no-domain-row.png` });
  });
});
