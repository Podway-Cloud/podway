import "server-only";
import { NextResponse } from "next/server";
import { getPodService } from "@/lib/pod-service";
import { editionOss } from "@/lib/session";
import { createLogger } from "@podway/shared/log";

const log = createLogger("api-admin-pods-suspend");

function authed(req: Request): boolean | null {
  const expected = process.env.ADMIN_API_TOKEN;
  if (!expected) return null; // not configured
  return (req.headers.get("authorization") ?? "") === `Bearer ${expected}`;
}

/**
 * ADMIN, MACHINE-CALLABLE suspend / resume: POST { id, action: "suspend" | "resume" } for ONE pod, any owner.
 * The same calls as the backoffice Suspend / Resume buttons (PodService.adminSleep / adminWake), so the pod
 * records the same admin_action event. Same bearer ADMIN_API_TOKEN as /api/admin/pods/delete (owner asked
 * for it to free memory by pausing idle customer pods, 2026-11-22). Cloud only.
 */
export async function POST(req: Request): Promise<Response> {
  if (editionOss()) return NextResponse.json({ error: "not found" }, { status: 404 });
  const ok = authed(req);
  if (ok === null) return NextResponse.json({ error: "ADMIN_API_TOKEN not configured" }, { status: 503 });
  if (!ok) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  let body: { id?: unknown; action?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'body must be JSON: { id, action: "suspend" | "resume" }' }, { status: 400 });
  }
  const id = typeof body?.id === "string" ? body.id.trim() : "";
  const action = body?.action;
  if (!id || (action !== "suspend" && action !== "resume")) {
    return NextResponse.json({ error: 'body must be JSON: { id, action: "suspend" | "resume" }' }, { status: 400 });
  }

  try {
    const svc = getPodService();
    if (action === "suspend") await svc.adminSleep(id);
    else await svc.adminWake(id);
  } catch (e) {
    if ((e as { code?: string })?.code === "not_found") return NextResponse.json({ error: "no such pod" }, { status: 404 });
    log.error("admin_api_pod_suspend_failed", { podId: id, action, err: e });
    return NextResponse.json({ error: e instanceof Error ? e.message : `${action} failed` }, { status: 500 });
  }
  log.info("admin_api_pod_suspend", { podId: id, action });
  return NextResponse.json({ id, action });
}
