import DashboardPage from "@/components/dashboard-page";
import { Skeleton, RowSkeleton } from "@/components/ui/skeleton";

/**
 * Instant skeleton for every /admin page. Each one is a force-dynamic server component that awaits its
 * reads (the pods list sweeps every pod's /healthz; boxes dials each box) before painting, so a sidebar
 * click used to leave the previous page frozen with no sign it was heard. Neutral on purpose — a
 * heading and a list of rows fit the tables, the consoles and the detail pages alike.
 */
export default function Loading() {
  return (
    <DashboardPage>
      <div className="flex flex-col gap-2" data-testid="admin-loading">
        <Skeleton className="h-7 w-44" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
      <div>
        {[0, 1, 2, 3, 4].map((i) => (
          <RowSkeleton key={i} />
        ))}
      </div>
    </DashboardPage>
  );
}
