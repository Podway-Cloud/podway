import Link from "next/link";
import { FREE_OFFER } from "@/lib/free-offer";
import { ArrowRight, Code2 } from "lucide-react";
import { listEnvironments } from "@/lib/environments";
import { HIDDEN_APPS } from "@/lib/app-catalog";
import { fetchRepoMeta } from "@/lib/github-stars";
import { isProvisioningEnabled } from "@/lib/pod-service";
import { Button } from "@/components/ui/button";
import AppCard, { type CardEntry } from "@/components/app-card";
import DashboardPage from "@/components/dashboard-page";
import FirstPodTrack from "@/components/first-pod-track";
import { freeViewerGb } from "@/components/env-gallery";

/** The empty workspace a new user starts with when they have no app in mind. */
const WORKSPACE_ENV = "byo-project";

/**
 * First pod (sign-in fix 3, design C): a signed-in cloud user with no pods and no app in the link
 * sees ONE recommended start and the 4 most-starred apps instead of the full catalog — the 5 sign-ups
 * who never made a pod (2026-11-10) all landed on the full catalog with no app in mind.
 */
export default async function FirstPodPicker() {
  const all = await listEnvironments();
  const enabled = isProvisioningEnabled();
  const freeGb = await freeViewerGb();
  // Popularity = GitHub stars (the catalog already fetches them, cached 6 h).
  const apps: CardEntry[] = (
    await Promise.all(
      all
        .filter((e) => e.kind === "app" && !HIDDEN_APPS.has(e.name))
        .map(async (e) => ({ ...e, ...(e.sourceUrl ? await fetchRepoMeta(e.sourceUrl) : { stars: null, updatedAt: null }) }) as CardEntry),
    )
  )
    .sort((a, b) => (b.stars ?? 0) - (a.stars ?? 0))
    .slice(0, 4);
  const hasWorkspace = all.some((e) => e.name === WORKSPACE_ENV);

  return (
    <DashboardPage title="Start your first pod" intro={`${FREE_OFFER} Pick one; you can add more later.`} wide>
      <FirstPodTrack>
        <div className="flex flex-col gap-8">
          {hasWorkspace && (
            <section data-choice="workspace" data-env={WORKSPACE_ENV} className="flex flex-col gap-3 rounded-xl border border-border bg-card p-5 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-3">
                <Code2 className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" />
                <div>
                  <p className="font-semibold">An empty workspace for Claude</p>
                  <p className="text-sm text-muted-foreground">Claude gets its own computer. Build anything, connect a repo later.</p>
                </div>
              </div>
              <Button asChild className="w-full sm:w-fit">
                <Link href={`/dashboard/pods/new?env=${WORKSPACE_ENV}`}>Start my workspace</Link>
              </Button>
            </section>
          )}
          {apps.length > 0 && (
            <section className="flex flex-col gap-3">
              <h2 className="text-sm font-semibold text-muted-foreground">Or start a popular app</h2>
              <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                {apps.map((a) => (
                  <li key={a.name} data-choice="app" data-env={a.name}>
                    <AppCard entry={a} enabled={enabled} variant="app" freeGb={freeGb} />
                  </li>
                ))}
              </ul>
            </section>
          )}
          <Link
            href="/dashboard/create?all=1&tab=apps"
            data-choice="catalog"
            className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            See all apps <ArrowRight className="size-3.5" />
          </Link>
        </div>
      </FirstPodTrack>
    </DashboardPage>
  );
}
