import type { MetadataRoute } from "next";
import { getAllPosts } from "@/lib/blog";
import { docsSource } from "@/lib/docs-source";
import { HOST_APPS } from "@/lib/host-pages";
import { editionOss } from "@/lib/session";

const BASE = "https://podway.io";

/** Public, indexable routes only — auth-gated (/dashboard, /new, /pending, /pods) and internal
 * (/api, /admin, /preview, /dev-harness) routes are excluded here and disallowed in robots.ts. */
export default function sitemap(): MetadataRoute.Sitemap {
  // Self-host (OSS) has no public podway.cloud marketing surface to advertise — emit nothing rather
  // than list podway.cloud URLs on the owner's own domain. (robots.ts also disallows all in OSS.)
  if (editionOss()) return [];
  // No lastModified on pages without a real edit date: a lastmod of "now" on every fetch teaches
  // crawlers to ignore it. /signin is left out (no search value).
  const staticRoutes: MetadataRoute.Sitemap = [
    { url: BASE, changeFrequency: "weekly", priority: 1 },
    { url: `${BASE}/blog`, changeFrequency: "weekly", priority: 0.8 },
    { url: `${BASE}/agent-computer`, changeFrequency: "weekly", priority: 0.8 },
    { url: `${BASE}/business`, changeFrequency: "weekly", priority: 0.8 },
    { url: `${BASE}/business/shift-log`, changeFrequency: "weekly", priority: 0.5 },
    { url: `${BASE}/compare/pikapods`, lastModified: new Date("2026-12-03"), changeFrequency: "monthly", priority: 0.7 },
    { url: `${BASE}/compare/beam`, lastModified: new Date("2026-12-06"), changeFrequency: "monthly", priority: 0.7 },
    { url: `${BASE}/privacy`, changeFrequency: "yearly", priority: 0.3 },
    { url: `${BASE}/terms`, changeFrequency: "yearly", priority: 0.3 },
    { url: `${BASE}/cookies`, changeFrequency: "yearly", priority: 0.3 },
  ];
  // Per-app hosting pages (/host/<slug>) — one list, the same one the route prerenders.
  const hostPages: MetadataRoute.Sitemap = HOST_APPS.map((a) => ({
    url: `${BASE}/host/${a.slug}`,
    changeFrequency: "monthly",
    priority: 0.8,
  }));
  const posts: MetadataRoute.Sitemap = getAllPosts().map((p) => ({
    url: `${BASE}/blog/${p.slug}`,
    lastModified: new Date(p.updated ?? p.date),
    changeFrequency: "monthly",
    priority: 0.7,
  }));
  const docs: MetadataRoute.Sitemap = docsSource.getPages().map((page) => ({
    url: `${BASE}${page.url}`,
    changeFrequency: "monthly",
    priority: page.url === "/docs" ? 0.8 : 0.65,
  }));
  return [...staticRoutes, ...hostPages, ...docs, ...posts];
}
