"use client";

import { useCallback, useEffect, useState } from "react";
import { KeyRound, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/use-confirm";
import { authClient } from "@/lib/auth-client";
import { listMyPasskeys, type MyPasskey } from "@/lib/passkey-actions";

function day(iso: string | null): string {
  return iso ? new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "—";
}

/**
 * Settings → Passkeys (passkey-signin, 2026-11-04). Add a passkey after signing in with GitHub or Google,
 * then sign in with it next time. Remove asks first. The browser and the passkey plugin hold the key
 * material; this card only shows names and dates.
 */
export function PasskeysCard() {
  const [keys, setKeys] = useState<MyPasskey[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Adding a passkey needs a sign-in from the last 24 hours (better-auth's fresh-session check). An older
  // session got "Session is not fresh" before the browser was ever asked — the "fails in Chrome, works in
  // Safari" report was a days-old Chrome session next to a fresh Safari one (2026-11-25).
  const [stale, setStale] = useState(false);
  const { confirm, dialog } = useConfirm();

  const load = useCallback(() => {
    listMyPasskeys()
      .then(setKeys)
      .catch(() => setKeys([]));
  }, []);
  useEffect(load, [load]);

  async function add() {
    setBusy(true);
    setError(null);
    setStale(false);
    try {
      const r = await authClient.passkey.addPasskey();
      if (r?.error && "code" in r.error && r.error.code === "SESSION_NOT_FRESH") {
        setStale(true);
        return;
      }
      // A cancelled browser prompt is not an error worth showing.
      if (r?.error && !/cancel|abort|not allowed/i.test(r.error.message ?? "")) {
        // Show the browser's / server's reason: "please try again" alone hid why it failed (owner, 2026-11-25).
        const why = r.error.message || ("code" in r.error ? r.error.code : "") || (r.error.status ? `error ${r.error.status}` : "");
        console.error("passkey add failed", r.error);
        setError(`The passkey was not added${why ? `: ${why}` : ""}. Please try again.`);
      }
      load();
    } finally {
      setBusy(false);
    }
  }

  async function remove(k: MyPasskey) {
    const ok = await confirm({
      title: `Remove the passkey "${k.name ?? "Passkey"}"?`,
      message: "You can no longer sign in to Podway with it. GitHub and Google still work.",
      confirmLabel: "Remove",
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      const r = await authClient.passkey.deletePasskey({ id: k.id });
      if (r?.error) setError("The passkey was not removed. Please try again.");
      load();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="overflow-hidden rounded-xl border border-border bg-card" data-testid="passkeys-card">
      {dialog}
      <div className="flex items-start justify-between gap-3 px-5 py-4">
        <div className="flex items-start gap-2.5">
          <span className="grid size-9 shrink-0 place-items-center rounded-[10px] border border-border bg-white/[0.04] text-muted-foreground">
            <KeyRound className="size-[18px]" />
          </span>
          <div>
            <h2 className="text-[15.5px] font-semibold">Passkeys</h2>
            <p className="mt-0.5 text-[12.5px] text-muted-foreground">
              Sign in with your fingerprint, face or device PIN. Optional — GitHub and Google sign-in keep working.
            </p>
          </div>
        </div>
        <Button variant="outline" size="sm" onClick={add} disabled={busy} className="shrink-0">
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
          Add a passkey…
        </Button>
      </div>
      {keys && keys.length > 0 && (
        <ul className="border-t border-border/60 px-5">
          {keys.map((k) => (
            <li
              key={k.id}
              className="flex items-center justify-between gap-3 border-t border-border/60 py-3.5 first:border-t-0"
              data-testid="passkey-row"
            >
              <div className="min-w-0">
                <div className="truncate text-[14px] font-medium">{k.name ?? "Passkey"}</div>
                <div className="text-[12.5px] text-muted-foreground">
                  Added {day(k.createdAt)} · Last used {day(k.lastUsedAt)}
                </div>
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => remove(k)}
                className="shrink-0 border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
              >
                Remove…
              </Button>
            </li>
          ))}
        </ul>
      )}
      {stale && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 px-5 py-3" data-testid="passkey-stale">
          <p className="text-[13px] text-muted-foreground">To add a passkey, sign in again first. It keeps your account safe.</p>
          <Button
            variant="outline"
            size="sm"
            className="shrink-0"
            onClick={async () => {
              await authClient.signOut();
              window.location.href = "/signin?next=/dashboard/settings/signin";
            }}
          >
            Sign in again
          </Button>
        </div>
      )}
      {error && <p className="border-t border-border/60 px-5 py-3 text-[13px] text-destructive">{error}</p>}
    </section>
  );
}
