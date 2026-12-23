"use client";

import { useSearchParams, usePathname } from "next/navigation";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";

/**
 * Client tab-switcher for the environment marketplace. The grids are rendered on the SERVER
 * (EnvGallery) and passed in as nodes — this component only owns the active-tab state.
 * The active tab is kept in the URL (`?tab=apps`) so it SURVIVES a launch-then-back: tapping a card
 * navigates away, and browser-back returns to the same tab instead of resetting to Workspaces.
 * Styled like the cockpit's underline tabs (variant="line") but a step larger.
 */
export default function EnvTabs({
  workspaces,
  apps,
}: {
  workspaces: React.ReactNode;
  /** "Apps" — self-hosted OSS apps Podway deploys + maintains for you. Omitted (null) on the self-host
   * edition, where docker-compose apps can't run — the Apps tab is then hidden entirely. */
  apps?: React.ReactNode;
}) {
  const params = useSearchParams();
  const pathname = usePathname();
  const tab = params.get("tab") === "apps" && apps != null ? "apps" : "workspaces";
  const onValueChange = (v: string) => {
    const p = new URLSearchParams(params.toString());
    if (v === "workspaces") p.delete("tab");
    else p.set("tab", v);
    const qs = p.toString();
    // Not router.replace: that is a navigation, so the tab waited for the server to render the whole page
    // again (pods, billing, catalog) although both grids are already here. Visitors clicked "Apps" over and
    // over (23 rage-clicks in 14 days, 2026-12-23). replaceState updates useSearchParams at once.
    window.history.replaceState(null, "", qs ? `${pathname}?${qs}` : pathname);
  };
  return (
    <Tabs value={tab} onValueChange={onValueChange} data-testid="env-gallery">
      <TabsList variant="line" className="mb-1 justify-start gap-7">
        <TabsTrigger value="workspaces" className="flex-none px-0 pb-2 text-[17px]">
          Workspaces
        </TabsTrigger>
        {apps != null && (
          <TabsTrigger value="apps" className="flex-none px-0 pb-2 text-[17px]">
            Apps
          </TabsTrigger>
        )}
      </TabsList>
      <TabsContent value="workspaces" className="pt-5">
        {workspaces}
      </TabsContent>
      {apps != null && (
        <TabsContent value="apps" className="pt-5">
          {apps}
        </TabsContent>
      )}
    </Tabs>
  );
}
