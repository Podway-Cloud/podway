import DashboardPage from "@/components/dashboard-page";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Instant skeleton for the create-a-pod catalog. EnvGallery is an async server component that awaits
 * listEnvironments() before the grid appears; without this the prior page stayed frozen. Mirror the
 * heading + search and the popular-apps grid.
 */
export default function Loading() {
  return (
    <DashboardPage
      title="Create a pod"
      intro="Pick a ready-made app, or start a workspace for your own project."
      wide
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Skeleton className="h-6 w-32" />
        <Skeleton className="h-9 w-full rounded-md sm:max-w-sm" />
      </div>
      {/* Card grid */}
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,320px),1fr))] gap-4">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <li key={i} className="rounded-xl border border-border p-5">
            <Skeleton className="h-3 w-16" />
            <div className="mt-3 flex items-center gap-2.5">
              <Skeleton className="size-8 rounded-lg" />
              <Skeleton className="h-5 w-24" />
            </div>
            <Skeleton className="mt-3 h-3.5 w-full" />
            <Skeleton className="mt-2 h-3.5 w-3/4" />
            <div className="mt-5 flex justify-end">
              <Skeleton className="h-8 w-28 rounded-md" />
            </div>
          </li>
        ))}
      </ul>
    </DashboardPage>
  );
}
