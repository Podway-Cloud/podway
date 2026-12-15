import { test, expect } from "@playwright/test";
import { createHmac } from "node:crypto";
import { login } from "./helpers";

// Support chat (dashboard spec "Support chat"): the sidebar's Support item loads Chatwoot's SDK only on
// click, identifies the user with the server-made HMAC, and opens the chat window. The SDK is a stub here.
const STUB = `
window.chatwootSDK = { run: function (o) {
  window.__cw = { run: o, calls: [] };
  window.$chatwoot = {
    setUser: function (id, u) { window.__cw.calls.push(["setUser", id, u]); },
    setCustomAttributes: function (a) { window.__cw.calls.push(["attrs", a]); },
    toggle: function (s) { window.__cw.calls.push(["toggle", s]);
      var el = document.getElementById("cw-stub") || document.body.appendChild(Object.assign(document.createElement("div"), { id: "cw-stub" }));
      el.textContent = "Chat window"; el.style.display = s === "close" ? "none" : "block"; }
  };
  window.dispatchEvent(new Event("chatwoot:ready"));
} };`;

test("Support opens the chat window with a verified identity", async ({ page }) => {
  let loads = 0;
  await page.route("**/packs/js/sdk.js", (r) => { loads++; return r.fulfill({ contentType: "text/javascript", body: STUB }); });
  await login(page, "approved");
  await page.goto("/dashboard");
  const support = page.getByTestId("sidebar").getByTestId("support-chat");
  await expect(support).toBeVisible();
  expect(loads).toBe(0); // nothing loads until the click
  await support.click();
  await expect(page.locator("#cw-stub")).toHaveText("Chat window");
  const cw = await page.evaluate(() => (window as unknown as { __cw: { run: { websiteToken: string }; calls: unknown[][] } }).__cw);
  expect(cw.run.websiteToken).toBe("e2e-website-token");
  const setUser = cw.calls.find((c) => c[0] === "setUser")!;
  const [, id, u] = setUser as [string, string, { identifier_hash: string; email: string }];
  expect(u.identifier_hash).toBe(createHmac("sha256", "e2e-hmac-secret").update(id).digest("hex"));
  expect(cw.calls.at(-1)).toEqual(["toggle", "open"]);
  // A second click reopens the same widget — the SDK is not loaded twice.
  await page.evaluate(() => (window as unknown as { $chatwoot: { toggle: (s: string) => void } }).$chatwoot.toggle("close"));
  await support.click();
  await expect(page.locator("#cw-stub")).toBeVisible();
  expect(loads).toBe(1);
});
