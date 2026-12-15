import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * RUNTIME enforcement of the access gates — the complement to the source-scan/completeness tests.
 * These INVOKE `requireAdmin` with a controlled principal and assert the real
 * gate logic refuses (redirects) an unauthorized caller — catching a gate that is present-but-wrong
 * (bad order, ignored result, wrong predicate), which a "source contains requireAdmin()" check cannot.
 *
 * Seam: mock only the INPUTS the gate reads — the session (`getCurrentUser`/`editionOss`), the
 * allowlist predicate — and let the REAL gate decide. `redirect` throws a
 * sentinel we can assert the destination of (that is how next/navigation signals a redirect).
 */
class RedirectError extends Error {
  constructor(public to: string) {
    super(`REDIRECT:${to}`);
  }
}
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new RedirectError(to);
  },
}));

const getCurrentUser = vi.fn();
const editionOss = vi.fn(() => false);
vi.mock("@/lib/session", () => ({
  getCurrentUser: () => getCurrentUser(),
  editionOss: () => editionOss(),
}));

const isAdmin = vi.fn((_email?: string) => false);
vi.mock("@/lib/access-rules", () => ({
  isAdmin: (e: string) => isAdmin(e),
}));

const { requireAdmin } = await import("@/lib/access");

const USER = { id: "u1", email: "user@example.com", name: "U", emailVerified: true } as const;
const ADMIN = { id: "a1", email: "admin@podway.test", name: "A", emailVerified: true } as const;

beforeEach(() => {
  getCurrentUser.mockReset();
  editionOss.mockReturnValue(false);
  isAdmin.mockReturnValue(false);
});

describe("requireAdmin enforces at runtime", () => {
  it("redirects an unauthenticated caller to /signin", async () => {
    getCurrentUser.mockResolvedValue(null);
    await expect(requireAdmin()).rejects.toMatchObject({ to: "/signin?next=/admin" });
  });

  it("redirects a non-admin to /dashboard", async () => {
    getCurrentUser.mockResolvedValue(USER);
    isAdmin.mockReturnValue(false);
    await expect(requireAdmin()).rejects.toMatchObject({ to: "/not-admin" });
  });

  it("redirects an admin whose email is not verified to /dashboard", async () => {
    getCurrentUser.mockResolvedValue({ ...ADMIN, emailVerified: false });
    isAdmin.mockReturnValue(true);
    await expect(requireAdmin()).rejects.toMatchObject({ to: "/not-admin" });
  });

  it("lets a verified admin through", async () => {
    getCurrentUser.mockResolvedValue(ADMIN);
    isAdmin.mockReturnValue(true);
    await expect(requireAdmin()).resolves.toMatchObject({ id: "a1" });
  });
});
