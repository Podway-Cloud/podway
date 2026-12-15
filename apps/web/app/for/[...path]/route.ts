import { NextResponse, type NextRequest } from "next/server";
import { canonicalOrigin } from "@/lib/canonical-origin";
import { resolveForLink } from "@/lib/for-links";

/**
 * `GET /for/<campaign>/<slug>` → 302 to the real page with `ref` + `utm_*` attached (lib/for-links.ts).
 * The redirect target is always a path on this site, built from a fixed table, so this is not an open
 * redirect. The page that loads next is a normal document navigation, so middleware stores the
 * first-touch cookies exactly as it does for a long link. Never indexed, never cached: a share link is
 * for one person.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }): Promise<NextResponse> {
  const { path } = await ctx.params;
  const target = resolveForLink(path ?? []);
  const origin = canonicalOrigin(req.headers);
  if (!target || !origin) {
    return NextResponse.json({ error: "unknown link" }, { status: 404, headers: { "X-Robots-Tag": "noindex" } });
  }
  const res = NextResponse.redirect(new URL(target, origin), 302);
  res.headers.set("X-Robots-Tag", "noindex, nofollow");
  res.headers.set("Cache-Control", "no-store");
  return res;
}
