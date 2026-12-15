import "server-only";
import { NextResponse } from "next/server";
import { getPodService } from "@/lib/pod-service";
import { editionOss } from "@/lib/session";
import { createLogger } from "@podway/shared/log";

const log = createLogger("api-admin-pods-delete");

function authed(req: Request): boolean | null {
  const expected = process.env.ADMIN_API_TOKEN;
  if (!expected) return null; // not configured
  return (req.headers.get("authorization") ?? "") === `Bearer ${expected}`;
}

/**
 * ADMIN, MACHINE-CALLABLE pod delete: POST { id } deletes ONE pod, any owner.
 *
 * The backoffice Delete is a server action that needs a signed-in browser, so deleting a pod from a script
 * (a stuck scratch pod, a test pod) took an ssh script on the gateway. This is the same call the backoffice
 * makes — PodService.adminDestroy — so it records the same `admin_action` (delete) event on the pod before
 * the delete. Same bearer ADMIN_API_TOKEN as /api/admin/pods/update. One pod per call on purpose: a delete
 * cannot be undone. Cloud only (the self-host owner deletes from their own dashboard).
 */
export async function POST(req: Request): Promise<Response> {
  if (editionOss()) return NextResponse.json({ error: "not found" }, { status: 404 });
  const ok = authed(req);
  if (ok === null) return NextResponse.json({ error: "ADMIN_API_TOKEN not configured" }, { status: 503 });
  if (!ok) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  let id: unknown;
  try {
    id = ((await req.json()) as { id?: unknown })?.id;
  } catch {
    return NextResponse.json({ error: "body must be JSON: { id: string }" }, { status: 400 });
  }
  if (typeof id !== "string" || !id.trim()) return NextResponse.json({ error: "body must be JSON: { id: string }" }, { status: 400 });

  try {
    await getPodService().adminDestroy(id.trim());
  } catch (e) {
    if ((e as { code?: string })?.code === "not_found") return NextResponse.json({ error: "no such pod" }, { status: 404 });
    log.error("admin_api_pod_delete_failed", { podId: id, err: e });
    return NextResponse.json({ error: e instanceof Error ? e.message : "delete failed" }, { status: 500 });
  }
  log.info("admin_api_pod_deleted", { podId: id });
  return NextResponse.json({ deleted: id.trim() });
}
