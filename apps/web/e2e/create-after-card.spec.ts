import { test, expect } from "@playwright/test";
import { login } from "./helpers";

// Owner, 2026-12-13: a new account past the card cutoff sees "Add a card to start your free pod". After it adds
// the card, the pod it was creating is made BY ITSELF — no second tap on Create — and it lands on that pod.
// Billing is off in e2e (no Stripe): app/dev-harness/create-after-card mounts the real wizard, and the e2e-only
// fake "Add card" stands in for Stripe's dialog (it marks the card on file and refreshes, like markCardSaved).
test("adding a card creates the pending pod with no second tap", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); // owner rule: walk the path on a phone
  await login(page, "cardafter");
  await page.context().clearCookies({ name: "pw-harness-card" });
  await page.addInitScript(() => {
    const w = window as unknown as { __cardSteps: unknown[] };
    w.__cardSteps = [];
    window.addEventListener("podway:track", (e) => {
      const d = (e as CustomEvent<{ event: string; props: unknown }>).detail;
      if (d.event === "card_step_shown") w.__cardSteps.push(d.props);
    });
  });
  await page.goto("/dev-harness/create-after-card");
  const prompt = page.getByTestId("card-for-free-pod");
  await expect(prompt).toContainText("Add a card to start your free pod");
  await expect(prompt).toContainText("We won't charge it for your free pod.");
  // The funnel counts this step (owner, 2026-12-13): one card_step_shown per view, signed in.
  await expect.poll(() => page.evaluate(() => (window as unknown as { __cardSteps: { signed_in: boolean }[] }).__cardSteps)).toEqual([
    expect.objectContaining({ signed_in: true }),
  ]);
  await page.getByLabel("Name").fill("after card");
  await expect(page.getByRole("button", { name: /^create my (free )?pod$/i })).toBeDisabled();

  await prompt.getByRole("button", { name: "Add card" }).click();

  // No click on Create: the wizard sends the draft itself and lands on the new pod's page.
  await page.waitForURL((u) => /^\/dashboard\/pods\/[^/]+$/.test(u.pathname) && !u.pathname.endsWith("/new"), { timeout: 120_000 });
  await expect(page.getByText("after card").first()).toBeVisible();
});
