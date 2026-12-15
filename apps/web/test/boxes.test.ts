import { describe, expect, it } from "vitest";
import { boxLabel, launchBoxFor } from "@/lib/boxes";

const boxes = [
  { name: "incus", region: "hetzner-eu" },
  { name: "incus-phx", region: "gthost-phx" },
];
const env = { ADMIN_EMAILS: "boss@example.com" };

describe("launch-on-box (multi-box-us, admin only)", () => {
  it("an admin's pick to a configured box is kept", () => {
    expect(launchBoxFor({ email: "boss@example.com", emailVerified: true }, "incus-phx", boxes, env)).toBe("incus-phx");
  });
  it("a non-admin, an unverified admin, or an unknown box is dropped (placement decides)", () => {
    expect(launchBoxFor({ email: "user@example.com", emailVerified: true }, "incus-phx", boxes, env)).toBeUndefined();
    expect(launchBoxFor({ email: "boss@example.com", emailVerified: false }, "incus-phx", boxes, env)).toBeUndefined();
    expect(launchBoxFor({ email: "boss@example.com", emailVerified: true }, "incus-nope", boxes, env)).toBeUndefined();
  });
  it("the Box column names the box's region", () => {
    expect([boxLabel("incus-phx", boxes), boxLabel("local", boxes), boxLabel(null, boxes)]).toEqual(["gthost-phx", "local", "—"]);
  });
});
