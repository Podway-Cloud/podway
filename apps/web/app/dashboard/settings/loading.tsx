import DashboardPage from "@/components/dashboard-page";
import { Skeleton } from "@/components/ui/skeleton";

/** Instant skeleton for Settings: the title, the tab strip, then one card. */
export default function Loading() {
  return (
    <DashboardPage>
      <Skeleton className="h-6 w-32" />
      <div className="mt-1 flex gap-5 border-t border-border/60 pt-4">
        {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-5 w-20" />)}
      </div>
      <div className="rounded-xl border border-border/60 p-5">
        <Skeleton className="h-5 w-48" />
        <Skeleton className="mt-2 h-3.5 w-72" />
      </div>
    </DashboardPage>
  );
}
