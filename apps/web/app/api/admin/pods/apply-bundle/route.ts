import "server-only";
import { NextResponse } from "next/server";
import { getPodService } from "@/lib/pod-service";
import { bundleById, bundleBehind, listBundles } from "@/lib/bundle-manifest";
import { listImages } from "@/lib/image-manifest";
import { sameDigest } from "@/lib/pod-image";
import { normalizeUpdateIds } from "@/lib/admin-update-ids";
import { isTestPod } from "@/lib/fleet";
import { createLogger } from "@podway/shared/log";

const log = createLogger("api-admin-pods-apply-bundle");

function authed(req: Request): boolean | null {
  const expected = process.env.ADMIN_API_TOKEN;
  if (!expected) return null;
  return (req.headers.get("authorization") ?? "") === `Bearer ${expected}`;
}

/**
 * ADMIN, MACHINE-CALLABLE bundle update for TEST pods (fast-ship-loop D4, 2026-11-03): POST
 * { ids, bundleId } runs the SAME server path as the cockpit's quick Update (PodService
 * .startPodBundleUpdate → applyBundle → switch-back on failure) for a NAMED bundle, which may be a
 * `candidate` (not current). So a new bundle can be proven on test:* pods before it is current anywhere.
 * Refuses: a retired bundle, any pod that is not a test pod, a pod whose code is not OLDER than the bundle
 * (the same bundleBehind version rule as everywhere: never an older bundle over newer code), and a web
 * without PODWAY_BUNDLE_BASE_URL.
 */
export async function POST(req: Request): Promise<Response> {
  const ok = authed(req);
  if (ok === null) return NextResponse.json({ error: "ADMIN_API_TOKEN not configured" }, { status: 503 });
  if (!ok) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  let body: { ids?: unknown; bundleId?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "body must be JSON: { ids: string[], bundleId: string }" }, { status: 400 });
  }
  const norm = normalizeUpdateIds(body.ids);
  if ("error" in norm) return NextResponse.json({ error: norm.error }, { status: norm.status });
  const baseUrl = process.env.PODWAY_BUNDLE_BASE_URL;
  if (!baseUrl) return NextResponse.json({ error: "PODWAY_BUNDLE_BASE_URL is not set" }, { status: 503 });
  const bundle = typeof body.bundleId === "string" ? await bundleById(body.bundleId) : null;
  if (!bundle) return NextResponse.json({ error: "no such bundle" }, { status: 404 });
  if (bundle.status === "retired") return NextResponse.json({ error: "bundle is retired" }, { status: 409 });

  const svc = getPodService();
  const pods = await Promise.all(norm.ids.map((id) => svc.adminGetPod(id).catch(() => null)));
  const notTest = norm.ids.filter((id, i) => !pods[i] || !isTestPod(pods[i]!));
  if (notTest.length) return NextResponse.json({ error: `not a test pod: ${notTest.join(", ")}` }, { status: 403 });

  // Never an older bundle over newer code (2026-11-18 downgrade): the named bundle must be newer than
  // what each pod runs, exactly as the cockpit and the night run decide it.
  const [imgs, all] = await Promise.all([listImages(), listBundles()]);
  const notOlder = pods.filter((p) => {
    const i = p!.imageDigest ? imgs.find((x) => sameDigest(x.digest, p!.imageDigest)) : undefined;
    const img = i ? { version: i.version, bundleId: i.bundleId ?? null } : null;
    const runs = p!.bundleId ? all.find((b) => b.id === p!.bundleId)?.version : null;
    return !bundleBehind(p!, img, bundle, runs);
  });
  if (notOlder.length)
    return NextResponse.json({ error: `already on this bundle or newer code: ${notOlder.map((p) => p!.id).join(", ")}` }, { status: 409 });

  const delivery = { id: bundle.id, baseUrl, coreSha256: bundle.coreSha256, parts: bundle.parts.map((p) => ({ name: p.name, sha256: p.sha256 })) };
  for (const p of pods) {
    await svc.startPodBundleUpdate(p!.ownerId, p!.id, delivery);
    log.info("admin_api_bundle_started", { podId: p!.id, bundle: bundle.id });
  }
  return NextResponse.json({ started: norm.ids, bundle: bundle.id, version: bundle.version });
}
