import "server-only";
import { notFound } from "next/navigation";
import { DrizzlePodStore } from "@podway/control-plane";
import { createAppDb } from "@podway/db";
import { requireUser } from "./session";

/**
 * 404 unless the signed-in user owns pod `slug`. Called from the owner-only pod routes' LAYOUTS, which sit
 * above their loading.tsx: notFound() thrown under a loading/Suspense boundary arrives after the response
 * has started streaming, so the not-found page went out with HTTP 200. Deliberately one row read, no
 * provider reconcile — the page's own getPod (under the skeleton) still does the full read and its own
 * not_found check, so this only decides the status line early.
 */
export async function notFoundUnlessOwner(slug: string): Promise<void> {
  const user = await requireUser();
  const pod = await new DrizzlePodStore(createAppDb()).get(slug);
  if (pod?.ownerId !== user.id) notFound();
}
