"use client";

import { useEffect, useState } from "react";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { setNightUpdate, setNightUpdateTz } from "@/lib/notification-actions";

const browserTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Settings → Updates: let idle pods update themselves at night (night-update.ts), in a timezone the owner can
 * change (QA F23: it showed "(Asia/Jerusalem)" with no way to fix it). The dashboard learns the browser's zone
 * when none is stored (TimezoneLearner); this picker overrides it. */
export function NightUpdateCard({ initial }: { initial: { on: boolean; tz: string | null } }) {
  const [on, setOn] = useState(initial.on);
  const [tz, setTz] = useState(initial.tz);
  const [zones, setZones] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The IANA list and the browser zone exist only in the browser: filled after mount (no hydration mismatch).
  useEffect(() => {
    setTz((t) => t ?? browserTz());
    const all = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
    setZones(all.includes("UTC") ? all : ["UTC", ...all]);
  }, []);
  const run = (p: Promise<{ error?: string }>, done: () => void) => {
    setBusy(true);
    setError(null);
    void p
      .then((r) => (r.error ? setError(r.error) : done()))
      .finally(() => setBusy(false));
  };
  const toggle = () => {
    const zone = tz ?? browserTz();
    run(setNightUpdate(!on, zone), () => {
      setOn(!on);
      setTz(zone);
    });
  };
  const pickZone = (zone: string) => run(setNightUpdateTz(zone), () => setTz(zone));
  const options = tz && !zones.includes(tz) ? [tz, ...zones] : zones;
  return (
    <section className="overflow-hidden rounded-xl border border-border bg-card">
      {/* No card header: the category page (Settings → this) carries the title and intro. */}
      <div className="flex items-center justify-between gap-4 px-5 py-3.5">
        <div className="min-w-0">
          <div className="text-sm font-medium">Update idle pods overnight</div>
          <p className="text-[12.5px] text-muted-foreground">
            New Podway versions bring fixes. Idle pods install them between 3 and 5 am your time; a busy pod is
            skipped. You get one email.
            <span className="mt-0.5 block text-[12px] text-muted-foreground/80">
              Turn off if a pod runs something that must never restart on its own.
            </span>
          </p>
          {error && <p className="text-[12.5px] text-destructive">{error}</p>}
        </div>
        <Switch checked={on} disabled={busy} onCheckedChange={toggle} aria-label="Update idle pods overnight" />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border/60 px-5 py-3.5">
        <div className="min-w-0">
          <div className="text-sm font-medium">Your timezone</div>
          <p className="text-[12.5px] text-muted-foreground">Decides when 3 am is for overnight updates.</p>
        </div>
        <Select value={tz ?? ""} onValueChange={pickZone} disabled={busy || options.length === 0}>
          <SelectTrigger className="w-[240px] max-w-full" aria-label="Night update timezone">
            <SelectValue placeholder="Your timezone" />
          </SelectTrigger>
          <SelectContent className="max-h-80">
            {options.map((z) => (
              <SelectItem key={z} value={z}>
                {z.replace(/_/g, " ")}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </section>
  );
}
