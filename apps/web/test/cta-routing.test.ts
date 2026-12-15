import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { getAllPosts, nextStepFor } from "@/lib/blog";

// Owner, 2026-12-07: a page about SELF-HOSTING apps leads to the self-host funnel ("/" is the self-host landing,
// /host/<app> its per-app pages, /start?app=<app> straight to that app); a page about the AGENT COMPUTER (Claude
// Code always on, Remote Control, headless login, scheduled tasks, Codex) leads to /agent-computer (or /business,
// its small-business page, or /start?app=byo-project). A bare /start is the mixed catalog: wrong for both.
type Kind = "selfhost" | "agent-computer" | "neutral";
const ALLOWED: Record<Exclude<Kind, "neutral">, (path: string, app: string | null) => boolean> = {
  selfhost: (p, app) => p === "/" || p === "/selfhost" || p.startsWith("/host/") || (p === "/start" && !!app && app !== "byo-project"),
  "agent-computer": (p, app) => p === "/agent-computer" || p === "/business" || (p === "/start" && app === "byo-project"),
};
/** Product links only (not /docs, /blog, /compare, images, mailto). */
const isProduct = (p: string) => ["/", "/selfhost", "/start", "/agent-computer", "/business"].includes(p) || p.startsWith("/host/");

function check(kind: Kind, hrefs: string[], where: string): string[] {
  if (kind === "neutral") return [];
  return hrefs.flatMap((h) => {
    const u = new URL(h.replace(/^https?:\/\/(www\.)?podway\.io/, "") || "/", "https://x");
    if (/^https?:/.test(h) && !/podway\.io/.test(h)) return [];
    if (!isProduct(u.pathname)) return [];
    return ALLOWED[kind](u.pathname, u.searchParams.get("app")) ? [] : [`${where}: ${kind} page links ${h}`];
  });
}
/** Inline markdown links, not images. */
const inlineLinks = (md: string) => [...md.matchAll(/(?<!!)\[[^\]]*\]\(([^)\s]+)/g)].map((m) => m[1]!);

const postKind = (tags: string[]): Kind | "both" | "none" => {
  const s = tags.includes("self-host"), a = tags.includes("claude-code") || tags.includes("claude");
  return s && a ? "both" : s ? "selfhost" : a ? "agent-computer" : "none";
};

// Every docs page, classified. A new page fails until it is added here.
const DOCS: Record<string, Kind> = {
  "index.mdx": "neutral", // both products, side by side
  "getting-started/index.mdx": "neutral",
  "getting-started/account.mdx": "neutral",
  "getting-started/connect-codex.mdx": "agent-computer",
  "hosting-an-app.mdx": "selfhost",
  "self-hosting.mdx": "neutral", // installing Podway itself (the OSS edition), not hosting an app
  "working-with-ai.mdx": "agent-computer",
  "automation/pod-to-pod.mdx": "agent-computer",
  "automation/scheduled-work.mdx": "agent-computer",
  "automation/services-and-processes.mdx": "neutral",
  "billing/index.mdx": "neutral",
  "billing/limits.mdx": "neutral",
  "billing/payment-failed.mdx": "neutral",
  "connectivity/previews.mdx": "neutral",
  "connectivity/web-access-and-relay.mdx": "neutral",
  "core-concepts/backups.mdx": "neutral",
  "core-concepts/pods.mdx": "neutral",
  "core-concepts/secrets.mdx": "neutral",
  "core-concepts/security.mdx": "neutral",
  "core-concepts/your-data.mdx": "neutral",
  "reference/emails.mdx": "neutral",
  "reference/glossary.mdx": "neutral",
  "reference/podway-cli.mdx": "neutral",
  "reference/troubleshooting.mdx": "neutral",
};

describe("CTA routing by topic", () => {
  it("every blog post's next step, second button and inline product links match its topic", () => {
    const bad: string[] = [];
    for (const p of getAllPosts()) {
      const kind = postKind(p.tags);
      // A post must be one topic: tag it "self-host", or "claude"/"claude-code", not both.
      expect(kind, p.slug).not.toMatch(/both|none/);
      const s = nextStepFor(p);
      bad.push(...check(kind as Kind, [s.href, ...(s.alt ? [s.alt.href] : []), ...inlineLinks(p.body)], p.slug));
    }
    expect(bad).toEqual([]);
  });

  it("every docs page is classified, and its product links match", () => {
    const dir = fileURLToPath(new URL("../content/docs/", import.meta.url));
    const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : e.name.endsWith(".mdx") ? [join(d, e.name)] : []));
    const bad: string[] = [];
    for (const f of files(dir)) {
      const rel = relative(dir, f);
      expect(DOCS[rel], `classify ${rel} in DOCS`).toBeDefined();
      bad.push(...check(DOCS[rel]!, inlineLinks(readFileSync(f, "utf8")), rel));
    }
    expect(bad).toEqual([]);
  });

  it("the rule itself: a bare /start or the other product's page fails", () => {
    expect(check("agent-computer", ["/start?ref=blog-x", "/host/ghost", "/"], "p")).toHaveLength(3);
    expect(check("selfhost", ["/agent-computer", "/start", "/start?app=byo-project"], "p")).toHaveLength(3);
    expect(check("selfhost", ["/host/ghost?ref=x", "https://podway.io/start?app=listmonk", "/#apps", "/docs/x"], "p")).toEqual([]);
  });
});
