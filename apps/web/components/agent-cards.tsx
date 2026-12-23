"use client";

import { claudeNeverSignedIn } from "@/lib/pod-visual-state";
import { useEffect, useRef, useState } from "react";
import { AlertCircle, ArrowUpRight, CheckCircle2, Circle, Info, Loader2, RefreshCw, X } from "lucide-react";
import { AgentLogo } from "@/components/agent-logo";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { CodexPairPanel } from "@/components/codex-pair-panel";
import { CodexContinueSession } from "@/components/codex-continue-session";
import { SettingRow } from "@/components/setting-row";
import { RowSkeleton } from "@/components/ui/skeleton";
import { useConfirm } from "@/components/ui/use-confirm";
import { SESSION_INTERRUPT_WARNING } from "@/lib/pod-copy";
import { useQuery, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { qk } from "@/lib/query-keys";
import {
  addPodAgent,
  restoreRemoteControl,
  revertToSubscription,
  getAgentStates,
  getCodexRcActive,
  getCodexDevices,
  setCodexRc,
  forgetCodexDevice,
} from "@/lib/actions";

const LABELS: Record<string, string> = { "claude-code": "Claude", codex: "Codex" };
const label = (a: string) => LABELS[a] ?? a;

/** Surface the "reconnect soon" affordance this far ahead of a login's hard expiry — matches the
 * dashboard ribbon window (pod-visual-state.ts) so the card and the ribbon agree. */
const EXPIRING_SOON_MS = 7 * 24 * 60 * 60 * 1000;

import {
  agentCardState,
  agentProgress,
  anyAgentOp,
  markAgentOp,
  orgPlanRcOff,
  readAgentOp,
  writeAgentOp,
  ORG_RC_ADMIN_URL,
  type CardState,
  type LiveAgent,
  type ProgressStep,
} from "@/lib/agent-card-state";


function Dot({ tone }: { tone: "ok" | "warn" | "bad" | "spin" | "mute" }) {
  if (tone === "spin") return <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />;
  const cls =
    tone === "ok"
      ? "bg-success shadow-[0_0_6px_var(--success)]"
      : tone === "warn"
        ? "bg-warning"
        : tone === "bad"
          ? "bg-destructive"
          : "bg-muted-foreground/50";
  return <span className={`size-2 shrink-0 rounded-full ${cls}`} aria-hidden />;
}

/** Design B (owner, 2026-11-12): one compact, forward-only line while a sign-in/reconnect/restart runs. */
function AgentSteps({ step, failed }: { step: ProgressStep; failed: boolean }) {
  const names = ["Sign in", "Start", "Connect"];
  return (
    <ol data-testid="agent-steps" className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px] text-muted-foreground">
      {names.map((n, i) => {
        const state = i < step ? "done" : i === step ? (failed ? "failed" : "now") : "todo";
        return (
          <li key={n} data-state={state} className={`flex items-center gap-1 ${state === "now" ? "text-foreground" : ""}`}>
            {i > 0 && <span aria-hidden className="mr-0.5 h-px w-2.5 bg-border" />}
            {state === "done" ? (
              <CheckCircle2 className="size-3.5 text-success" aria-hidden />
            ) : state === "now" ? (
              <Loader2 className="size-3.5 animate-spin" aria-hidden />
            ) : state === "failed" ? (
              <AlertCircle className="size-3.5 text-destructive" aria-hidden />
            ) : (
              <Circle className="size-3.5" aria-hidden />
            )}
            {n}
          </li>
        );
      })}
    </ol>
  );
}

/**
 * The ready-state's per-agent stack (multi-agent redesign, 2026-07-28). One card
 * per agent the pod hosts; nothing about one agent ever renders in the other's
 * card. Truth comes from the pod's per-agent /healthz report, polled while
 * running; legacy pod-level signals are only a fallback for pods whose image
 * predates it. The terminal is deliberately absent here except as a
 * transactional sign-in step — it lives in the Admin tab.
 */
/** Shown only after RC genuinely fails to come up within the grace window (see toggleCodexRc). Kept as
 * a constant so the auto-clear effect can recognise and drop it the moment live state says RC is up. */
const CODEX_RC_DOWN_MSG =
  "Remote control didn't come up. If this pod is older, updating it (Settings → Update) installs what Codex needs.";

export default function AgentCards({
  slug,
  podName,
  status,
  primaryAgent,
  agentsOnPod,
  addableAgents = [],
  onEnable,
  enabling = null,
  sessionUrl,
  authedAt,
  updateAvailable = false,
  onConfirm,
  onPairCodex,
  onSignin,
  optionalSignin = false,
  backgroundTasks = null,
}: {
  /** "1 background task" while an idle Claude still runs one (design A, owner 2026-11-11). */
  backgroundTasks?: string | null;
  slug: string;
  podName: string | null;
  status: string;
  primaryAgent: string;
  agentsOnPod: string[];
  /** Supported agents NOT yet on the pod — rendered as their own row with an "Enable" button so the
   * pod always shows Claude AND Codex, on or off (velsa, 2026-08-23). */
  addableAgents?: string[];
  onEnable?: (id: string) => void;
  /** The agent id currently being enabled (spinner on its button); null when idle. */
  enabling?: string | null;
  sessionUrl: string | null;
  authedAt: string | null;
  /** The pod has a newer image available — a pre-multi-agent image can't run Codex remote control
   * (no seeded standalone build), so on an updatable pod we point at Update instead of a dead toggle. */
  updateAvailable?: boolean;
  /** Opens the cockpit's confirm dialog (shared, so there's one dialog on the page). */
  onConfirm: (c: {
    title: string;
    message?: React.ReactNode;
    confirmLabel: string;
    run: () => void;
  }) => void;
  /** Open the full-page Codex pairing wizard (cockpit takeover). Falls back to the inline panel if
   * not provided (e.g. a harness rendering AgentCards standalone). */
  onPairCodex?: () => void;
  /** Open the full-page Claude sign-in / reconnect wizard (cockpit takeover) for that agent. */
  onSignin: (agentId: string, mode: "signin" | "reconnect") => void;
  /** App-first pod whose Claude was never signed in: Claude is optional there — a calm, neutral row. */
  optionalSignin?: boolean;
}) {
  const running = status === "running";
  const queryClient = useQueryClient();
  // The op lives in sessionStorage: read it only after mount so the server render and hydration agree.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const [pairOpen, setPairOpen] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [starting, setStarting] = useState<string | null>(null);
  // The agent currently running a Restore-remote-control attempt — mirrors `starting` so only one
  // attempt can be in flight per agent at a time (rc-reconnect-hardening §4.2: "prevent concurrent
  // attempts").
  const [restoringFor, setRestoringFor] = useState<string | null>(null);
  // The agent currently switching from setup-token/api-key back to a subscription login
  // (needs-subscription-signin's "Sign in to your Claude account" button) — mirrors
  // `restoringFor` so only one attempt is in flight at a time.
  const [revertingFor, setRevertingFor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { confirm, dialog: confirmDialog } = useConfirm();
  /** First time each agent was seen MISSING from a non-empty live report. A young
   * gap is "starting" (spawn/boot in progress); a persistent one is "not running"
   * — a lost window (e.g. updated before spec.agents was kept current) that the
   * Start action repairs. */
  const missingSinceRef = useRef<Record<string, number>>({});

  const hasCodex = agentsOnPod.includes("codex");

  // The ONE live-state query (react-query): cached (re-opening Control is instant), polled, bounded
  // retry, and `keepPreviousData` so a transient healthz blip never blanks the cards or reads
  // "Status unavailable". Fast cadence while a sign-in is in flight. Paused when the tab is hidden.
  const { data: liveData, isLoading: liveLoading } = useQuery({
    queryKey: qk.agents(slug),
    queryFn: () => getAgentStates(slug),
    enabled: running,
    // Every 2 s while a sign-in/reconnect/restart runs (its stepper must not lag the pod), else 10 s.
    refetchInterval: running ? (anyAgentOp(slug, agentsOnPod) ? 2_000 : 10_000) : false,
    placeholderData: keepPreviousData,
  });
  const live: LiveAgent[] | null = liveData ?? null;

  // Legacy codex-RC probe — only when the pod genuinely gave no per-agent data (an old image), i.e.
  // `live` settled to []. Never two sources of truth at once.
  const { data: legacyCodexRc = false } = useQuery({
    queryKey: qk.codexRc(slug),
    queryFn: () => getCodexRcActive(slug),
    enabled: running && hasCodex && live?.length === 0,
  });

  // Paired Codex devices. `null` until the first fetch answers — the auto-open check MUST wait for it
  // (treating not-loaded as "no devices" popped the wizard on every visit, 2026-07-29).
  const { data: devicesData, refetch: refetchDevices } = useQuery({
    queryKey: qk.codexDevices(slug),
    queryFn: () => getCodexDevices(slug),
    enabled: running && hasCodex,
  });
  const devices = devicesData ?? null;
  const deviceList = devices ?? [];
  const refreshDevices = () => void refetchDevices();

  const stateFor = (id: string): CardState => {
    const l = live?.find((s) => s.id === id);
    if (l) delete missingSinceRef.current[id];
    else if (live !== null && live.length > 0) missingSinceRef.current[id] ??= Date.now();
    return agentCardState({
      id,
      live,
      primaryAgent,
      sessionUrl,
      authedAt,
      legacyCodexRc,
      running,
      missingSince: missingSinceRef.current[id],
      startingNow: starting === id,
      now: Date.now(),
    });
  };

  // Pairing never opens itself: an empty/loading remembered-device list means "Podway
  // remembers no labels," not "nothing is paired" (OpenAI-side enrollment is invisible to
  // Podway) and not "onboarding is incomplete." The full-page wizard opens ONLY from the
  // explicit "Pair a device" button below (design: rc-reconnect-hardening §6).

  const toggleCodexRc = (on: boolean) => {
    setToggling(true);
    setError(null);
    void setCodexRc(slug, on)
      .then(async (r) => {
        if (r?.error) {
          setError(`Couldn't switch remote control: ${r.error}`);
          return;
        }
        // Ask the POD what happened instead of assuming it worked — but RC (the codex daemon) takes a
        // few seconds to come up, so a single immediate check false-negatives and stuck a "didn't come
        // up" error on every turn-on even when it succeeded a beat later (velsa, podway first10). POLL
        // for rcActive across a grace window; only surface the error if it's STILL down at the end.
        if (on) {
          const deadline = Date.now() + 20_000;
          let active = false;
          for (;;) {
            const states = await getAgentStates(slug).catch(() => []);
            if (states.find((x) => x.id === "codex")?.rcActive) {
              active = true;
              break;
            }
            if (Date.now() >= deadline) break;
            await new Promise((res) => setTimeout(res, 2_000));
          }
          void queryClient.invalidateQueries({ queryKey: qk.agents(slug) }); // refresh the displayed state
          if (!active) setError(CODEX_RC_DOWN_MSG);
        } else {
          void queryClient.invalidateQueries({ queryKey: qk.agents(slug) });
        }
      })
      .finally(() => setToggling(false));
  };

  // Safety net for the RC-down banner: the moment LIVE state says codex RC is active, drop the
  // "didn't come up" error if it's showing. Covers the residual race where RC comes up just after the
  // toggle's grace window closes — live truth wins, so the green "connected" card never coexists with
  // the red failure banner again.
  useEffect(() => {
    if (live?.find((s) => s.id === "codex")?.rcActive) {
      setError((e) => (e === CODEX_RC_DOWN_MSG ? null : e));
    }
  }, [live]);

  const startAgent = (id: string) => {
    setStarting(id);
    setError(null);
    void addPodAgent(slug, id) // idempotent + healing: respawns the lost window
      .then((r) => {
        if (r?.error) setError(`Couldn't start ${label(id)}: ${r.error}`);
        else {
          missingSinceRef.current[id] = Date.now(); // restart the "starting" grace
          markAgentOp(slug, id, 1);
        }
      })
      .finally(() => setStarting(null));
  };

  /** rc-reconnect-hardening §4.2: the explicit Restore-remote-control action for `claude-down`. Calls
   * the same bounded primitive doctor uses and renders what it OBSERVED — never assumes success just
   * because the request completed — then refetches the shared health query so the card re-derives its
   * state from the reclassified result instead of a locally-guessed one. */
  const doRestoreRc = (id: string) => {
    setRestoringFor(id);
    setError(null);
    void restoreRemoteControl(slug, id)
      .then((r) => {
        if ("error" in r) {
          setError(`Couldn't restore remote control: ${r.error}`);
        } else if (!r.ok) {
          setError(
            r.reason === "login-required"
              ? `${label(id)}'s login needs to be reconnected before remote control can be restored.`
              : r.reason === "rc-incapable"
                ? "Sign in with your Claude account to enable Remote Control."
                : "Remote control didn't come back up. Try again in a moment.",
          );
        }
        void queryClient.invalidateQueries({ queryKey: qk.agents(slug) }); // re-render from the OBSERVED state
      })
      .finally(() => setRestoringFor(null));
  };

  /** `needs-subscription-signin`'s fix: an api-key/setup-token login can never drive Remote Control
   * (Claude refuses it — see PodAgentState's rcCapable doc comment), so restoring RC or renewing the
   * token can't help; only switching the pod to a subscription login can. Confirmed first (it restarts
   * the Claude session — same interrupt as any other reconnect), then flips the pod's auth mode
   * (revertToSubscription: restores the backed-up credential or drops to a fresh /login, and respawns
   * Claude) and opens the SAME subscription sign-in wizard reconnect already uses so the OAuth URL the
   * respawn prints gets captured and handed to the owner. */
  const doSubscriptionSignin = async (id: string) => {
    const ok = await confirm({
      title: `Sign in to your Claude account?`,
      message: `${label(id)} is currently signed in with a setup token, which can't drive remote control. Signing in with your Claude account restarts the session now and enables remote control.`,
      warning: SESSION_INTERRUPT_WARNING,
      confirmLabel: "Sign in",
    });
    if (!ok) return;
    setRevertingFor(id);
    setError(null);
    void revertToSubscription(slug)
      .then((r) => {
        if (r?.error) {
          setError(`Couldn't switch ${label(id)} to a subscription login: ${r.error}`);
          return;
        }
        onSignin(id, "reconnect");
        void queryClient.invalidateQueries({ queryKey: qk.agents(slug) });
      })
      .finally(() => setRevertingFor(null));
  };

  /** ms until this agent's login hard-expires, or null if it's not authed / not near expiry. Drives
   * the OPTIONAL "reconnect soon" affordance while the login still works (distinct from login-expired,
   * which is already dead and blocks the agent). */
  const expiringInMs = (id: string): number | null => {
    const l = live?.find((s) => s.id === id);
    if (!l || !l.authed || l.loginExpired || l.needsReauth || l.expiresAt == null) return null;
    const left = l.expiresAt - Date.now();
    return left > 0 && left < EXPIRING_SOON_MS ? left : null;
  };

  /** Reconnect a login that is expiring but STILL VALID. No confirm (owner call, 2026-10-07): the click
   * goes straight to the one full-page sign-in wizard, which states the session interrupt itself. */
  const reconnectExpiring = (id: string) => onSignin(id, "reconnect");

  const card = (id: string) => {
    const st = !running ? "unknown" : stateFor(id);
    const name = label(id);
    const seen = live?.find((s) => s.id === id);
    const neverSignedIn = !!seen && claudeNeverSignedIn(seen);
    const orgPlan = id === "codex" ? null : orgPlanRcOff(live?.find((s) => s.id === id));
    // A sign-in/reconnect/restart in progress: one forward-only stepper instead of the raw state, so the row
    // never flips green → yellow → grey on a lagging poll. Storing the advanced op here is idempotent.
    const storedOp = running && mounted ? readAgentOp(slug, id) : null;
    const { progress, op: nextOp } = agentProgress(st, storedOp, Date.now());
    if (running && mounted && JSON.stringify(nextOp) !== JSON.stringify(storedOp)) writeAgentOp(slug, id, nextOp);
    const inOp = progress.view === "steps";
    const failed = progress.view === "steps" && progress.failed;
    const dotTone = inOp
      ? failed
        ? "bad"
        : "mute"
      : orgPlan && (st === "claude-ready" || st === "claude-rc-unknown" || st === "claude-down")
        ? "warn"
      : st === "starting" || st === "claude-recovering"
        ? "spin"
        : (st === "needs-signin" || neverSignedIn) && optionalSignin && id === "claude-code"
          ? "mute"
        : st === "needs-signin" || st === "login-expired" || st === "needs-subscription-signin"
          ? "warn"
          : st === "codex-off" || st === "not-running" || st === "claude-down"
            ? "bad"
            : st === "unknown" || st === "claude-rc-unknown"
              ? "mute"
              : "ok";

    // One honest description line per state (mirrors the Settings rows).
    const desc: React.ReactNode = inOp ? (
      <>
        {failed && <span className="text-destructive">Remote control didn&rsquo;t start</span>}
        <AgentSteps step={progress.view === "steps" ? progress.step : 0} failed={failed} />
      </>
    ) : st === "starting" ? (
      <>Starting in a new terminal tab…</>
    ) : st === "not-running" ? (
      live?.find((s) => s.id === id)?.exited ? (
        <>Stopped — its terminal is a plain shell now. Start it again.</>
      ) : (
        <>Not running — its terminal window is gone; Podway is restarting it.</>
      )
    ) : st === "needs-signin" && optionalSignin && id === "claude-code" ? (
      <>Not connected · Optional</>
    ) : st === "needs-signin" ? (
      <>Not signed in yet — open the link and paste the code below.</>
    ) : st === "login-expired" && neverSignedIn ? (
      <>{optionalSignin ? "Not connected · Optional" : "Not connected yet"}</>
    ) : st === "login-expired" ? (
      <><span className="text-warning">Sign-in expired</span> — reconnect to keep {name} working.</>
    ) : st === "needs-subscription-signin" ? (
      <>Ready · remote control off (setup token)</>
    ) : orgPlan && (st === "claude-ready" || st === "claude-rc-unknown" || st === "claude-down") ? (
      <>
        <span className="text-warning">Remote control is off on your Claude {orgPlan} plan</span> — an Owner of
        your Claude organization must turn it on in{" "}
        <a href={ORG_RC_ADMIN_URL} target="_blank" rel="noopener noreferrer" className="underline">
          Claude Code admin settings
        </a>
        , then click Restore. Until then, use the terminal in the Admin tab.
      </>
    ) : st === "claude-ready" ? (
      <>Signed in — turning on remote control…</>
    ) : st === "claude-down" ? (
      <><span className="text-destructive">Remote control is down</span> — restore it to reopen the live session.</>
    ) : st === "claude-recovering" ? (
      <>Restoring remote control…</>
    ) : st === "claude-rc-unknown" ? (
      <>Ready · checking remote control</>
    ) : st === "claude-linked" ? (
      <>Ready · open it in the Claude app</>
    ) : st === "codex-on" ? (
      <>Ready · paired devices can reach this pod</>
    ) : st === "codex-off" ? (
      updateAvailable ? (
        <>Codex remote control needs a newer image — update this pod (Settings → Update).</>
      ) : (
        <>Remote control is turned off — devices can&rsquo;t reach this pod until you turn it on.</>
      )
    ) : running ? (
      <>Status unavailable — update this pod&rsquo;s software (Settings) for live status.</>
    ) : (
      <>Pod isn&rsquo;t running.</>
    );

    const retry = () => {
      markAgentOp(slug, id, 2);
      if (id === "codex") toggleCodexRc(true);
      else doRestoreRc(id);
    };
    const rightAction = inOp ? (
      failed ? (
        <Button size="sm" variant="outline" onClick={retry}>
          Retry
        </Button>
      ) : null
    ) : st === "not-running" ? (
      <Button size="sm" variant="outline" disabled={starting !== null} onClick={() => startAgent(id)}>
        {starting === id ? (<><Loader2 className="size-3.5 animate-spin" /> Starting…</>) : (<>Start {name}</>)}
      </Button>
    ) : st === "login-expired" ? (
      // The login is already dead, so the wizard needs no confirm (§5.1).
      <Button size="sm" variant="outline" onClick={() => onSignin(id, "reconnect")}>
        {neverSignedIn ? "Connect" : "Reconnect"} {name}
      </Button>
    ) : st === "claude-down" || (orgPlan && (st === "claude-ready" || st === "claude-rc-unknown")) ? (
      <Button size="sm" variant="outline" disabled={restoringFor !== null} onClick={() => doRestoreRc(id)}>
        {restoringFor === id ? (<><Loader2 className="size-3.5 animate-spin" /> Restoring…</>) : (<>Restore remote control</>)}
      </Button>
    ) : st === "needs-subscription-signin" ? (
      <Button size="sm" variant="outline" disabled={revertingFor !== null} onClick={() => void doSubscriptionSignin(id)}>
        {revertingFor === id ? (<><Loader2 className="size-3.5 animate-spin" /> Signing in…</>) : (<>Sign in to your Claude account</>)}
      </Button>
    ) : st === "claude-linked" && (live?.find((s) => s.id === id)?.sessionUrl || sessionUrl) ? (
      <div data-tour="continue-in-claude">
        <Button asChild size="sm">
          <a
            href={live?.find((s) => s.id === id)?.sessionUrl || sessionUrl || "#"}
            target="_blank"
            rel="noopener noreferrer"
          >
            <AgentLogo agent="claude-code" className="size-[15px] rounded-[4px]" />
            Open in Claude <ArrowUpRight />
          </a>
        </Button>
      </div>
    ) : st === "codex-on" && !pairOpen ? (
      <div className="flex items-center gap-1.5">
        {/* The (i) uses the app's standard Info-in-a-Dialog pattern (see UpdateBasicsDialog), sitting
            beside the primary action exactly like Settings' ⓘ beside Update. */}
        <Dialog>
          <DialogTrigger asChild>
            <button
              type="button"
              aria-label="How to open the session"
              title="How to open the session"
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-surface-3 hover:text-foreground"
            >
              <Info className="h-4 w-4" />
            </button>
          </DialogTrigger>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Continue this Codex session</DialogTitle>
              <DialogDescription>
                Use the ChatGPT app on your phone or computer to continue working in this pod.
              </DialogDescription>
            </DialogHeader>
            <CodexContinueSession podName={podName?.trim() || slug} />
          </DialogContent>
        </Dialog>
        <Button variant="outline" size="sm" onClick={onPairCodex ?? (() => setPairOpen(true))}>
          {deviceList.length > 0 ? "Pair another device" : "Pair a device"}
        </Button>
      </div>
    ) : st === "codex-off" && !updateAvailable ? (
      <Button variant="outline" size="sm" disabled={toggling} onClick={() => toggleCodexRc(true)}>
        {toggling ? <Loader2 className="size-3.5 animate-spin" /> : null} Turn on
      </Button>
    ) : null;

    return (
      <div key={id} data-testid={`agent-row-${id}`} className="border-t border-border/60 py-3.5 first:border-t-0">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
              <Dot tone={dotTone} />
              {name}
              {st === "codex-on" && deviceList.map((d) => (
                <span key={d.name} className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-0.5 text-[12px] font-normal text-foreground">
                  {d.name}
                  {/* ✕ edits only OUR note (Codex exposes no revoke; pairing lives in the user's OpenAI
                      account) — so it asks first and says exactly that (2026-07-29). */}
                  <button
                    type="button"
                    aria-label={`Remove ${d.name} from this list`}
                    title="Remove from this list"
                    className="text-muted-foreground hover:text-foreground"
                    onClick={() =>
                      onConfirm({
                        title: `Remove ${d.name} from this list?`,
                        message: (
                          <>
                            This only changes what Podway remembers about the devices you&rsquo;ve paired —{" "}
                            <strong>{d.name} stays connected</strong>. Codex pairings live in your OpenAI
                            account, not on this pod, so to actually disconnect it, remove this pod in the
                            ChatGPT app.
                          </>
                        ),
                        confirmLabel: "Remove from list",
                        run: () => void forgetCodexDevice(slug, d.name).then(refreshDevices),
                      })
                    }
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
            </div>
            <div className="mt-0.5 text-[12.5px] text-muted-foreground">{desc}</div>
            {id === "claude-code" && backgroundTasks && (
              <div data-testid="background-tasks" className="mt-1 flex items-center gap-1.5 text-[12px] text-muted-foreground">
                <RefreshCw className="size-3" aria-hidden />
                {backgroundTasks}
              </div>
            )}
          </div>
          {rightAction && <div className="shrink-0">{rightAction}</div>}
        </div>

        {/* Rich states + the (i) popover live full-width below the header. */}
        {!inOp && (
        <div className="mt-2.5 flex flex-col gap-2.5 empty:mt-0 empty:hidden">
          {st === "needs-signin" && (
            // Sign-in is ONE full-page wizard for both agents (cockpit takeover); the card just opens it.
            <Button variant="outline" size="sm" className="self-start" onClick={() => onSignin(id, "signin")}>
              {optionalSignin && id === "claude-code" ? `Connect ${name}…` : `Sign in to ${name}…`}
            </Button>
          )}
          {id === "codex" && pairOpen && st === "codex-on" && (
            <CodexPairPanel
              slug={slug}
              podName={podName}
              embedded
              onClose={() => setPairOpen(false)}
              onPaired={() => {
                void refreshDevices();
                setPairOpen(false);
              }}
            />
          )}
          {expiringInMs(id) != null && (
            // The login still WORKS but hard-expires soon. An optional reconnect (straight into the wizard) so the
            // dashboard's "reconnect soon in the Control tab" ribbon actually has an action here — the
            // gap an owner hit on a signed-in-but-expiring pod (2026-08-26).
            <div className="flex flex-col gap-2 rounded-lg border border-warning/30 bg-warning/[0.06] px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-[12.5px] text-warning">
                {name}&rsquo;s login expires in ~{Math.max(1, Math.round(expiringInMs(id)! / (24 * 60 * 60 * 1000)))}
                d. Reconnect before then to avoid an interruption.
              </p>
              <Button
                size="sm"
                variant="outline"
                className="shrink-0 self-start border-warning/40 text-warning hover:bg-warning/10 hover:text-warning sm:self-auto"
                onClick={() => reconnectExpiring(id)}
              >
                Reconnect {name}…
              </Button>
            </div>
          )}
          {id === "codex" && error && <p className="text-[12.5px] text-destructive">{error}</p>}
        </div>
        )}
      </div>
    );
  };

  /** A supported agent that isn't on the pod yet — the canonical SettingRow with a bluish "Enable"
   * (opens the same add-agent confirm the old "Add agent" block used, via onEnable). */
  const enableCard = (id: string) => (
    <SettingRow
      key={id}
      label={<span className="flex items-center gap-2"><Dot tone="mute" /> {label(id)}</span>}
      desc={`Not enabled on this pod — enable it to run ${label(id)} here, in its own terminal tab.`}
    >
      <Button
        variant="outline"
        size="sm"
        disabled={enabling !== null}
        className="shrink-0"
        onClick={() => onEnable?.(id)}
      >
        {enabling === id ? (<><Loader2 className="size-3.5 animate-spin" /> Enabling…</>) : (<>Enable {label(id)}…</>)}
      </Button>
    </SettingRow>
  );

  // Always show the supported agents in a FIXED order (Claude, then Codex, then any future agents),
  // the SAME on every pod — not whatever order this pod happens to list them in. On the pod → its
  // state; supported but not on the pod → an Enable row.
  const AGENT_ORDER = ["claude-code", "codex"];
  const supported = (id: string) => agentsOnPod.includes(id) || addableAgents.includes(id);
  const ordered = [
    ...AGENT_ORDER.filter(supported),
    ...[...agentsOnPod, ...addableAgents].filter((id) => !AGENT_ORDER.includes(id)),
  ];
  const allIds = Array.from(new Set(ordered));
  // A genuine cold first load (no cache) shows a skeleton for the on-pod agents instead of flashing
  // "unknown"; re-opening Control hits the cache → no skeleton, instant.
  const agentsLoading = running && liveLoading && live === null;
  return (
    <>
      {allIds.map((id) =>
        agentsOnPod.includes(id)
          ? agentsLoading
            ? <RowSkeleton key={id} />
            : card(id)
          : enableCard(id),
      )}
      {confirmDialog}
    </>
  );
}
