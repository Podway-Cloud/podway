import DashboardPage from "@/components/dashboard-page";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Instant skeleton for the admin pod page: its first render reconciles the pod with the provider and
 * reads health, box stats and the image manifest. Mirrors the real header, the five-tab bar and the
 * Overview tiles so the frame does not jump when the page lands. Tab switches after that are
 * client-side (admin-pod-tabs.tsx) and never show this.
 */
export default function Loading() {
  return (
    <DashboardPage backHref="/admin/pods" backLabel="Pods">
      <div className="flex flex-col gap-2" data-testid="admin-pod-loading">
        <Skeleton className="h-7 w-48" />
        <div className="flex items-center gap-2">
          <Skeleton className="h-5 w-16 rounded-md" />
          <Skeleton className="h-4 w-64 max-w-[60vw]" />
        </div>
      </div>
      <div className="flex gap-5 border-b border-border/60 pb-2.5">
        {["w-16", "w-12", "w-14", "w-11", "w-14"].map((w, i) => (
          <Skeleton key={i} className={`h-4 ${w}`} />
        ))}
      </div>
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex flex-col gap-1.5 rounded-xl border border-border/60 px-3 py-2.5">
            <Skeleton className="h-3 w-14" />
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-3 w-24" />
          </div>
        ))}
      </div>
    </DashboardPage>
  );
}
