import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const sourceAdapter = readFileSync(
  new URL("../lib/docs-source.ts", import.meta.url),
  "utf8",
);

function mdxFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const pathname = join(directory, entry.name);
    if (entry.isDirectory()) return mdxFiles(pathname);
    return entry.name.endsWith(".mdx") ? [pathname] : [];
  });
}

describe("public docs content adapter", () => {
  // Source scan (policy check): the real proof is `next build` + the /docs e2e pages. Fumadocs 16 / mdx 15
  // build the source from the generated server collections; the Core 15 `resolveFiles` shim is gone.
  it("builds the Fumadocs 16 source from the generated server collections", () => {
    expect(sourceAdapter).toContain("toFumadocsSource(docs, meta)");
    expect(sourceAdapter).toContain('from "@/.source/server"');
    expect(sourceAdapter).not.toContain("resolveFiles");
  });

  it("keeps agent command syntax out of the human documentation (except the one CLI reference page)", () => {
    const docsDirectory = fileURLToPath(new URL("../content/docs/", import.meta.url));
    // Matches the CURRENT cli name. It said `podbay` until 2026-09-05, which silently made this
    // guard toothless the moment the cli was renamed: it could no longer catch the very syntax
    // it exists to keep out of human docs.
    const agentCommand = /\bpodway\s+(?:info|preview|link|doctor|dev|secrets|schedule|startup|fetch|relay|msg)\b/;

    const files = mdxFiles(docsDirectory);
    // The reference page lists the commands on purpose (owner, 2026-11 docs audit); every other page
    // describes outcomes, not syntax.
    expect(files.some((f) => f.endsWith("reference/podway-cli.mdx"))).toBe(true);
    for (const filename of files.filter((f) => !f.endsWith("reference/podway-cli.mdx"))) {
      expect(readFileSync(filename, "utf8"), filename).not.toMatch(agentCommand);
    }
  });
});
