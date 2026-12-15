import { describe, it, expect, vi } from "vitest";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.stubGlobal("React", React); // the test transform compiles JSX with the classic runtime
const { BlogBody, bodyHeadings } = await import("@/components/blog-body");
const { getAllPosts } = await import("@/lib/blog");
const { webpSize } = await import("@/lib/webp-size");

const render = (body: string) => renderToStaticMarkup(React.createElement(BlogBody, { body }));
const text = (html: string) => html.replace(/<pre>[\s\S]*?<\/pre>/g, "").replace(/<[^>]+>/g, "");

describe("blog body renderer", () => {
  it("renders code inside bold as <strong><code>, in a paragraph and a list item", () => {
    expect(render("**`/loop` and cron** run")).toContain("<strong><code>/loop</code> and cron</strong>");
    expect(render("- **Full path to `claude`.** cron")).toContain("<li><strong>Full path to <code>claude</code>.</strong> cron</li>");
  });

  it("renders *italic* (with a link inside) and leaves a lone * alone", () => {
    expect(render("*Checked against [docs](https://x.test) today.*")).toContain('<em>Checked against <a href="https://x.test" rel="noopener">docs</a> today.</em>');
    expect(render("run 5 * * * * daily")).toContain("run 5 * * * * daily");
  });

  it("dedents a code fence nested under a list item", () => {
    expect(render("1. Run:\n   ```\n   tmux new -s claude\n     cd x\n   ```")).toContain("<code>tmux new -s claude\n  cd x</code>");
  });

  it("leaves no stray ** or backticks in the rendered text of any post", () => {
    for (const p of getAllPosts()) {
      const t = text(render(p.body));
      expect(t, p.slug).not.toMatch(/\*\*|`/);
    }
  });

  // Known twin endings, quarantined (owner rule 2026-11-20: no two posts end the same). Each entry
  // expires: past its date this test fails, so the twins get rewritten instead of rotting here.
  const TWIN_ENDINGS_ALLOWED: { slugs: string[]; until: string }[] = [
  ];

  it("no two posts end with the same final paragraph", () => {
    const today = new Date().toISOString().slice(0, 10);
    for (const a of TWIN_ENDINGS_ALLOWED) expect(a.until >= today, `twin-ending allowance for ${a.slugs.join(", ")} expired ${a.until}`).toBe(true);
    const allowed = new Set(TWIN_ENDINGS_ALLOWED.map((a) => [...a.slugs].sort().join("|")));
    const bySlug = new Map<string, string[]>();
    for (const p of getAllPosts()) {
      const last = p.body.trim().split(/\n\n+/).pop()!.trim();
      bySlug.set(last, [...(bySlug.get(last) ?? []), p.slug]);
    }
    const twins = [...bySlug.values()].filter((s) => s.length > 1).map((s) => s.sort().join("|"));
    expect(twins.filter((t) => !allowed.has(t))).toEqual([]);
  });

  it("every image in a post exists in public/, is a small WebP, and has alt text and a caption", () => {
    let n = 0;
    for (const p of getAllPosts()) {
      for (const line of p.body.split("\n").filter((l) => l.startsWith("!["))) {
        const m = line.match(/^!\[([^\]]+)\]\((\/\S+\.webp) "([^"]+)"\)$/);
        expect(m, `${p.slug}: malformed image line ${line}`).not.toBeNull();
        const [, alt, src, caption] = m!;
        expect(alt!.trim().length, `${p.slug}: alt for ${src}`).toBeGreaterThan(10);
        expect(caption!.trim().length, `${p.slug}: caption for ${src}`).toBeGreaterThan(5);
        const file = path.join(__dirname, "..", "public", src!);
        expect(existsSync(file), `${p.slug}: missing ${src}`).toBe(true);
        expect(statSync(file).size, `${p.slug}: ${src} over 150 KB`).toBeLessThan(150 * 1024);
        // Any height (terminal shots fit their content); width and height come from the file, so no layout shift.
        const { width, height } = webpSize(src!);
        expect(width, `${p.slug}: ${src} width`).toBeGreaterThanOrEqual(1000);
        expect(height, `${p.slug}: ${src} height`).toBeGreaterThanOrEqual(250);
        const html = render(line);
        expect(html, `${p.slug}: ${src} renders as a figure`).toContain(`<img src="${src}" alt="`);
        expect(html, `${p.slug}: ${src} size from the file`).toContain(`width="${width}" height="${height}"`);
        n++;
      }
    }
    expect(n).toBeGreaterThan(30);
  });

  it("every h2 gets a unique anchor id that the rail links to, and no post has more than 4 stats", () => {
    for (const p of getAllPosts()) {
      const ids = [...render(p.body).matchAll(/<h2 id="([^"]+)"/g)].map((m) => m[1]);
      expect(ids, p.slug).toEqual(bodyHeadings(p.body).map((h) => h.id));
      expect(new Set(ids).size, `${p.slug}: duplicate heading ids`).toBe(ids.length);
      expect(ids.every(Boolean), `${p.slug}: empty heading id`).toBe(true);
      expect(p.stats?.length ?? 0, p.slug).toBeLessThanOrEqual(4);
    }
  });
});

// GTM's FINAL rewrite (2026-12-06), shipped verbatim: the answer first, a 4-row morning table, the Beam line right
// after the cost section, the one kept FAQ, and the cut items gone.
describe("cloud sessions vs always-on post", () => {
  const post = getAllPosts().find((p) => p.slug === "claude-code-cloud-sessions-vs-always-on-computer")!;
  const html = render(post.body);
  const t = text(html);
  it("ships GTM's structure and nothing it cut", () => {
    expect(post.body.startsWith("A cloud session is good for a task that ends")).toBe(true);
    expect(post.updated).toBe("2026-12-06");
    expect((html.match(/<tbody>[\s\S]*<\/tbody>/)?.[0].match(/<tr/g) ?? []).length).toBe(4);
    expect(post.body).toMatch(/## What it costs\n\n[^\n]+\n\nComparing a cloud VM you run from a terminal\? See \[Beam vs Podway\]\(\/compare\/beam\)\.\n\n## Starting from your terminal/);
    expect(t).toContain("During early access, one Small pod is free.");
    expect(t).not.toMatch(/card is required|no card/i);
    expect(t).not.toMatch(/Many people use both|What they share|You want…|—/);
    expect(post.faqs).toEqual([{ q: "Is Podway part of Anthropic?", a: "No. It is an independent product that runs the official Claude Code on your own Claude account." }]);
  });
});
