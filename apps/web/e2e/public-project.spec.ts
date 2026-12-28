import { test, expect } from "@playwright/test";
import { login } from "./helpers";

// Owner, 2026-10-17: open a pod with ANY public GitHub project by pasting its link (no GitHub account);
// the BYO card is "Your own project" (renamed 2026-10-25: GitHub is optional). Both cards carry no tag line.
test("the catalog offers 'Any public GitHub project', and its create step asks for a link", async ({ page }) => {
  await login(page, "approved");
  await page.goto("/dashboard/create?all=1"); // the full catalog (a 0-pod user sees the first-pod screen)
  await expect(page.getByRole("link", { name: "Launch Your own project" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Any public GitHub project")).toBeVisible();
  await expect(page.getByText("BYO Project")).toHaveCount(0);
  await expect(page.getByText("Repo orientation")).toHaveCount(0);
  await expect(page.getByText("Next.js · TypeScript")).toHaveCount(0); // no tag line on any workspace card
  // create-wizard-v1: the Next.js starter reads as "Start from scratch" in the catalog.
  await expect(page.getByText("Start from scratch")).toBeVisible();
  await expect(page.getByText("A new web app for Claude to build")).toBeVisible();

  await page.goto("/dashboard/pods/new?env=public-project");
  await page.getByPlaceholder("Name this pod").fill("public e2e");
  const create = page.getByRole("button", { name: /^create my pod$/i });
  const link = page.getByLabel("Link to the GitHub project");
  await expect(link).toBeVisible();
  await expect(page.getByText("Paste a link to any public project")).toBeVisible();
  await expect(create).toBeDisabled(); // no link yet
  await link.fill("not a link");
  await expect(page.getByText("That doesn't look like a link to a GitHub project.")).toBeVisible({ timeout: 10_000 });
  await expect(create).toBeDisabled();
});

// Signed out, "Any public GitHub project" skipped its link step and left Create blocked ("not chosen")
// after sign-in (UX audit, 2026-10-18). The signed-out wizard now asks for the link too.
test("signed out, the public-project wizard asks for the link", async ({ page }) => {
  await page.goto("/start?app=public-project");
  await expect(page.getByLabel("Link to the GitHub project")).toBeVisible({ timeout: 30_000 });
});
