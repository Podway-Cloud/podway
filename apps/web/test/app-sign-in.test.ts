import { describe, it, expect } from "vitest";
import { appSignInFor } from "../lib/app-sign-in";

// An app pod shows "Sign in as …" + Reveal only when its generated secret is actually stored for it.
describe("appSignInFor", () => {
  const decl = { key: "LISTMONK_ADMIN_PASSWORD", user: "admin" };

  it("shows the sign-in line when the generated secret is set for this pod", () => {
    expect(appSignInFor(decl, [{ key: "LISTMONK_ADMIN_PASSWORD", set: true }])).toEqual(decl);
  });

  it("falls back (null) for a pod made before its app generated the secret", () => {
    expect(appSignInFor(decl, [{ key: "LISTMONK_ADMIN_PASSWORD", set: false }])).toBeNull(); // declared, never stored
    expect(appSignInFor(decl, [])).toBeNull(); // secrets list unavailable
    expect(appSignInFor(decl, [{ key: "OTHER", set: true }])).toBeNull();
  });

  it("is null when the env generates no sign-in", () => {
    expect(appSignInFor(null, [{ key: "LISTMONK_ADMIN_PASSWORD", set: true }])).toBeNull();
  });
});
