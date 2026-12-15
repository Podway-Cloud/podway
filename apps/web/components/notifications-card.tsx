"use client";

import { useState } from "react";
import { Switch } from "@/components/ui/switch";
import { setReminderEmails } from "@/lib/notification-actions";

/** Settings → Notifications: turn login-expiry reminder EMAILS on or off. */
export function NotificationsCard({ initial }: { initial: boolean }) {
  const [on, setOn] = useState(initial);
  const [busy, setBusy] = useState(false);
  const toggle = () => {
    setBusy(true);
    void setReminderEmails(!on)
      .then(() => setOn(!on))
      .finally(() => setBusy(false));
  };
  return (
    <section className="overflow-hidden rounded-xl border border-border bg-card">
      {/* No card header: the category page (Settings → this) carries the title and intro. */}
      <div className="flex items-center justify-between gap-4 px-5 py-3.5">
        <div className="min-w-0">
          <div className="text-sm font-medium">Sign-in reminder emails</div>
          <p className="text-[12.5px] text-muted-foreground">
            Claude and Codex ask you to sign in again every few weeks. We email you 3, 2 and 1 days before, and
            when it happens.
            <span className="mt-0.5 block text-[12px] text-muted-foreground/80">
              Keep on if your pods work while you are away. An expired sign-in stops the agent.
            </span>
            <span className="mt-0.5 block text-[12px] text-muted-foreground/80">
              It also controls the one reminder we send when a new pod is not used after a day.
            </span>
          </p>
        </div>
        <Switch checked={on} disabled={busy} onCheckedChange={toggle} aria-label="Sign-in reminder emails" />
      </div>
    </section>
  );
}
