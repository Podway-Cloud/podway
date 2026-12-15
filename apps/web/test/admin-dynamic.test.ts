import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Policy check (nothing to invoke at unit level: prerendering happens in `next build`). The admin layout
// must stay per-request, or a bare-redirect admin page is prerendered without a session (2026-11-04 loop).
describe("admin routes are dynamic", () => {
  it("the admin layout exports dynamic = force-dynamic", () => {
    const src = readFileSync(join(__dirname, "../app/admin/layout.tsx"), "utf8");
    expect(src).toMatch(/export const dynamic = "force-dynamic"/);
  });

  it("the not-admin page is dynamic too (it names the signed-in account)", () => {
    const src = readFileSync(join(__dirname, "../app/not-admin/page.tsx"), "utf8");
    expect(src).toMatch(/export const dynamic = "force-dynamic"/);
  });
});
