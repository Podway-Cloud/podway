"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Eye, EyeOff, Loader2, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { fetchGatewayToken } from "@/lib/gateway-token";
import { editKeys, isPasteShortcut, pasteKeys, remoteScreen, specialKeysym, XK } from "@/lib/rfb-keys";
import type RFBType from "@novnc/novnc";

const REDIAL_MS = 1000;
const MAX_REDIALS = 3;
/** Modifiers the pod may still hold from the paste shortcut (noVNC forwarded Ctrl/Cmd before the V):
 * released first, or the pasted text would arrive as Ctrl+letter shortcuts. */
const MODIFIERS = [0xffe3, 0xffe4, 0xffe7, 0xffe8, 0xffeb, 0xffec]; // Control_L/R, Meta_L/R, Super_L/R

/** This browser's time zone and language, so the pod's Chrome matches them (the pod validates both). */
function localeQuery(): string {
  const q = new URLSearchParams();
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz) q.set("tz", tz);
  } catch {
    /* no Intl zone — the pod's default */
  }
  if (navigator.language) q.set("lang", navigator.language);
  return q.toString();
}

/** The gateway's remote sign-in socket for this pod, with the bridge token when cross-origin. */
async function signinUrl(gatewayUrl: string, podId: string, query: string): Promise<string> {
  const base = gatewayUrl === "auto" ? `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}` : gatewayUrl;
  let url = `${base.replace(/\/$/, "")}/pods/${encodeURIComponent(podId)}/remote-signin?${query}`;
  if (gatewayUrl !== "auto") {
    const t = await fetchGatewayToken(podId, "terminal");
    // `__pw_t` mirrors BRIDGE_TOKEN_PARAM in @podway/auth/bridge-token (same as TerminalClient).
    if (t) url += `&__pw_t=${encodeURIComponent(t)}`;
  }
  return url;
}

/**
 * "Sign in through your pod" (agent-credentials: remote sign-in) — for networks that block claude.ai.
 * Full-screen: ONLY the pod's Chrome (noVNC's RFB client, no noVNC UI), sized to this viewport, and a
 * typing box that opens the device's own keyboard and sends each key to the pod. The sign-in returns
 * to the pod by itself; when the agent's auth flips (`connected`) it shows the done state and closes.
 * A dropped socket (the phone switched apps) re-dials by itself; Close stops the pod browser at once.
 */
export function RemoteSigninViewer({
  open,
  onOpenChange,
  gatewayUrl,
  podId,
  connected,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  gatewayUrl: string;
  podId: string;
  connected: boolean;
}) {
  // A state ref, not useRef: the dialog's portal mounts the screen AFTER the first effect runs.
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const rfbRef = useRef<RFBType | null>(null);
  const [state, setState] = useState<"connecting" | "live" | "closed">("connecting");
  // Bumped to dial again. Each dial joins the pod's session, or starts a new one if it has ended.
  const [attempt, setAttempt] = useState(0);
  const fails = useRef(0);
  const [text, setText] = useState("");
  // The typing box carries passwords: hidden unless the owner asks to see it.
  const [showText, setShowText] = useState(false);

  useEffect(() => {
    if (!open || connected || !el) return;
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    setState("connecting");
    void (async () => {
      const { default: RFB } = await import("@novnc/novnc");
      const { w, h, s } = remoteScreen(el.clientWidth, el.clientHeight, window.devicePixelRatio);
      const url = await signinUrl(gatewayUrl, podId, `w=${w}&h=${h}&s=${s}&${localeQuery()}`);
      if (cancelled) return;
      const rfb = new RFB(el, url);
      rfb.scaleViewport = true;
      rfb.resizeSession = false;
      rfb.background = "transparent";
      rfb.addEventListener("connect", () => {
        fails.current = 0;
        setState("live");
      });
      rfb.addEventListener("disconnect", () => {
        rfbRef.current = null;
        if (cancelled) return;
        // The phone left (an app switch, a network change) or the pod's session ended: dial again, no
        // "Start again" step. Only a run of dials that never connect stops and asks.
        if (++fails.current > MAX_REDIALS) return setState("closed");
        setState("connecting");
        retry = setTimeout(() => setAttempt((a) => a + 1), REDIAL_MS);
      });
      rfbRef.current = rfb;
    })().catch(() => !cancelled && setState("closed"));
    return () => {
      cancelled = true;
      clearTimeout(retry);
      rfbRef.current?.disconnect();
      rfbRef.current = null;
    };
  }, [open, connected, el, gatewayUrl, podId, attempt]);

  // Back from another app: a phone may have dropped the socket without telling us — dial at once.
  useEffect(() => {
    if (!open || connected) return;
    const onVisible = () => {
      if (document.visibilityState !== "visible" || rfbRef.current) return;
      fails.current = 0;
      setAttempt((a) => a + 1);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [open, connected]);

  // The owner's Close ends the pod browser now (`?stop=1`), not after the pod's no-viewer grace.
  const close = (next: boolean) => {
    if (!next && !connected) {
      void signinUrl(gatewayUrl, podId, "stop=1")
        .then((u) => {
          const ws = new WebSocket(u);
          ws.onerror = () => {};
        })
        .catch(() => {});
    }
    onOpenChange(next);
  };

  // Signed in: show it, then close (the pod stops its browser on its own).
  useEffect(() => {
    if (!open || !connected) return;
    const t = setTimeout(() => onOpenChange(false), 2500);
    return () => clearTimeout(t);
  }, [open, connected, onOpenChange]);

  const send = (keys: number[]) => {
    for (const k of keys) rfbRef.current?.sendKey(k, null);
  };

  // Paste onto the pod screen (Cmd/Ctrl+V, or the browser's own Paste): this device's clipboard text
  // is TYPED into the pod. noVNC would forward the shortcut as keys and swallow the paste event, so
  // the shortcut is kept from it (capture phase) and the browser's paste event delivers the text.
  // The typing box sits outside the screen and pastes through its own onChange.
  useEffect(() => {
    if (!el) return;
    const onKey = (e: KeyboardEvent) => {
      if (isPasteShortcut(e)) e.stopPropagation();
    };
    const onPaste = (e: ClipboardEvent) => {
      e.preventDefault();
      const rfb = rfbRef.current;
      const t = e.clipboardData?.getData("text/plain") ?? "";
      if (!t || !rfb) return;
      for (const k of MODIFIERS) rfb.sendKey(k, null, false);
      for (const k of pasteKeys(t)) rfb.sendKey(k, null);
    };
    el.addEventListener("keydown", onKey, true);
    el.addEventListener("paste", onPaste);
    return () => {
      el.removeEventListener("keydown", onKey, true);
      el.removeEventListener("paste", onPaste);
    };
  }, [el]);

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent
        showCloseButton={false}
        onOpenAutoFocus={(e) => e.preventDefault()}
        className="top-[var(--vv-top,0px)] left-0 flex h-[var(--vv-height,100svh)] max-h-none w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none border-0 p-0 sm:max-w-none"
      >
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border/60 px-4">
          <DialogTitle className="text-sm font-semibold">Sign in to Claude</DialogTitle>
          <Button variant="ghost" size="sm" className="ml-auto" onClick={() => close(false)}>
            Close
          </Button>
        </div>
        <DialogDescription className="flex shrink-0 items-start gap-1.5 border-b border-border/60 bg-white/[0.02] px-4 py-1.5 text-[12px] text-muted-foreground">
          <ShieldCheck aria-hidden className="mt-0.5 size-3.5 shrink-0 text-success" />
          <span>
            This browser runs on <b className="font-semibold text-foreground">your pod</b>, not on this phone. It closes
            by itself after sign-in.
          </span>
        </DialogDescription>

        <div className="relative min-h-0 flex-1 bg-white/[0.02]">
          {connected ? (
            <div className="absolute inset-0 grid place-items-center text-center">
              <div>
                <Check aria-hidden className="mx-auto size-10 text-success" />
                <p className="mt-1.5 text-lg font-semibold">Claude is connected</p>
                <p className="mt-1 text-[13px] text-muted-foreground">Closing the pod browser…</p>
              </div>
            </div>
          ) : (
            <>
              <div ref={setEl} data-testid="remote-signin-screen" className="absolute inset-0" />
              {state !== "live" && (
                <div className="absolute inset-0 grid place-items-center text-center text-sm">
                  {state === "connecting" ? (
                    <p className="flex items-center gap-2 text-muted-foreground">
                      <Loader2 className="size-4 animate-spin" /> Starting the browser on your pod…
                    </p>
                  ) : (
                    <div className="flex flex-col items-center gap-3">
                      <p className="text-muted-foreground">Can&rsquo;t reach the browser on your pod.</p>
                      <Button
                        variant="outline"
                        onClick={() => {
                          fails.current = 0;
                          setAttempt((a) => a + 1);
                        }}
                      >
                        Try again
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {!connected && (
          <form
            className="flex shrink-0 items-center gap-2 border-t border-border/60 px-3 py-2.5"
            onSubmit={(e) => {
              e.preventDefault();
              send([XK.Return]);
              setText("");
            }}
          >
            {/* ph-no-capture: the eye can turn this into plain text — session replay never records it. */}
            <div className="ph-no-capture relative min-w-0 flex-1">
              <input
                aria-label="Type into the pod browser"
                placeholder="Tap to type…"
                value={text}
                type={showText ? "text" : "password"}
                // A password manager on the phone can fill it; the pod's page gets it as typed keys.
                autoComplete="current-password"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                onChange={(e) => {
                  send(editKeys(text, e.target.value));
                  setText(e.target.value);
                }}
                onKeyDown={(e) => {
                  const k = specialKeysym(e.key);
                  if (k === XK.Tab) {
                    e.preventDefault();
                    send([k]);
                  } else if (e.key === "Backspace" && text === "") send([XK.BackSpace]);
                }}
                className="w-full rounded-md border border-border bg-transparent py-2 pr-9 pl-3 text-base outline-none placeholder:text-muted-foreground focus:border-primary"
              />
              <button
                type="button"
                aria-label={showText ? "Hide text" : "Show text"}
                aria-pressed={showText}
                onClick={() => setShowText((v) => !v)}
                className="absolute inset-y-0 right-0 flex items-center px-2.5 text-muted-foreground transition-colors hover:text-foreground"
              >
                {showText ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            <Button type="submit" disabled={state !== "live"}>
              Enter
            </Button>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
