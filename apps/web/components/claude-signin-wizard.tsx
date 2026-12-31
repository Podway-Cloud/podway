"use client";

import { CodexMethodSwitch, ConnectAgent, ConnectHeader } from "@/components/connect-agent";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { qk } from "@/lib/query-keys";
import { getAgentStates } from "@/lib/api-fetch";
import { getPodAuthUrl, reconnectAgent, sendAgentSigninCode } from "@/lib/actions";
import { connectAgent } from "@/lib/connect-agent-client";
import { signinDone, signinValue } from "@/lib/agent-signin-flow";
import { trackSigninResult } from "@/lib/track";
import { PASTE_TIMEOUT_MS, pasteFailMessage, trackPaste, type PasteFail } from "@/lib/paste-outcome";
import { parseCodexCallback } from "@podway/shared/codex-callback";
import { Button } from "@/components/ui/button";

/**
 * Full-page takeover for Claude sign-in / reconnect (agent-control-wizards). The cockpit early-returns
 * this — like PodUpdating — when the owner starts a sign-in or hits Reconnect, so the one
 * step that matters gets the whole view. Self-contained: it reads the SAME `qk.agents` cache the card
 * polls (so it stays in sync + shares the poll), finds this agent's OAuth `authUrl`, takes the pasted
 * code, and returns to the cockpit automatically once the agent reports `authed`.
 */
export default function ClaudeSigninWizard({
  slug,
  agentId = "claude-code",
  mode,
  onClose,
  onComplete,
}: {
  slug: string;
  agentId?: string;
  mode: "signin" | "reconnect";
  onClose: () => void;
  /** Success advances the ProviderAuthWizard step (which owns the page chrome); onClose aborts the flow. */
  onComplete?: () => void;
}) {
  const queryClient = useQueryClient();
  const { data: agents } = useQuery({
    queryKey: qk.agents(slug),
    queryFn: () => getAgentStates(slug),
    refetchInterval: 3_000, // fast while a sign-in is in flight
  });
  const agent = agents?.find((a) => a.id === agentId);
  // Has the agent poll resolved at least once? Before it does, every field reads empty — a phantom
  // "not signed in" frame that must not count (a cold load into ?wiz=reconnect bounced shut, 2026-09-13).
  const agentsLoaded = agents !== undefined;
  const st = agent?.authState;
  const authed = st?.state === "signed-in";
  // The persisted pod row can carry Claude's link when the live scrape lags (makore.app dev, 2026-08-26).
  const { data: rowAuthUrl } = useQuery({
    queryKey: ["pod", slug, "authUrl"],
    queryFn: () => getPodAuthUrl(slug),
    refetchInterval: 3_000,
    enabled: agentId !== "codex",
  });
  const polled = agent?.authUrl ?? (agentId !== "codex" ? rowAuthUrl ?? null : null);
  const [sticky, setSticky] = useState<string | null>(null);
  // Set once this wizard has a link. The pod ends a login nobody finished; the link it printed is then dead.
  const [hadLink, setHadLink] = useState(false);
  const { value: authUrl, ended } = signinValue(st, polled, sticky, hadLink && agent?.connected === false);
  useEffect(() => {
    if (ended) setSticky(null); // a dead value must never come back
    else if (authUrl && authUrl !== sticky) setSticky(authUrl);
  }, [authUrl, ended, sticky]);
  const isCodex = agentId === "codex";
  const expiresAt = st?.state === "login-pending" ? st.expiresAt : null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!isCodex || expiresAt == null) return;
    const t = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(t);
  }, [isCodex, expiresAt]);
  const minsLeft = expiresAt != null ? Math.max(0, Math.ceil((expiresAt - now) / 60_000)) : null;

  const [code, setCode] = useState("");
  // Step 1 of the Connect layout: the link was opened (resets when a new link arrives). Kept per link
  // across a reload, like the set-up page, so coming back after a reload lands on "Paste the code from Claude".
  const openedKey = `podway:signin-link-opened:${slug}:${authUrl ?? ""}`;
  const [opened, setOpenedState] = useState(false);
  useEffect(() => {
    try {
      setOpenedState(!!authUrl && sessionStorage.getItem(openedKey) === "1");
    } catch {
      setOpenedState(false);
    }
  }, [openedKey, authUrl]);
  const setOpened = (v: boolean) => {
    setOpenedState(v);
    try {
      if (v) sessionStorage.setItem(openedKey, "1");
    } catch {
      /* best-effort */
    }
  };
  const [sent, setSent] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Why the pod refused a pasted Codex link (state_mismatch, expired, invalid…), shown in step 2. */
  const [linkError, setLinkError] = useState<string | null>(null);
  /** The result of the last paste when it failed (rejected / expired / timeout), shown with "Get a new link". */
  const [pasteFail, setPasteFail] = useState<PasteFail | null>(null);
  /** The link the last paste answered; a different link arriving while it signs in = the code was rejected. */
  const pastedFor = useRef<string | null>(null);
  const trackAgent = agentId === "codex" ? "codex" : "claude";
  // Reconnect / "Get a new code": the action returns once the pod SHOWS a new value (or errors).
  const [preparing, setPreparing] = useState(mode === "reconnect");
  const didReconnect = useRef(false);
  // Codex: "With a link" (browser) unless the owner or a phone chose "With a code"; a new code/link keeps the choice.
  const codexLogin = useRef<"browser" | "device">("browser");
  const freshLogin = (kind?: "browser" | "device") => {
    if (kind) codexLogin.current = kind;
    setPreparing(true);
    setError(null);
    setLinkError(null);
    setPasteFail(null);
    pastedFor.current = null;
    setSent(false);
    setSigningIn(false);
    setCode("");
    void reconnectAgent(slug, agentId, codexLogin.current)
      .then((r) => {
        if (r?.error) setError(`Couldn't get a new sign-in: ${r.error}`);
      })
      .finally(async () => {
        // Refetch BEFORE leaving "preparing": a poll from mid-restart still holds the old login's "ended", and
        // one frame of it read as a fresh failure.
        await queryClient.invalidateQueries({ queryKey: qk.agents(slug) }).catch(() => undefined);
        setPreparing(false);
      });
  };
  // Phones lead with the device code (owner, 2026-11-24): copying an error page's address is hard there.
  const [phone, setPhone] = useState(false);
  const didPhone = useRef(false);
  useEffect(() => setPhone(isPhone()), []);
  useEffect(() => {
    if (mode !== "reconnect" || didReconnect.current) return;
    didReconnect.current = true;
    didPhone.current = true;
    freshLogin(isCodex && isPhone() ? "device" : undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A link/code this wizard SHOWED the owner. Once he has one, a login that ends is his to restart: starting another
  // behind his back flashed "Starting sign-in…" and swapped the link he had open for a new one (dedistock.com,
  // 2026-12-01).
  const shownLink = useRef(false);

  // "Sign in": a pod runs no agent and no login until the owner asks, so ask now. The answer carries the link; on
  // a pod whose login already runs this does nothing.
  const [connecting, setConnecting] = useState(mode === "signin");
  const didConnect = useRef(false);
  useEffect(() => {
    if (mode !== "signin" || didConnect.current) return;
    didConnect.current = true;
    void connectAgent(slug, agentId, isCodex && isPhone() ? "device" : "browser")
      .then(async (r) => {
        if (r.error) setError(`Couldn't start the sign-in: ${r.error}`);
        // Refetch first: the cached state is still the one from before the login started.
        await queryClient.invalidateQueries({ queryKey: qk.agents(slug) }).catch(() => undefined);
        if (r.authUrl) {
          if (!r.authUrl.startsWith("https://")) codexLogin.current = "device";
          setSticky(r.authUrl);
        }
      })
      .finally(() => setConnecting(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!authUrl || ended || preparing || connecting) return;
    shownLink.current = true;
    setHadLink(true);
  }, [authUrl, ended, preparing, connecting]);
  const [waited, setWaited] = useState(0);
  const waiting = !authUrl && !ended;
  useEffect(() => {
    if (!waiting) return;
    setWaited(0);
    const t = window.setInterval(() => setWaited((n) => n + 1), 1_000);
    return () => window.clearInterval(t);
  }, [waiting]);

  // "Sign in" that finds only a dead login from before (a killed or timed-out attempt): start a fresh one at
  // once instead of showing "That sign-in ended" for a sign-in the owner did not start (owner, 2026-11-11).
  const didRestartEnded = useRef(false);
  useEffect(() => {
    if (mode !== "signin" || !ended || preparing || connecting || didRestartEnded.current || shownLink.current) return;
    didRestartEnded.current = true;
    freshLogin();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, ended, preparing, connecting]);

  // "Sign in" on a phone finds the pod's default browser login: switch it to a device code once.
  const phoneSwitch = isCodex && phone && !didPhone.current && !!authUrl?.startsWith("https://");
  useEffect(() => {
    if (!phoneSwitch || preparing) return;
    didPhone.current = true;
    freshLogin("device");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phoneSwitch, preparing]);

  // Close only on signed-in, and only after a not-signed-in frame (lib/agent-signin-flow.ts).
  const sawNotSignedIn = useRef(mode !== "reconnect");
  useEffect(() => {
    if (!agentsLoaded || !st) return;
    if (st.state !== "signed-in") sawNotSignedIn.current = true;
    if (signinDone(st, sawNotSignedIn.current)) {
      if (pastedFor.current !== null) trackPaste("ok", agentId === "codex" ? "codex" : "claude");
      trackSigninResult("success", { agent: agentId === "codex" ? "codex" : "claude", plan: null });
      (onComplete ?? onClose)();
    }
  }, [agentsLoaded, st, onComplete, onClose, agentId]);

  // Stall recovery. A DEAD (bare-shell) agent — e.g. after `/logout`, or a crash — produces NO
  // sign-in link, and signin mode (unlike reconnect) never restarts it, so the wizard would hang on
  // "Getting the sign-in link…" forever (velsa, 2026-08-25). If no authUrl has appeared after a few
  // seconds (and we aren't already preparing/signing-in), respawn the agent into /login + drive its
  // menu — the same recovery reconnect uses. Fires once; the capture then surfaces the URL next poll.
  const didRecover = useRef(false);
  useEffect(() => {
    if (authUrl || authed || ended || signingIn || preparing || connecting || didRecover.current) return;
    const t = window.setTimeout(() => {
      if (didRecover.current) return;
      didRecover.current = true;
      void reconnectAgent(slug, agentId, codexLogin.current).finally(() => {
        void queryClient.invalidateQueries({ queryKey: qk.agents(slug) });
      });
    }, 8_000);
    return () => window.clearTimeout(t);
  }, [authUrl, authed, ended, signingIn, preparing, connecting, slug, agentId, queryClient]);

  // A paste gets a result within 30 s (activation funnel, 2026-12): signed in (the effect above), a specific
  // failure, or a timeout with one next step. Never a spinner the owner gives up on.
  const failPaste = (fail: PasteFail, reason?: string) => {
    trackPaste(fail, trackAgent, reason);
    trackSigninResult("fail", { agent: trackAgent, reason: reason ?? fail });
    pastedFor.current = null;
    setPasteFail(fail);
    setSigningIn(false);
    setSent(false);
    setCode("");
  };
  useEffect(() => {
    if (!signingIn) return;
    const t = window.setTimeout(() => failPaste("timeout"), PASTE_TIMEOUT_MS);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signingIn]);
  // Claude answers a rejected code with a NEW link: the old one is spent.
  useEffect(() => {
    if (signingIn && pastedFor.current && authUrl && authUrl !== pastedFor.current) failPaste("rejected", "new-link");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signingIn, authUrl]);
  // The login ended while the code was on its way: the link expired.
  useEffect(() => {
    if (signingIn && pastedFor.current && ended) failPaste("expired");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signingIn, ended]);

  const submit = (pasted?: string) => {
    const c = (pasted ?? code).trim();
    if (!c) return;
    // A Codex link is checked here first, so a wrong paste says so at once (the pod checks it again).
    if (isCodex && !parseCodexCallback(c)) {
      setLinkError("invalid");
      trackSigninResult("fail", { agent: "codex", reason: "send", error: "invalid" });
      trackPaste("rejected", "codex", "invalid");
      return;
    }
    pastedFor.current = authUrl ?? "";
    setSent(true);
    setSigningIn(true);
    setError(null);
    setLinkError(null);
    setPasteFail(null);
    void sendAgentSigninCode(slug, agentId, c).then((r) => {
      if (r?.error && isCodex) {
        pastedFor.current = null;
        setLinkError(r.error);
        trackSigninResult("fail", { agent: "codex", reason: "send", error: r.error });
        trackPaste(/expired/.test(r.error) ? "expired" : "rejected", "codex", r.error);
        setSigningIn(false);
        setSent(false);
        return;
      }
      if (r?.error) {
        if (/expired/.test(r.error)) return failPaste("expired");
        pastedFor.current = null;
        trackPaste("rejected", "claude", "send");
        setError(`Couldn't send the code: ${r.error}`);
        trackSigninResult("fail", { agent: agentId === "codex" ? "codex" : "claude", reason: "send", error: r.error });
        setSigningIn(false);
        setSent(false);
        return;
      }
      void queryClient.invalidateQueries({ queryKey: qk.agents(slug) });
    });
  };

  return (
    <div className="flex flex-col gap-4">
      {error && (
        <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[13px] text-destructive">
          {error}
        </p>
      )}
      {/* A sign-in the owner just (re)started is never "ended": the old, killed login's state lingers
          until the pod shows the new one (owner, 2026-11-11). */}
      {ended && !preparing && !signingIn && (mode === "reconnect" || didRestartEnded.current || shownLink.current) ? (
        <div className="flex flex-col gap-3 rounded-lg border border-warning/40 bg-warning/10 px-4 py-3">
          <span role="alert" data-testid={pasteFail === "expired" ? "paste-result" : undefined} data-outcome={pasteFail ?? undefined} className="text-[13.5px] text-warning">
            {pasteFail === "expired"
              ? pasteFailMessage("expired", trackAgent)
              : <>That sign-in ended before it finished. Its {isCodex && codexLogin.current === "device" ? "code" : "link"} no longer works.</>}
          </span>
          <Button size="sm" className="self-start" onClick={() => freshLogin()}>
            Get a new {isCodex && codexLogin.current === "device" ? "code" : "link"}
          </Button>
        </div>
      ) : (
        <>
          {/* The same Connect steps as the set-up page (create-wizard-v1). While a fresh sign-in is being
              prepared, the steps show "Getting your sign-in link…". */}
          {isCodex && (preparing || !authUrl || phoneSwitch) ? (
            // A visible answer at once while the pod starts the login (it takes a few seconds).
            <div className="flex flex-col gap-4">
              <ConnectHeader brand="codex" reconnect={mode === "reconnect"} />
              {/* The switch stays in place while the chosen login starts, so a switch never makes it vanish. */}
              <CodexMethodSwitch value={phoneSwitch || (phone && !didPhone.current) ? "device" : codexLogin.current} onChange={() => {}} disabled />
              {/* Never a spinner under "Couldn't start the sign-in". */}
              {!error && (
                <p role="status" className="flex items-center gap-2 text-[13.5px] text-muted-foreground">
                  <Loader2 className="size-4 shrink-0 animate-spin" /> Starting sign-in…
                </p>
              )}
            </div>
          ) : isCodex && authUrl?.startsWith("https://") ? (
            <ConnectAgent
              agent="codex"
              deviceCode={null}
              browser={{
                context: mode === "reconnect" ? "reconnect" : "setup",
                authUrl,
                linkOpened: opened,
                onOpenLink: () => setOpened(true),
                code,
                onCode: setCode,
                onSubmit: submit,
                submitting: signingIn,
                submitted: sent,
                sendError: linkError,
                rejected: pasteFail,
                onNewLink: () => freshLogin(),
                onUseCode: () => freshLogin("device"),
              }}
            />
          ) : isCodex ? (
            <ConnectAgent
              agent="codex"
              context={mode === "reconnect" ? "reconnect" : "setup"}
              deviceCode={authUrl}
              expiresInMin={minsLeft}
              onNewLink={() => freshLogin()}
              onUseLink={() => freshLogin("browser")}
            />
          ) : (
            <ConnectAgent
              agent="claude"
              context={mode === "reconnect" ? "reconnect" : "setup"}
              authUrl={preparing ? null : authUrl}
              waitingSeconds={waited}
              linkOpened={opened}
              onOpenLink={() => setOpened(true)}
              code={code}
              onCode={setCode}
              onSubmit={submit}
              submitting={signingIn}
              submitted={sent}
              rejected={pasteFail}
              onNewLink={() => freshLogin()}
            />
          )}
          {signingIn && (
            <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
              <Loader2 className="size-3.5 shrink-0 animate-spin" />
              Signing in… This returns to your pod when it&rsquo;s ready.
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** A touch or narrow screen: where copying an address bar is hard, so the device code comes first. */
function isPhone(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse), (max-width: 640px)").matches;
}
