import { test, expect } from "@playwright/test";

// The cockpit shows an owner-only preview in a frame. When its sign-in hop finds no session there, the frame
// used to load /signin — a dead end (Google/GitHub will not load in a frame). It must offer a new tab instead.
test("signed out: preview-auth in a frame offers 'Open preview in a new tab'; top-level still goes to /signin", async ({ page, baseURL }) => {
  const hop = `${baseURL}/preview-auth?slug=some-pod&r=%2F`;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.setContent(`<iframe src="${hop}" style="width:100%;height:600px;border:0"></iframe>`);
  const frame = page.frameLocator("iframe");
  const link = frame.getByTestId("preview-open-new-tab");
  await expect(link).toBeVisible({ timeout: 20_000 });
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("href", hop);
  await expect(frame.getByRole("heading", { name: "This preview is private" })).toBeVisible();
  await page.screenshot({ path: "/tmp/claude-1000/-home-dev-work/71efbb78-f301-40f6-b1a3-75d0a9d24f1f/scratchpad/loginfix/preview-frame-phone.png" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: "/tmp/claude-1000/-home-dev-work/71efbb78-f301-40f6-b1a3-75d0a9d24f1f/scratchpad/loginfix/preview-frame-desktop.png" });

  // Top-level (not framed) keeps the sign-in redirect.
  await page.goto(hop);
  await expect(page).toHaveURL(/\/signin\?next=/);
});
