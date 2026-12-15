import { docsSource } from "@/lib/docs-source";

export const dynamic = "force-static";

export function GET() {
  const pages = docsSource
    .getPages()
    .map(
      (page) =>
        `- [${page.data.title}](https://podway.io${page.url}): ${page.data.description ?? "Podway documentation."}`,
    )
    .join("\n");

  const body = `# Podway

> Podway gives you a private cloud computer (a pod) that runs 24/7. Host a ready-made open-source app on it, which Podway installs and maintains, or give Claude Code or Codex a persistent computer with project files, services, automation, skills, and a live URL.

Use these public docs for product behavior and user-facing instructions. Some Podway capabilities are still limited or experimental; pages say so where relevant.

## Documentation

${pages}
`;

  return new Response(body, {
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}
