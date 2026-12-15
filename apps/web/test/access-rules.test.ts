import { describe, it, expect } from "vitest";
import { isAdmin } from "../lib/access-rules";

const env = { ADMIN_EMAILS: "boss@x.com, admin@x.com" };

describe("access rules", () => {
  it("isAdmin matches the admin list, case-insensitive", () => {
    expect(isAdmin("BOSS@x.com", env)).toBe(true);
    expect(isAdmin("nobody@x.com", env)).toBe(false);
    expect(isAdmin("a@x.com", {})).toBe(false);
  });
});
