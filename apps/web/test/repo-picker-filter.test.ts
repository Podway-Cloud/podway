import { describe, expect, it } from "vitest";
import { filterRepos } from "@/components/repo-picker";

const repos = [
  { fullName: "velsa/old", private: false, updatedAt: "2026-01-01T00:00:00Z" },
  { fullName: "velsa/FreshRSS", private: false, updatedAt: "2026-10-01T00:00:00Z" },
  { fullName: "Podbay-Cloud/install", private: true, updatedAt: "2026-09-01T00:00:00Z" },
];

describe("filterRepos", () => {
  it("orders most-recently-updated first", () => {
    expect(filterRepos(repos, "").map((r) => r.fullName)).toEqual(["velsa/FreshRSS", "Podbay-Cloud/install", "velsa/old"]);
  });
  it("filters case-insensitively on the full name, trimming the query", () => {
    expect(filterRepos(repos, "  freshrss ").map((r) => r.fullName)).toEqual(["velsa/FreshRSS"]);
    expect(filterRepos(repos, "PODBAY").map((r) => r.fullName)).toEqual(["Podbay-Cloud/install"]);
    expect(filterRepos(repos, "nope")).toEqual([]);
  });
  it("does not mutate the input", () => {
    const before = repos.map((r) => r.fullName);
    filterRepos(repos, "");
    expect(repos.map((r) => r.fullName)).toEqual(before);
  });
});
