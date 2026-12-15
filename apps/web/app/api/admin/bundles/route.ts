import "server-only";
import { NextResponse } from "next/server";
import { recordBundle, currentBundle, listBundles, retireBundle } from "@/lib/bundle-manifest";
import { createLogger } from "@podway/shared/log";

/**
 * App-bundle manifest API (fast-ship-loop D4), for scripts/incus/record-bundle.sh — a machine caller with
 * the ADMIN_API_TOKEN bearer, like /api/admin/images. GET: the current bundle (its toSha bounds the next
 * changelog). POST: record a built bundle; it becomes current.
 */
const log = createLogger("api-admin-bundles");

function authed(req: Request): boolean | null {
  const expected = process.env.ADMIN_API_TOKEN;
  if (!expected) return null;
  return (req.headers.get("authorization") ?? "") === `Bearer ${expected}`;
}

function refuse(ok: boolean | null): Response | null {
  if (ok === null) return NextResponse.json({ error: "ADMIN_API_TOKEN not configured" }, { status: 503 });
  if (!ok) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return null;
}

export async function GET(req: Request): Promise<Response> {
  const no = refuse(authed(req));
  if (no) return no;
  // `?versions=1`: every version a bundle holds, in the shape record-image.sh already parses, so an image
  // never takes a number a bundle has (one version sequence for both, owner 2026-11-02).
  if (new URL(req.url).searchParams.get("versions")) {
    return NextResponse.json({ releases: (await listBundles()).filter((b) => b.version).map((b) => ({ version: b.version })) });
  }
  const cur = await currentBundle();
  return NextResponse.json({ current: cur ? { id: cur.id, version: cur.version, toSha: cur.toSha } : null });
}

export async function POST(req: Request): Promise<Response> {
  const no = refuse(authed(req));
  if (no) return no;
  let b: Record<string, unknown>;
  try {
    b = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }
  const str = (k: string) => (typeof b[k] === "string" && (b[k] as string).trim() ? (b[k] as string).trim() : null);
  // { id, retire: true }: pull a bad bundle for good (never current, offered or auto-applied again).
  if (b.retire === true) {
    try {
      const row = await retireBundle(str("id") ?? "");
      if (!row) return NextResponse.json({ error: "no such bundle" }, { status: 404 });
      log.warn("bundle_retired", { id: row.id, version: row.version });
      return NextResponse.json({ ok: true, id: row.id, status: row.status });
    } catch (e) {
      return NextResponse.json({ error: (e as Error).message }, { status: 400 });
    }
  }
  const core = b.core as { sha256?: unknown; bytes?: unknown } | undefined;
  const parts = Array.isArray(b.parts) ? (b.parts as { name: string; sha256: string; bytes: number }[]) : [];
  try {
    const row = await recordBundle({
      id: str("id") ?? "",
      coreSha256: typeof core?.sha256 === "string" ? core.sha256 : "",
      parts: parts.map((p) => ({ name: String(p.name), sha256: String(p.sha256), bytes: Number(p.bytes) || 0 })),
      cli: (b.cli as { claudeCode: string; codex: string } | null) ?? null,
      toSha: str("toSha"),
      summary: str("summary"),
      notes: str("notes"),
      requiresImageMin: str("requiresImageMin"),
      sizeBytes: (Number(core?.bytes) || 0) + parts.reduce((n, p) => n + (Number(p.bytes) || 0), 0),
      builtAt: str("builtAt") ? new Date(str("builtAt") as string) : null,
      promote: b.promote !== false,
    });
    log.info("bundle_recorded", { id: row.id, version: row.version });
    return NextResponse.json({ ok: true, id: row.id, version: row.version, status: row.status });
  } catch (e) {
    const msg = (e as Error).message;
    // Validation errors are the caller's fault (400); anything else is ours.
    const bad = /must be|bad part|retired/.test(msg);
    log[bad ? "warn" : "error"]("bundle_record_failed", { message: msg });
    return NextResponse.json({ error: bad ? msg : "record failed" }, { status: bad ? 400 : 500 });
  }
}
