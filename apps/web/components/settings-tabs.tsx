"use client";

import { useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { settingsHref, type SettingsCategoryId } from "@/lib/settings-categories";

/**
 * The account Settings tab bar — the pod cockpit's tab strip, same look (line variant, sideways scroll on a
 * phone with no scrollbar). The tab lives in state; the URL path follows via replaceState (as the cockpit
 * does with ?tab=), so a refresh or a shared link reopens it with no server round trip on a switch.
 */
export function SettingsTabs({
  tabs,
  initial,
}: {
  tabs: { id: SettingsCategoryId; label: string; intro: string; panel: React.ReactNode }[];
  initial: SettingsCategoryId;
}) {
  const [tab, setTab] = useState<string>(initial);
  const select = (v: string) => {
    setTab(v);
    window.history.replaceState(null, "", settingsHref(v as SettingsCategoryId));
  };
  return (
    <Tabs value={tab} onValueChange={select}>
      <div className="mb-4 mt-1 border-t border-border/60 pt-4">
        <TabsList variant="line" className="max-w-full justify-start gap-5 overflow-x-auto overflow-y-clip overscroll-x-contain py-1 [-ms-overflow-style:none] [scrollbar-width:none] [touch-action:pan-x] [&::-webkit-scrollbar]:hidden">
          {tabs.map((t) => (
            <TabsTrigger key={t.id} value={t.id} className="flex-none px-0">
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      {tabs.map((t) => (
        <TabsContent key={t.id} value={t.id} className="space-y-4">
          <p className="text-sm text-muted-foreground">{t.intro}</p>
          {t.panel}
        </TabsContent>
      ))}
    </Tabs>
  );
}
