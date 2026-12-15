import { test, expect } from "@playwright/test";
import { login, launchPod } from "./helpers";
import { WEB_PORT, PROD_WEB_PORT } from "./ports";

/**
 * The STATUS LINE of an owner-only pod page: 404 for anyone but the owner, 200 for the owner.
 * pod-states.spec.ts checks the page content; this checks the HTTP status. `next dev` and a
 * production build can disagree here (streaming), so with PODWAY_E2E_PROD=1 (after `pnpm build`)
 * the same requests also go to the production server — signed in on dev, session replayed there.
 */
test("a non-owner's cockpit and terminal requests return HTTP 404; the owner's return 200", async ({ browser }) => {
  const ownerCtx = await browser.newContext();
  const owner = await ownerCtx.newPage();
  await login(owner, "approved");
  const slug = await launchPod(owner);

  const otherCtx = await browser.newContext();
  const other = await otherCtx.newPage();
  await login(other, "admin");

  const servers = [WEB_PORT, ...(process.env.PODWAY_E2E_PROD === "1" ? [PROD_WEB_PORT] : [])];
  for (const port of servers) {
    for (const path of [`/dashboard/pods/${slug}`, `/pods/${slug}`]) {
      const url = `http://localhost:${port}${path}`;
      expect((await other.request.get(url, { maxRedirects: 0 })).status(), `non-owner ${url}`).toBe(404);
      expect((await owner.request.get(url, { maxRedirects: 0 })).status(), `owner ${url}`).toBe(200);
    }
  }
  await ownerCtx.close();
  await otherCtx.close();
});
