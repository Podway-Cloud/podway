"use client";

import { useState } from "react";
import { ExternalLink, KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";

export const PASSKEY_TIP_KEY = "podway:claude-passkey-tip-dismissed";
/** claude.ai's login has no passkey option (owner screenshot, 2026-11-26); the slow step is the Google login,
 * and Google's own passkey page makes that one tap. */
export const GOOGLE_PASSKEYS_URL = "https://myaccount.google.com/signinoptions/passkeys";

const dismissed = () => {
  try {
    return localStorage.getItem(PASSKEY_TIP_KEY) === "1";
  } catch {
    return false;
  }
};

/** One-time tip after a Claude login was renewed (reconnect / 1-year token): a passkey on the Google account
 * makes the next Claude login one tap (owner, 2026-11-25/26). "Not now" or the link hides it for good. */
export default function ClaudePasskeyTip({ onClose }: { onClose: () => void }) {
  const [hidden, setHidden] = useState(dismissed);
  if (hidden) return null;
  const dismiss = () => {
    try {
      localStorage.setItem(PASSKEY_TIP_KEY, "1");
    } catch {
      /* storage blocked: hides for this visit only */
    }
    setHidden(true);
    onClose();
  };
  return (
    <section
      data-testid="claude-passkey-tip"
      aria-label="Tip"
      className="flex flex-col gap-3 rounded-xl border border-border bg-card px-4 py-3.5"
    >
      <div className="flex gap-2.5">
        <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="flex flex-col gap-1">
          <h2 className="text-sm font-semibold">Sign in faster next time</h2>
          <p className="text-[13px] text-muted-foreground">
            Do you log in to Claude with Google? Add a passkey to your Google account. Next time, logging in takes one
            tap.
          </p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2 pl-[26px]">
        <Button variant="outline" size="sm" asChild>
          <a href={GOOGLE_PASSKEYS_URL} target="_blank" rel="noopener noreferrer" onClick={dismiss}>
            Add a Google passkey <ExternalLink className="size-3.5" aria-hidden />
          </a>
        </Button>
        <Button variant="ghost" size="sm" onClick={dismiss}>
          Not now
        </Button>
      </div>
    </section>
  );
}
