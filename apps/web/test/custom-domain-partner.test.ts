import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/custom-domain-actions", () => ({}));
vi.mock("@/lib/cloudflare-connect-actions", () => ({}));
const { partnerOf } = await import("@/components/custom-domain-wizard");

// Bare domain + www on one pod (owner, 2026-10-18): the wizard offers the partner name of a bare domain
// or a www name — and nothing for any other subdomain.
describe("partnerOf", () => {
  it("offers www for a bare domain, and the bare domain for www", () => {
    expect(partnerOf("Ulpan-Ivrit.de")).toBe("www.ulpan-ivrit.de");
    expect(partnerOf("www.ulpan-ivrit.de ")).toBe("ulpan-ivrit.de");
  });
  it("offers nothing for other subdomains or a non-domain", () => {
    expect(partnerOf("online.ulpan-ivrit.de")).toBeNull();
    expect(partnerOf("www.app.acme.com")).toBeNull();
    expect(partnerOf("localhost")).toBeNull();
  });
});
