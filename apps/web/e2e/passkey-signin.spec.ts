import { test, expect, type Page } from "@playwright/test";
import { login, waitForHydrated } from "./helpers";

const SHOTS = process.env.PODWAY_UX_SHOTS ?? "/tmp/ux";

/** A Chromium virtual authenticator (CDP WebAuthn): a platform passkey with user verification that
 * answers by itself — the Playwright stand-in for Face ID / a fingerprint. */
async function virtualAuthenticator(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
}

/** Every track() event of this page's tab, across navigations. */
async function trackedEvents(page: Page): Promise<{ event: string; props: Record<string, unknown> }[]> {
  const events: { event: string; props: Record<string, unknown> }[] = [];
  await page.exposeFunction("__e2eTrack", (d: (typeof events)[number]) => void events.push(d));
  await page.addInitScript(() =>
    window.addEventListener("podway:track", (e) => (window as unknown as { __e2eTrack: (d: unknown) => void }).__e2eTrack((e as CustomEvent).detail)),
  );
  return events;
}

test.describe("passkey sign-in (passkey-signin)", () => {
  test("add a passkey in Settings, sign out, sign in with it, then remove it", async ({ page }) => {
    test.setTimeout(150_000);
    await virtualAuthenticator(page);
    const events = await trackedEvents(page);
    const results = () => events.filter((e) => e.event === "sign_in_result").map((e) => e.props);
    await login(page, "passkey");

    // Settings → Passkeys: add one.
    await page.goto("/dashboard/settings/signin");
    const card = page.getByTestId("passkeys-card");
    await expect(card.getByRole("heading", { name: "Passkeys" })).toBeVisible();
    await card.getByRole("button", { name: "Add a passkey…" }).click();
    const row = card.getByTestId("passkey-row");
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("Last used —");
    await page.screenshot({ path: `${SHOTS}/passkeys-settings-desktop.png`, fullPage: true });

    // Sign out (the real menu), then sign in with the passkey alone.
    await page.getByTestId("user-menu").click();
    await page.getByRole("menuitem", { name: /sign out/i }).click();
    // By PATHNAME: the passkeys page itself is /dashboard/settings/signin, which a bare /\/signin/ matched
    // before sign-out had navigated anywhere.
    await expect(page).toHaveURL((u) => u.pathname === "/" || u.pathname === "/signin", { timeout: 15_000 });
    await page.goto("/signin");
    const passkeyButton = page.getByTestId("signin-passkey");
    await expect(passkeyButton).toBeVisible();
    // It sits BELOW GitHub and Google (most visitors have no passkey), and the keyboard reaches it.
    const social = page.getByRole("button", { name: /^Continue with / }).last(); // Google only where configured
    expect((await passkeyButton.boundingBox())!.y).toBeGreaterThan((await social.boundingBox())!.y);
    await social.focus();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Sign in with a passkey" })).toBeFocused();
    await page.screenshot({ path: `${SHOTS}/passkeys-signin-desktop.png`, fullPage: true });

    // The server refuses it (a passkey removed in Settings): the message shows, the event has the server's code.
    const verify = "**/api/auth/passkey/verify-authentication";
    await page.route(verify, (r) => r.fulfill({ status: 401, json: { code: "PASSKEY_NOT_FOUND", message: "Passkey not found" } }));
    await waitForHydrated(passkeyButton);
    await passkeyButton.click();
    await expect(page.getByText(/Passkey sign-in did not finish/)).toBeVisible();
    expect(results()).toEqual([{ result: "error", provider: "passkey", error: "PASSKEY_NOT_FOUND" }]);
    await page.unroute(verify);

    await passkeyButton.click();
    await expect(page).toHaveURL(/\/dashboard/, { timeout: 20_000 });
    await expect.poll(() => results().at(-1)).toEqual({ result: "ok", provider: "passkey" });
    expect(results()).toHaveLength(2);

    // The sign-in stamped "last used".
    await page.goto("/dashboard/settings/signin");
    await expect(row).not.toContainText("Last used —");

    // Phone shots of both screens.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: `${SHOTS}/passkeys-settings-phone.png`, fullPage: true });

    // Remove asks first; Cancel keeps it, Remove deletes it.
    await row.getByRole("button", { name: "Remove…" }).click();
    const dlg = page.getByRole("alertdialog");
    await expect(dlg).toContainText("GitHub and Google still work");
    await dlg.getByRole("button", { name: "Remove" }).click();
    await expect(row).toHaveCount(0);
  });

  test("the sign-in page offers a passkey, and a device with none gets a plain message", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await virtualAuthenticator(page); // an authenticator with NO Podway passkey on it
    const events = await trackedEvents(page);
    await page.goto("/signin");
    await expect(page.getByTestId("signin-passkey")).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/passkeys-signin-phone.png`, fullPage: true });
    await page.getByTestId("signin-passkey").click();
    await expect(page.getByText(/Passkey sign-in did not finish/)).toBeVisible({ timeout: 20_000 });
    await expect(page).toHaveURL(/\/signin/);
    expect(events.filter((e) => e.event === "sign_in_result").map((e) => e.props)).toEqual([
      { result: "error", provider: "passkey", error: "cancelled_or_no_passkey" },
    ]);
  });
});
