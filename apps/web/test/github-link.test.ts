import { describe, it, expect } from "vitest";
import { parseGithubRepo } from "@/lib/github-link";

describe("parseGithubRepo — owner/name from what people paste", () => {
  it("accepts links, .git, sub-paths and bare owner/name", () => {
    expect(parseGithubRepo("https://github.com/withastro/astro")).toBe("withastro/astro");
    expect(parseGithubRepo("  github.com/withastro/astro.git ")).toBe("withastro/astro");
    expect(parseGithubRepo("https://www.github.com/vercel/next.js/tree/canary/docs")).toBe("vercel/next.js");
    expect(parseGithubRepo("http://github.com/a-b/c_d?tab=readme")).toBe("a-b/c_d");
    expect(parseGithubRepo("withastro/astro")).toBe("withastro/astro");
  });
  it("rejects anything that is not a GitHub project", () => {
    expect(parseGithubRepo("")).toBeNull();
    expect(parseGithubRepo("not a link")).toBeNull();
    expect(parseGithubRepo("https://gitlab.com/a/b")).toBeNull();
    expect(parseGithubRepo("https://github.com/onlyowner")).toBeNull();
    expect(parseGithubRepo("github.com/a/..")).toBeNull();
    expect(parseGithubRepo("a/b; rm -rf /")).toBeNull();
  });
});
