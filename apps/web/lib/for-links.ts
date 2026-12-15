import { sanitizeRef } from "@podway/shared";
import overrides from "./for-links.json";

/**
 * Readable share links: `podway.io/for/<campaign>/<slug>` (or `/for/<slug>`).
 *
 * The owner asked for links he can paste into an email that read like a name, not a UTM tail
 * (2026-10-26). The route at app/for/[...path] turns one into a 302 to the real destination WITH the
 * `ref` + `utm_*` query the rest of attribution already understands: middleware stores them as the
 * first-touch cookies on the page that loads next, /start records them on the account. Nothing new
 * to persist: the slug IS the id, so a link works the moment it is written down.
 *
 * - `campaign` picks the destination and the utm_source/medium (table below). Unknown campaign →
 *   the generic /start, so a mistyped link still lands somewhere useful.
 * - `slug` is the per-contact part (`daria`, `layer3labs`). ref = `for-<campaign>-<slug>`, which is
 *   what shows up on the account, so the lead can be matched back in the CRM.
 * - for-links.json can pin a specific destination for one link (a blog post, a page) without a
 *   code change; the ref/utm are still added.
 */
export interface ForCampaign {
  /** Destination path; the ref + utm query is appended. */
  dest: string;
  source: string;
  medium: string;
}

export const FOR_CAMPAIGNS: Record<string, ForCampaign> = {
  // Small-business owners who already pay for Claude (email lane).
  smb: { dest: "/start?app=byo-project&size=s", source: "email", medium: "outreach" },
  // AI automation agencies (partner angle): the Apps catalog (n8n was preselected until its removal).
  agency: { dest: "/start?tab=apps", source: "email", medium: "outreach" },
  // Hebrew test: the page first, the owner's WhatsApp/email notes.
  he: { dest: "/business", source: "email", medium: "outreach" },
  // Creators: a vanity link they can say out loud.
  yt: { dest: "/business", source: "youtube", medium: "creator" },
  // Community posts / DMs sent from the owner's own accounts.
  dm: { dest: "/business", source: "dm", medium: "outreach" },
  // Claude Code users (cold email): the page with the free-pod video (owner, 2026-12-15).
  cc: { dest: "/agent-computer", source: "email", medium: "outreach" },
};

const FALLBACK: ForCampaign = { dest: "/start?app=byo-project", source: "link", medium: "share" };

/** Segment charset: the same as a ref, but lowercase-only and short, so links stay readable. 48 chars
 * max keeps `for-<campaign>-<slug>` (≤ 101) under REF_MAX_LEN (128): sanitizeRef would otherwise CUT a
 * longer ref, and the account's ref would no longer match the link. */
const SEGMENT_RE = /^[a-z0-9][a-z0-9_.-]{0,47}$/;

export function parseForPath(segments: readonly string[]): { campaign: string | null; slug: string } | null {
  const parts = segments.map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (parts.length === 0 || parts.length > 2) return null;
  if (!parts.every((p) => SEGMENT_RE.test(p))) return null;
  return parts.length === 2 ? { campaign: parts[0], slug: parts[1] } : { campaign: null, slug: parts[0] };
}

/** The destination path (with ref + utm) for `/for/<campaign>/<slug>`, or null if the path is invalid. */
export function resolveForLink(segments: readonly string[]): string | null {
  const parsed = parseForPath(segments);
  if (!parsed) return null;
  const { campaign, slug } = parsed;
  const key = campaign ? `${campaign}/${slug}` : slug;
  const c = (campaign && FOR_CAMPAIGNS[campaign]) || FALLBACK;
  const pinned = (overrides as Record<string, string>)[key];
  const dest = pinned && pinned.startsWith("/") && !pinned.startsWith("//") ? pinned : c.dest;
  const ref = sanitizeRef(campaign ? `for-${campaign}-${slug}` : `for-${slug}`);
  if (!ref) return null;
  const url = new URL(dest, "https://podway.invalid");
  url.searchParams.set("ref", ref);
  url.searchParams.set("utm_source", c.source);
  url.searchParams.set("utm_medium", c.medium);
  url.searchParams.set("utm_campaign", campaign ?? "link");
  url.searchParams.set("utm_content", slug);
  return url.pathname + url.search;
}
