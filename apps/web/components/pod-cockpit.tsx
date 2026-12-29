"use client";

import { orgPlanRcOff, ORG_RC_ADMIN_URL } from "@/lib/agent-card-state";
import { PodReportsList } from "@/components/pod-reports-list";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { PodLiveSignals } from "@podway/control-plane";
import { apiGet } from "@/lib/api-fetch";
import { qk } from "@/lib/query-keys";
import { scrollViewToTop } from "@/lib/scroll-to-top";
import { track, trackSigninResult } from "@/lib/track";
import { PASTE_TIMEOUT_MS, trackPaste } from "@/lib/paste-outcome";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowUpRight, Check, Pencil, Loader2, TriangleAlert } from "lucide-react";
import {
  wakePod,
  sleepPod,
  destroyPod,
  setPodPreviewPublic,
  setPodAutoUpdate,
  setPodAppWatch,
  setPodAppAutoUpdate,
  setPodBadge,
  setPodAgenticBehavior,
  updatePodImage,
  podUpdateProgress,
  resizePod,
  resizePodLive,
  getPodSessionUrl,
  getPodAuthUrl,
  addPodAgent,
  markWalkthroughSeen,
  sendAgentSigninCode,
  getPodIssues,
  reconnectAgent,
  clearCodexDevices,
  restartPodApp,
} from "@/lib/actions";
import { parseCodexCallback } from "@podway/shared/codex-callback";
import { agentJobOf } from "@podway/shared/protocol";
import SizePicker from "@/components/size-picker";
import HostResourceChooser, { type HostCapacity } from "@/components/host-resource-chooser";
import PodStats from "@/components/pod-stats";
import PodUpdating from "@/components/pod-updating";
import CodexPairingWizard from "@/components/codex-pairing-wizard";
import ClaudePasskeyTip from "@/components/claude-passkey-tip";
import { connectAgent } from "@/lib/connect-agent-client";
import ProviderAuthWizard from "@/components/provider-auth-wizard";
import type { AuthStepKind, ProviderId } from "@/lib/provider-auth-steps";
import PodSuspended from "@/components/pod-suspended";
import { POD_TIERS, labelForPod, type PodSize } from "@podway/shared/tiers";
import { TerminalClient } from "@/lib/terminal-client";
import { terminalTokenProvider } from "@/lib/gateway-token";
import { RemoteSigninViewer } from "@/components/remote-signin-viewer";
import { remoteSigninFlag as remoteSigninFlagStored } from "@/lib/remote-signin-flag";
import ProvisionStages from "@/components/provision-stages";
import { ConnectAgent, connectCopy } from "@/components/connect-agent";
import { StepHeader, BackRowAction } from "@/components/step-header";
import WizardProgress from "@/components/wizard-progress";
import SecretsPanel from "@/components/secrets-panel";
import GithubConnect from "@/components/github-connect";
import CustomDomainRow from "@/components/custom-domain-row";
import ConnectWalkthrough from "@/components/connect-walkthrough";
import DeeplinkWalkthrough from "@/components/deeplink-walkthrough";
import AppFirstLanding, { type AppGuide } from "@/components/app-first-landing";
import ClaudeSettingsDialog from "@/components/claude-settings-dialog";
import AgentCards from "@/components/agent-cards";
import PreviewCard from "@/components/preview-card";
import { SettingRow } from "@/components/setting-row";
import {
  AgenticBehaviorDialog,
  describeAgenticBehavior,
  type AgenticBehavior,
} from "@/components/agentic-behavior-dialog";
import { DEFAULT_SCHEDULE, normalizeQuestions, normalizeSchedule, questionsFromLegacy } from "@podway/shared/wake-schedule";
import HealthStrip from "@/components/health-strip";
import HealthPanel from "@/components/health-panel";
import ActivityTab from "@/components/activity-tab";
import type { ActivityEvent } from "@/lib/pod-activity";
import LifecycleTimeline from "@/components/lifecycle-timeline";
import type { LifecycleInterval } from "@podway/control-plane";
import { shortDigest, imageVersionName } from "@/lib/pod-image";
import { SESSION_INTERRUPT_WARNING, updateHoldWarning } from "@/lib/pod-copy";
import {
  UpdateAction,
  updateHeadline,
  type UpdateInfo,
} from "@/components/update-info-dialog";
import { StatusDot, StatusBadge } from "@/components/pod-status";
import { deriveState, codexChipFor, backgroundTasksLabel, type PodCardLive } from "@/lib/pod-visual-state";
import { anyAgentOp, markAgentOp } from "@/lib/agent-card-state";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TabDot } from "@/components/ui/tab-dot";
import { Input } from "@/components/ui/input";
import { useConfirm } from "@/components/ui/use-confirm";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { type SetupStep, readyWaitMsForAgent } from "@/lib/pod-onboarding";

/**
 * The pod cockpit at /dashboard/pods/<slug>: the durable, DB-reflected home for
 * one pod. Before onboarding finishes it's a guided setup (progress + sign-in);
 * once ready it's the control room — every status and every control. It advances
 * live over the gateway WS and polls the server while anything is in flight.
 */

function isAuthUrl(u: string): boolean {
  return /claude\.(com|ai)\/.*(oauth|login)|anthropic\.com\/.*(oauth|login)/i.test(u);
}
function isSessionUrl(u: string): boolean {
  return /claude\.ai\/code\/session_[A-Za-z0-9]+/.test(u);
}

/** CLI id → the name users actually say. */
function agentLabel(a: string): string {
  return a === "codex" ? "Codex" : a === "claude-code" ? "Claude" : a;
}

function ago(iso: string): string {
  const s = Math.floor((Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export interface PodCockpitProps {
  slug: string;
  name: string | null;
  environmentName: string;
  /** The catalog app's display title (falls back to environmentName) — used by the deep-link
   * post-create walkthrough's "Your <app> is live" heading (deeplink-onboarding). */
  envTitle?: string;
  /** How the catalog names this app (lib/app-catalog catalogCopy, e.g. "Start from scratch") — the header line. */
  envLabel?: string;
  skills: string[];
  rules: string[];
  /** Derived from this pod's lifecycle log; null until the log has anything. */
  usage: {
    runningMs: number;
    suspendedMs: number;
    suspends: number;
    currentRunningMs: number | null;
    currentSuspendedMs: number | null;
    intervals: LifecycleInterval[];
    since: string;
  } | null;
  /** Critical, unplanned incidents (OOM, failed repair) to mark on the running
   * history — a crash is visible ON the timeline, not just in the event list. */
  crashes: { at: number; title: string }[];
  /** Momentary events that kept the pod running (updates/restarts/resizes, + OOMs it
   * survived) — thin orange marks on the timeline. */
  maintenance: { at: number; title: string }[];
  imageDigest: string | null;
  /** Release version of the image this pod is CURRENTLY running (release-versioning). Null for a
   * pre-versioning build or a build not cut as a release, in which case the digest shows alone. */
  currentVersion?: string | null;
  /** Self-host only: the version + summary of the pending update, from the public release manifest
   * (release-versioning §4). Null → no published release names the target, so show the digest line. */
  ossReleaseVersion?: string | null;
  ossReleaseSummary?: string | null;
  updateAvailable: boolean;
  /** Self-host only: the pod-base digest currently pulled on the host (what an update moves TO).
   * Cloud shows release notes via updateInfo; self-host has no manifest, so we show from→to digests. */
  newImageDigest?: string | null;
  /** The pod's agent CLI ("claude-code" | "codex") — drives agent-aware onboarding
   * copy and the sign-in step (Claude pastes a code back; Codex uses a device-code
   * flow shown in the terminal). */
  agent: string;
  /** Every agent this pod RUNS (multi-agent slice 3). Single-agent pods have one. */
  podAgents?: string[];
  /** Agents the env declares that this pod does NOT yet run — what "Add agent"
   * can offer. Empty means the affordance is hidden entirely. */
  addableAgents?: string[];
  /** Release-notes payload for the "what's in this update" modal; null when no
   * update is offered. Either image row may be null (built before the manifest). */
  updateInfo: UpdateInfo | null;
  /** Durable update-in-flight state from the pod row (ISO), so re-entering the
   * cockpit shows "Updating…" from the backend — not client-only. Null = not updating. */
  updatingSince: string | null;
  /** "Agentic behavior": how much this pod does on its own while the owner is away. */
  relentlessHold?: boolean;
  relentlessWake?: boolean;
  relentlessAutopick?: boolean;
  /** Saved wake schedule + question setting (null = never saved → the old behaviour's equivalents). */
  relentlessSettings?: { schedule?: unknown; questions?: unknown } | null;
  /** Set while this pod is QUEUED for a batch update but has not started. The cockpit takes
   *  over, because a bulk update recreates pods one at a time and this pod may wait ~36
   *  minutes in a 24-pod batch — long enough for an owner to start an edit that its turn
   *  then interrupts part-way through. */
  updateQueuedSince: string | null;
  /** Pods still ahead of this one in the batch, derived server-side. Null when unknown. */
  queueAhead?: number | null;
  updateStageInitial: string | null;
  /** The pod's operation step log at render time, so the first paint already shows the real steps. */
  operationInitial?: import("@podway/shared/pod-operation").PodOperation | null;
  /** Which maintenance the row says is in flight, if any. Seeded durably so the
   * right word survives a refresh mid-operation. */
  maintenanceKindInitial: "update" | "resize" | "move" | "resume" | null;
  /** The suspended pod's machine was removed: a resume builds a new one (suspend-archive step 1). */
  machineDropped?: boolean;
  /** The machine sweep is on: the suspend dialog says what 3 days suspended removes. */
  suspendDropsMachine?: boolean;
  status: string;
  size: PodSize;
  diskGb: number;
  lifecycle: string;
  lifecycleLocked: boolean;
  previewUrl: string | null;
  /** The preview URL for the IFRAME — carries a one-time `?__pw_t=` bridge token for a private cloud
   * preview so the cross-site frame authenticates without the (third-party, blocked) session cookie.
   * Same as previewUrl for a public or self-host preview. */
  previewFrameUrl?: string | null;
  /** The owner's own domain when it is LIVE — then it, not the preview URL, is the pod's address. */
  customDomainUrl?: string | null;
  /** Any custom domain attached to the pod (live or not): it locks the preview public. */
  attachedDomain?: string | null;
  previewPublic: boolean;
  /** Fleet-updates (C): "off" = excluded from the bulk "update idle pods" button; "inherit" = included.
   * Cloud-only surface. */
  autoUpdate?: "inherit" | "off";
  /** App watch (app pods only; undefined hides the row). */
  appWatch?: boolean;
  /** Automatic app updates (app pods only; undefined hides the row). */
  appAutoUpdate?: boolean;
  /** "Made with Podway" badge, effective on/off. Undefined = no row (self-host). */
  badge?: boolean;
  sessionUrl: string | null;
  /** Durable Claude sign-in URL (from the pod row), so the Sign-in step shows the
   * link from the backend and survives a refresh mid-login. */
  authUrl: string | null;
  authedAt: string | null;
  /** What Podway did to this pod, newest first. */
  adminActions?: { action: string; at: string }[];
  createdAt: string;
  lastActiveAt: string;
  /** Whether the owner has finished/skipped the walkthrough (per-USER, once ever). */
  walkthroughSeen: boolean;
  /** Full classified event stream for the Activity tab (newest first). */
  activityEvents: ActivityEvent[];
  gatewayUrl: string;
  initialStep: SetupStep;
  /** A cloud app pod: it opens on its running app, and Claude is an optional card (app-first). */
  appFirst?: boolean;
  /** An app pod's generated first sign-in (env manifest `signIn`), shown under "Open <App>". */
  appSignIn?: { key: string; user: string | null } | null;
  /** The app's first in-app action + one AI-admin example (lib/host-pages), for the first-minute screen. */
  appGuide?: AppGuide | null;
  /** The owner opened this app before (`app_opened` pod event). */
  appOpened?: boolean;
  /** Self-host edition: the relay is a cloud-only concept (routes egress through the Podway gateway) —
   * hide it, and any other cloud-only cockpit surfaces. */
  oss?: boolean;
  /** The custom-domain TLS edge is provisioned; without it the domain row stays hidden. */
  customDomainsAvailable?: boolean;
  /** Self-host explicit sizing (null ⇒ unlimited) — pre-fills the OSS resize chooser + labels stats. */
  cpus?: number | null;
  memoryMb?: number | null;
  /** The Docker host's capacity for the OSS resize chooser (null in cloud / when docker unreachable). */
  hostCapacity?: HostCapacity | null;
  /** Billing never charges for this pod (control-plane badge.ts loadPodFree): Resume/Resize say "free". */
  freePod?: boolean;
  /** The pod runs an app (env `kind: app`, either edition): Restart app, "Your app is starting…". */
  appPod?: boolean;
}

/** A settings row: label + description left, one control right. */
/** Cockpit tab ids, also the accepted values of ?tab= (anything else → control). */
const COCKPIT_TABS = ["control", "settings", "secrets", "insights", "admin"] as const;

/** Back-compat: the three read-only monitoring tabs (stats/activity/details) were merged into
 * one "insights" tab, but old links, the guided-tour anchors, and shared `?tab=` URLs still point
 * at the retired ids — map them onto insights so those never dead-end on the default. */
const RETIRED_TAB_ALIASES: Record<string, string> = { stats: "insights", activity: "insights", details: "insights" };
function normalizeTab(raw: string | null): string {
  const t = raw ?? "";
  if (RETIRED_TAB_ALIASES[t]) return RETIRED_TAB_ALIASES[t];
  return (COCKPIT_TABS as readonly string[]).includes(t) ? t : "control";
}

export default function PodCockpit(props: PodCockpitProps) {
  const {
    slug,
    environmentName,
    envTitle,
    envLabel,
    skills,
    rules,
    usage,
    crashes,
    maintenance,
    imageDigest,
    currentVersion,
    customDomainsAvailable = false,
    ossReleaseVersion,
    ossReleaseSummary,
    updateAvailable,
    newImageDigest = null,
    agent,
    podAgents = [],
    addableAgents = [],
    updateInfo,
    updatingSince,
    relentlessHold = false,
    relentlessWake = false,
    relentlessAutopick = false,
    relentlessSettings = null,
    updateQueuedSince,
    queueAhead = null,
    updateStageInitial,
    operationInitial = null,
    machineDropped = false,
    suspendDropsMachine = false,
    maintenanceKindInitial,
    status,
    size,
    diskGb,
    previewUrl,
    previewFrameUrl = null,
    customDomainUrl = null,
    attachedDomain = null,
    createdAt,
    lastActiveAt,
    walkthroughSeen,
    activityEvents,
    gatewayUrl,
    initialStep,
    appFirst = false,
    appSignIn = null,
    oss = false,
    cpus: podCpus = null,
    memoryMb: podMemoryMb = null,
    hostCapacity = null,
    adminActions = [],
    freePod = false,
    appPod = false,
  } = props;

  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const [pending, start] = useTransition();

  // Tab state in the URL, so refreshing on Stats doesn't drop you on Settings.
  // The tab is driven by LOCAL state and the URL is synced as a side effect —
  // deriving it straight from useSearchParams made every tab click wait on a
  // router transition, which queues behind any in-flight server action (a pod
  // update takes minutes), so the tabs appeared frozen. Local state switches
  // instantly; the URL catches up whenever the router is free.
  const initialTab = normalizeTab(searchParams.get("tab"));
  const [activeTab, setActiveTab] = useState(initialTab);
  /** The Insights sub-view (Metrics/Activity/Details), seeded from the retired ?tab= alias so an old
   * ?tab=activity or ?tab=details link opens on the matching sub-tab, not just the Metrics default. */
  const initialInsightsView =
    ({ stats: "metrics", activity: "activity", details: "details" } as Record<string, string>)[
      searchParams.get("tab") ?? ""
    ] ?? "metrics";
  /** The tab strip, so switching can keep it in view (see selectTab). */
  const tabsRef = useRef<HTMLDivElement>(null);
  // State, not a ref: the strip mounts later than the page (set-up, an app's first screens).
  const [tabsSentinel, setTabsSentinel] = useState<HTMLDivElement | null>(null);
  const [tabsStuck, setTabsStuck] = useState(false);
  useEffect(() => {
    const el = tabsSentinel;
    if (!el || typeof IntersectionObserver === "undefined") return;
    // CSS gives a sticky element no "am I stuck" signal, so a 1px sentinel just above it is the
    // reliable way to know. rootMargin pulls the top edge down past the mobile header, so "out of
    // view" means "behind the header" — exactly when the strip has taken over that space.
    const io = new IntersectionObserver(([e]) => setTabsStuck(!e?.isIntersecting), {
      rootMargin: "-61px 0px 0px 0px",
      threshold: 0,
    });
    io.observe(el);
    return () => io.disconnect();
  }, [tabsSentinel]);
  // A new app pod's first screens (wait, open) stand alone until the owner opens the app or asks for the settings.
  const [showTabs, setShowTabs] = useState(!!props.appOpened || !!searchParams.get("tab"));
  function selectTab(next: string) {
    setShowTabs(true);
    setActiveTab(next);
    const sp = new URLSearchParams(searchParams.toString());
    sp.set("tab", next);
    // history.replaceState, NOT router.replace. `router.replace` is a NAVIGATION: the App Router
    // re-runs this page on the server — every await in page.tsx — and re-renders the whole tree, so
    // switching a tab tore down and rebuilt the preview block (remounting its iframe) and could
    // land you back at the top of the page. Owner report, 2026-09-07; an earlier attempt to fix the
    // jumping treated it as a SCROLL problem and broke desktop, because the scroll was a symptom.
    //
    // The tab lives in `activeTab` state, and `?tab=` exists only so a refresh or a shared link
    // lands on the right tab — that is a URL-bar concern, not a data concern, so a plain
    // replaceState (supported by Next for exactly this) keeps the link shareable with no re-render.
    window.history.replaceState(null, "", `${pathname}?${sp.toString()}`);
    // No auto-scroll on switch — the tab strip is now STICKY (see TabsList below), so it stays in
    // view regardless of scroll position or how much shorter the next panel is. The old approach
    // smooth-scrolled the strip to the top on every switch, which read as jumpy (owner, 2026-09-01);
    // sticky solves the original "a shorter tab dumps you to the top" problem without any animation.
  }

  const [phase, setPhase] = useState<SetupStep>(initialStep);
  // Seeded from the durable row (props.authUrl) so a refresh mid-login still shows
  // the sign-in link; the live WS `links` frame refines it if a newer one arrives.
  const [authUrl, setAuthUrl] = useState<string | null>(props.authUrl);
  const [authCode, setAuthCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  // After the code is submitted, hold an "authenticating" state until the pod flips to authed (the
  // sign-in card unmounts then). Without a live terminal to echo the result, this is the only signal
  // the user gets that the submit took — reverting straight to "Submit code" reads as a failure.
  const [authSubmitting, setAuthSubmitting] = useState(false);
  // Sign-in dead end (real visitor, 2026-10-15): a non-code pasted BEFORE opening the link was rejected,
  // and the card showed neither an error nor a new link. Submit waits for the link to be opened (kept per
  // pod across a reload), and a NEW link after a submit means the code was rejected → say so and clear the box.
  // (The pod-agent presses Enter on "Invalid code" — oauthRetryAllowed; same-link case: the timeout below.)
  const linkKey = `podway:signin-link-opened:${slug}`;
  const [linkOpened, setLinkOpened] = useState(false);
  useEffect(() => {
    try {
      if (sessionStorage.getItem(linkKey) === "1") setLinkOpened(true); // after mount: no SSR mismatch
    } catch {
      /* storage blocked */
    }
  }, [linkKey]);
  const openedLink = () => {
    setLinkOpened(true);
    try {
      sessionStorage.setItem(linkKey, "1");
    } catch {
      /* best-effort */
    }
  };
  const submittedFor = useRef<string | null>(null);
  // Why the last code failed: a NEW link arrived, the pod reported it ("pod"), or the timeout fired.
  const [codeRejected, setCodeRejected] = useState<false | "new-link" | "pod" | "timeout" | "expired">(false);
  // The code never reached the pod (the send itself failed) — shown with the reason, never silent.
  const [sendError, setSendError] = useState<string | null>(null);
  // The pod-agent's count of rejected codes (status frame). null = an older pod that doesn't report it.
  const rejectionsSeen = useRef<number | null>(null);
  const markRejected = (reason: "new-link" | "pod" | "timeout" | "expired") => {
    const a = agentRef.current === "codex" ? "codex" : "claude";
    trackSigninResult("fail", { agent: a, reason });
    trackPaste(reason === "timeout" || reason === "expired" ? reason : "rejected", a, reason);
    submittedFor.current = null;
    setCodeRejected(reason);
    setAuthCode("");
    setAuthSubmitting(false);
    if (reason !== "new-link") return;
    setLinkOpened(false); // the NEW link must be opened
    try {
      sessionStorage.removeItem(linkKey);
    } catch {
      /* best-effort */
    }
  };
  useEffect(() => {
    if (!submittedFor.current || !authUrl || authUrl === submittedFor.current) return;
    markRejected("new-link");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authUrl, linkKey]);
  // A paste gets a result within 30 s (activation funnel, 2026-12): signed in, rejected (a new link, or the pod
  // counted a rejected code), or this timeout — "That didn't connect" with "Get a new link". It also covers older
  // pods, where claude 2.1.296 keeps the SAME link after a rejected code (scratch pod, 2026-10-15).
  useEffect(() => {
    if (!authSubmitting || phase !== "login" || !submittedFor.current) return;
    const t = window.setTimeout(() => markRejected("timeout"), PASTE_TIMEOUT_MS);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authSubmitting, phase]);
  /** "Get a new link" after a failed paste: the pod starts a fresh login; its link arrives on the links frame. */
  const deadLink = useRef<string | null>(null);
  const takeLink = (u: string) => {
    if (u !== deadLink.current) setAuthUrl(u);
  };
  const retryLink = () => {
    deadLink.current = authUrl; // show the spinner, and never this link again (the polls still hold it for a moment)
    setAuthUrl(null);
    setStepStartedAt(Date.now());
    setCodeRejected(false);
    setSendError(null);
    setLinkOpened(false);
    try {
      sessionStorage.removeItem(linkKey);
    } catch {
      /* best-effort */
    }
    void reconnectAgent(slug, agentRef.current === "codex" ? "codex" : "claude-code").then((r) => {
      if (r?.error) deadLink.current = null; // no new login: the old link is all there is
    });
  };
  const [sessionUrl, setSessionUrl] = useState<string | null>(props.sessionUrl);
  const [stepStartedAt, setStepStartedAt] = useState<number>(Date.now());
  const [, forceTick] = useState(0);
  const clientRef = useRef<TerminalClient | null>(null);
  const phaseRef = useRef<SetupStep>(initialStep);
  phaseRef.current = phase;

  const [previewPublic, setPreviewPub] = useState(props.previewPublic);
  const [autoUpdate, setAutoUpdateState] = useState<"inherit" | "off">(props.autoUpdate ?? "inherit");
  const [appWatch, setAppWatchState] = useState(props.appWatch ?? true);
  const [appAutoUpdate, setAppAutoUpdateState] = useState(props.appAutoUpdate ?? true);
  const [badge, setBadgeState] = useState(props.badge ?? false);
  const [walkthroughDone, setWalkthroughDone] = useState(false);
  // "Replay walkthrough" (from Details) forces the tour once more this session even
  // though the per-user flag says seen. Reset when the tour finishes.
  const [walkthroughReplay, setWalkthroughReplay] = useState(false);
  // Deep-link post-create walkthrough (deeplink-onboarding): the pod landed here with
  // `?from=deeplink` (set by launch-configure.tsx right after Create). Dismissed locally + the
  // URL flag stripped, so a refresh after dismissal never re-shows it.
  const [deeplinkDone, setDeeplinkDone] = useState(false);
  const [resizeOpen, setResizeOpen] = useState(false);
  const [resizeTo, setResizeTo] = useState<PodSize>(size);
  // Older pods keep the disk they were created with when a tier's disk grows (XL 40 → 96 GB, 2026-10).
  // The same size is then still worth applying: the resize grows the disk to the tier.
  const diskBelowTier = diskGb < (POD_TIERS[size]?.diskGb ?? 0);
  // OSS live-resize state (cpus cores / memory MB; null ⇒ unlimited), seeded from the pod's current.
  const [resizeCpus, setResizeCpus] = useState<number | null>(podCpus);
  const [resizeMemoryMb, setResizeMemoryMb] = useState<number | null>(podMemoryMb);
  const [name, setName] = useState(props.name);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(props.name ?? "");
  const [removing, setRemoving] = useState(false);
  // Seeded from the DURABLE row state (updatingSince), so re-entering the cockpit
  // mid-update shows "Updating…" straight from the backend. The poll below keeps
  // it live and calls router.refresh() when the backend says it's done.
  // Local mirror so the ROW DESCRIPTION updates the moment the modal saves. The description is
  // where an owner reads what the pod is actually doing, so a stale one is worse than none:
  // this mechanism's failures are silent, and a row that lies about them hides exactly that.
  const [agentic, setAgentic] = useState<AgenticBehavior>(() => ({
    hold: relentlessHold,
    wake: relentlessWake,
    autopick: relentlessAutopick,
    schedule: normalizeSchedule(relentlessSettings?.schedule) ?? DEFAULT_SCHEDULE,
    questions: normalizeQuestions(relentlessSettings?.questions) ?? questionsFromLegacy({ wake: relentlessWake, autopick: relentlessAutopick }),
  }));
  const [updating, setUpdating] = useState(Boolean(updatingSince));
  // Agent Control-tab full-page wizards (agent-control-wizards): user-initiated takeovers, gated like
  // update below. `pairingOpen` = Codex pairing; `signinWizard` = Claude sign-in/reconnect.
  // Agent wizards are backed by a `?wiz=` URL param, NOT ephemeral state — so a page refresh mid-sign-in
  // or mid-pairing lands you back in the wizard instead of vanishing (like update, which survives via
  // durable state). `wiz` = "pair" | "signin:<agent>" | "reconnect:<agent>".
  // Optimistic: the wizard opens on the TAP, not when router.replace has re-rendered the page — that took
  // seconds, so "Reconnect" and "Pair another device" looked dead on a phone (owner, 2026-11-11).
  const [pendingWiz, setPendingWiz] = useState<string | null | undefined>(undefined);
  const urlWiz = searchParams.get("wiz");
  useEffect(() => {
    if (pendingWiz !== undefined && pendingWiz === urlWiz) setPendingWiz(undefined);
  }, [pendingWiz, urlWiz]);
  const wiz = pendingWiz !== undefined ? pendingWiz : urlWiz;
  const setWiz = (v: string | null) => {
    setPendingWiz(v);
    const params = new URLSearchParams(Array.from(searchParams.entries()));
    if (v) params.set("wiz", v);
    else params.delete("wiz");
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };
  const pairingOpen = wiz === "pair";
  const signinWizard = wiz?.startsWith("signin:")
    ? { agentId: wiz.slice("signin:".length), mode: "signin" as const }
    : wiz?.startsWith("reconnect:")
      ? { agentId: wiz.slice("reconnect:".length), mode: "reconnect" as const }
      : null;
  // After a Claude login was RENEWED (reconnect of a dead login, or the 1-year token), suggest a passkey on
  // claude.ai once — never after a first-time sign-in (ClaudePasskeyTip remembers a dismissal).
  const [passkeyTip, setPasskeyTip] = useState(false);
  const openPairing = () => {
    setWiz("pair");
  };
  const closePairing = () => {
    setWiz(null);
  };
  // Live agent signals for THIS pod — the SAME feed (and cache: qk.liveSignals) the dashboard cards
  // use, so the page shows the SAME activity state (Working / Idle / Waiting) and matching colours
  // instead of a bare "Running". react-query: cached (navigating pod→cockpit paints instantly),
  // polled 10s, paused while the tab is hidden.
  const { data: live = null, isSuccess: liveLoaded, dataUpdatedAt: liveAt } = useQuery({
    queryKey: qk.liveSignals(),
    enabled: status === "running",
    refetchInterval: 10_000,
    // The owner feed returns every pod; narrow to THIS one in a select so the header re-renders only
    // when its own signals change.
    select: (rows): PodCardLive | null => {
      const r = rows.find((x) => x.id === slug);
      return r
        ? {
            status: r.status,
            updating: r.updating,
            agentStatus: r.agentStatus,
            codexStatus: r.codexStatus,
            agentWaitingFor: r.agentWaitingFor,
            agentBackgroundTasks: r.agentBackgroundTasks,
            setupProgress: r.setupProgress,
            agentIdleMs: r.agentIdleMs,
            agents: r.agents,
            appListening: r.appListening,
            criticalIssue: r.criticalIssue,
            unreachable: r.unreachable,
            updateHolds: r.updateHolds,
          }
        : null;
    },
    queryFn: () => apiGet<PodLiveSignals[]>("/api/pods/live-signals"),
  });
  // Optimistic suspend/resume label. These actions take several seconds (handoff +
  // provider stop/start); running them through `act()`/useTransition made the pending
  // server action block the router, freezing nav (reported live). Like runUpdate/resize,
  // we fire them OUTSIDE a transition and show local progress; cleared when the real
  // status flip lands.
  const [lifecycleBusy, setLifecycleBusy] = useState<null | "suspend" | "resume">(null);
  useEffect(() => {
    setLifecycleBusy(null);
  }, [status]);
  const [updateStage, setUpdateStage] = useState<string | null>(updateStageInitial);
  const [maintenanceKind, setMaintenanceKind] = useState<"update" | "resize" | "move" | "resume" | null>(
    maintenanceKindInitial,
  );
  // One transient concept, two kinds, read from the row rather than parsed out of a
  // stage string. The prefix version worked but made a string a contract between the
  // control plane and this component — the kind of coupling nobody remembers.
  const transientKind = maintenanceKind === "resize" ? "resizing" : "updating";
  const [updateStartedAt, setUpdateStartedAt] = useState<number | null>(
    updatingSince ? Date.parse(updatingSince) : null,
  );
  const savingName = useRef(false);
  const [actionError, setActionError] = useState<string | null>(null);
  // The pod's own reported issues (/healthz), NOT `podway doctor`. Doctor is an on-demand action that
  // can also --fix; running it on a timer to light a dot would be both expensive and invasive. healthz
  // is the passive signal, and it already carries the agent-login findings — so ONE fetch feeds both
  // the Control dot and the Admin dot, and neither can disagree with the health panel.
  const [podIssues, setPodIssues] = useState<{ id: string; severity: string; agent?: string }[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () =>
      getPodIssues(slug)
        .then((rows) => {
          if (alive) setPodIssues(rows);
        })
        .catch(() => undefined); // a dot is not worth surfacing a fetch error for
    load();
    const t = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [slug]);

  // An agent-scoped finding means the AGENT needs the owner (its sign-in expired, it is stuck at a
  // gate) — that is a Control-tab concern. Everything else is pod machinery, which lives in Admin.
  const agentNeedsOwner = podIssues.some((i) => i.agent && i.severity !== "info");
  // An agent's own background job is never the owner's (alerts option B): no dot for it.
  const podNeedsOwner = podIssues.some((i) => !i.agent && i.severity !== "info" && !agentJobOf(i.id));

  // Secret requests light the Secrets tab's dot — open agent requests ONLY (never unset declared secrets).
  // The SAME react-query entry the Secrets panel reads, so the panel's save/dismiss invalidation clears the
  // dot at once. It used to be a private 60s poll the panel couldn't refresh: the dot outlived the save.
  const { data: secretsData } = useQuery({
    queryKey: qk.secrets(slug),
    queryFn: () => apiGet<{ requests: unknown[] }>(`/api/pods/${slug}/secrets`),
    refetchInterval: 60_000,
  });
  const pendingSecretCount = secretsData?.requests?.length ?? 0;

  const [confirm, setConfirm] = useState<{
    title: string;
    message?: React.ReactNode;
    /** Amber callout for actions that cut a live agent session (update/suspend).
     * Rendered as its own block, NOT inside AlertDialogDescription — that is a
     * <p>, and a <div> inside it is invalid HTML. */
    warning?: React.ReactNode;
    confirmLabel: string;
    /** Label for the safe button. Defaults to "Cancel"; set it when the action itself is a "cancel",
     * so the two buttons never read alike (a translated "Cancel" vs "Cancel setup" deleted a pod, 2026-10-27). */
    cancelLabel?: string;
    danger?: boolean;
    run: () => void;
  } | null>(null);

  // Agent-aware onboarding. Claude and Codex sign in DIFFERENTLY: Claude shows an
  // auth URL and you paste a code back into the CLI; Codex uses a device-code flow
  // (open a link, enter a one-time code on OpenAI's site — nothing pasted back),
  // shown live in the terminal.
  const isCodex = agent === "codex";
  const agentRef = useRef(agent);
  agentRef.current = agent;
  // For Codex the field carries the device CODE; a Claude link left over from before a switch is not one.
  const shownAuthUrl = isCodex && authUrl && isAuthUrl(authUrl) ? null : authUrl;
  const { confirm: confirmDelete, dialog: deleteDialog } = useConfirm();
  const { confirm: confirmRestart, dialog: restartDialog } = useConfirm();
  /** Restart app (Admin tab) and the same button on the Secrets tab, where it also gives the app its new keys. */
  const restartApp = async () => {
    const ok = await confirmRestart({
      title: "Restart the app?",
      message: "The app stops and starts again. Your data is kept.",
      warning: "Anyone using the app right now is cut off until it is back.",
      confirmLabel: "Restart app",
    });
    if (!ok) return;
    setRestartingApp(true);
    setAppRestarted(false);
    setActionError(null);
    track("app_restarted", { pod_id: slug, environment: environmentName });
    const r = await restartPodApp(slug);
    setRestartingApp(false);
    if (r?.error) setActionError(`Couldn't restart the app: ${r.error}`);
    else setAppRestarted(true);
  };
  const [restartingApp, setRestartingApp] = useState(false);
  const [appRestarted, setAppRestarted] = useState(false);
  // An app's first open can sit on a blank page for 15-30 s (Uptime Kuma, podway ops 2026-11-23): say so
  // for its first 10 minutes. Read once at mount — a hint, not a live clock.
  const [appFirstStart] = useState(() => appPod && Date.now() - Date.parse(createdAt) < 10 * 60_000);
  // Multi-agent (slice 3): the cockpit renders CONNECTION state, not agent count.
  const agentsKey = (podAgents.length ? podAgents : [agent]).join(",");
  // Stable across renders (keyed by content) — effects and the connect tour depend on it.
  const agentsOnPod = useMemo(() => agentsKey.split(","), [agentsKey]);
  const [addingAgent, setAddingAgent] = useState<string | null>(null);
  const agentName = isCodex ? "Codex" : "Claude";
  const subscription = isCodex ? "OpenAI" : "Claude";

  const effPhase: SetupStep =
    appFirst && (phase === "login" || phase === "agent") ? "ready" : phase;
  const onboarding = effPhase !== "ready";
  // A ?tab= link means "show me that tab": on a phone the strip sat ~1050px down a 664px screen under the
  // preview, so ?tab=admin opened with Admin out of sight (podway ops, iPhone 13, 2026-11-23). Once, when
  // the strip is first on the page and below the fold, scroll it to the top. Desktop: already in view.
  const tabDeepLink = useRef(searchParams.get("tab") !== null);
  useEffect(() => {
    const el = tabsRef.current;
    if (!tabDeepLink.current || onboarding || !el) return;
    tabDeepLink.current = false;
    if (el.getBoundingClientRect().top > window.innerHeight - 160) el.scrollIntoView({ block: "start" });
  }, [onboarding, status]);
  // Deep-link post-create walkthrough (deeplink-onboarding): at ready, once, for a pod created
  // from `/start`. Takes the place of the default coach-mark tour for this pod's first arrival —
  // showing both would bury the two-card "here's your live app" moment the deep link promised
  // under a second, unrelated tour.
  const fromDeeplink = searchParams.get("from") === "deeplink";
  // App-first: Claude is offered as an optional card while it was NEVER signed in. A login that was
  // there and is gone keeps the normal reconnect path (its agent card says so).
  const claudeLive = live?.agents?.find((a) => a.id === "claude-code");
  const claudeLost =
    !!claudeLive &&
    !!(claudeLive.loginExpired || claudeLive.needsReauth ||
      (claudeLive.authState?.state === "needs-login" && claudeLive.authState.reason !== "never"));
  const claudeOffer =
    appFirst && !isCodex && !props.authedAt && !sessionUrl && !claudeLive?.authed && !claudeLost && !!previewUrl;
  // Falls back to the normal coach-mark tour (rather than showing nothing) if this pod somehow
  // has no preview URL yet — Card A needs one to be honest.
  // Not on an app pod without an agent: its own first screens already say what to do, one step at a time.
  const showDeeplinkWalkthrough = fromDeeplink && !onboarding && !deeplinkDone && !!previewUrl && !claudeOffer;
  const showAllTabs = useCallback(() => setShowTabs(true), []);
  const firstScreens = claudeOffer && appFirstStart && status === "running" && !showTabs;
  // The once-per-USER connect tour: shown at ready, before it's been seen/dismissed —
  // or on explicit replay. Once seen on any pod it never re-pops on a new one. Suppressed while
  // the deep-link walkthrough is showing (see above).
  const showWalkthrough =
    !onboarding && !walkthroughDone && (walkthroughReplay || !walkthroughSeen) && !showDeeplinkWalkthrough && !claudeOffer;
  // Mark it seen the INSTANT it appears (not only on Done) so a refresh before the
  // owner clicks through doesn't re-pop it. Fire-and-forget; idempotent server-side.
  // Skip while replaying — replay shouldn't re-stamp (it's already stamped).
  useEffect(() => {
    if (showWalkthrough && !walkthroughReplay) void markWalkthroughSeen();
  }, [showWalkthrough, walkthroughReplay]);
  // Dismiss the deep-link walkthrough: stop showing it, strip the one-shot `?from=` flag (so a
  // refresh never re-pops it), and mark the per-user coach-mark tour seen too — the two-card
  // moment already covered "how it works" for this owner; stacking the coach-mark right after it
  // would be more onboarding than the deep link promised.
  const dismissDeeplinkWalkthrough = () => {
    setDeeplinkDone(true);
    // Locally too: `walkthroughSeen` only flips after the server action + a re-render, and in that
    // gap the coach-mark tour popped up right after Done (seen on Next 16's dev timing, 2026-11-06).
    setWalkthroughDone(true);
    void markWalkthroughSeen();
    const params = new URLSearchParams(Array.from(searchParams.entries()));
    params.delete("from");
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };
  // The terminal WS should stay up across running↔waking↔provisioning changes —
  // only the SUSPENDED boundary matters. Keying the connect effect on this
  // boolean (not raw `status`) stops a status flap (resume transitions, the
  // reconcile sweep) from tearing down + rebuilding the terminal every time.
  const connectable = !!gatewayUrl && status !== "suspended";
  // "Sign in through your pod" (agent-credentials: remote sign-in) — for networks that block
  // claude.ai. Only with ?remote_signin=1 — on this URL, or carried from the create link
  // (lib/remote-signin-flag; read after mount, sessionStorage isn't there on the server).
  const [remoteSigninFlag, setRemoteSigninFlag] = useState(searchParams.get("remote_signin") === "1");
  useEffect(() => {
    if (remoteSigninFlagStored()) setRemoteSigninFlag(true);
  }, []);
  const [remoteSigninOpen, setRemoteSigninOpen] = useState(false);
  const remoteSigninAutoOpened = useRef(false);
  // With the flag, the pod's browser IS the Claude sign-in: open it as soon as the step is reached,
  // once (Close keeps it closed; the step's "Open sign-in" reopens it).
  const remoteSigninReady = remoteSigninFlag && !isCodex && phase === "login" && connectable;
  useEffect(() => {
    if (!remoteSigninReady || remoteSigninAutoOpened.current) return;
    remoteSigninAutoOpened.current = true;
    setRemoteSigninOpen(true);
  }, [remoteSigninReady]);
  const display = name?.trim() || slug;
  // Shared visual state (same module the dashboard card uses) so page and card agree.
  const cockpitAgents = podAgents.length ? podAgents : [agent];
  const hasClaudeAgent = cockpitAgents.includes("claude-code") || cockpitAgents.length === 0;
  // Read after mount (sessionStorage) so the server and first client render agree; re-read on every poll.
  const [agentOpActive, setAgentOpActive] = useState(false);
  // Also re-read when the wizard closes (`wiz`): its onDone writes the op, and react-query hands back the SAME
  // `live` object while the polls are unchanged — so a login that landed before onDone left the header on
  // "Waiting for you" while the row showed its steps (agent-progress e2e, CI 2026-11-17).
  useEffect(() => setAgentOpActive(anyAgentOp(slug, agentsOnPod)), [slug, live, agentsOnPod, wiz]);
  const podState = deriveState(status, updating, live, hasClaudeAgent, {
    // A sign-in/reconnect/restart in progress (the agent row shows its steps): the header reads "Starting".
    starting: agentOpActive,
  });
  const cockpitCodexChip = codexChipFor({
    reachable: status === "running" && !onboarding,
    onboarding,
    hasClaude: hasClaudeAgent,
    agents: cockpitAgents,
    codexStatus: live?.codexStatus ?? null,
  });
  // App-first with no agent: no "Setup" agent chip (there is no agent to report on).
  const activityChip = claudeOffer
    ? null
    : podState.chip
    ? { label: podState.chip.label, className: podState.chip.className, dot: podState.chip.dot, pulse: podState.chip.pulse }
    : cockpitCodexChip
      ? {
          label: cockpitCodexChip.label,
          className: cockpitCodexChip.className,
          dot: cockpitCodexChip.label === "Working" ? "bg-success" : "bg-muted-foreground/70",
          pulse: cockpitCodexChip.label === "Working",
        }
      : null;
  // Running but the first live poll hasn't returned yet → a neutral loading indicator (not the
  // lifecycle "Running", which would then flip to Idle). Once loaded with no activity chip, we fall
  // through to the lifecycle badge.
  const activityLoading =
    status === "running" && !onboarding && !updating && !liveLoaded && !activityChip;

  useEffect(() => setStepStartedAt(Date.now()), [phase]);

  useEffect(() => {
    if (!onboarding) return;
    const t = setInterval(() => forceTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [onboarding]);

  // One poll refresh in flight at a time. A refresh that takes longer than the interval (a loaded
  // server: CI measured 3-7 s per cockpit render) was superseded by the next before it committed, every
  // time, so the server's new step never reached the page and the cockpit sat on Connect after sign-in.
  // isRefreshing stays true until the refreshed tree commits; the 20 s cap re-arms a refresh that hangs.
  const [isRefreshing, startRefresh] = useTransition();
  const refreshStartedAt = useRef(0);
  const refreshBusy = useRef(false);
  refreshBusy.current = isRefreshing;
  useEffect(() => {
    const transitional = status === "provisioning" || status === "waking";
    if ((!onboarding && !transitional) || editing) return;
    const t = setInterval(() => {
      if (document.hidden) return;
      if (refreshBusy.current && Date.now() - refreshStartedAt.current < 20_000) return;
      refreshStartedAt.current = Date.now();
      startRefresh(() => router.refresh());
    }, 3500);
    return () => clearInterval(t);
  }, [onboarding, status, router, editing]);

  useEffect(() => {
    // A suspended pod stays down until the owner clicks Resume (explicit
    // suspend/resume — the gateway no longer auto-wakes on connect, and it now
    // rejects a terminal WS to a suspended pod with 409). So don't even dial: a
    // suspended pod is past onboarding and its session URL is already persisted.
    // Resume is the only wake path; status then flips to running and this
    // reconnects. The live status/links stream is only needed while onboarding
    // or running.
    if (!connectable) return;
    const client = new TerminalClient({
      gatewayUrl,
      podId: slug,
      tokenProvider: terminalTokenProvider(gatewayUrl, slug),
    });
    clientRef.current = client;
    client.on("status", (s) => {
      if (typeof s.codeRejections === "number") {
        const before = rejectionsSeen.current;
        rejectionsSeen.current = s.codeRejections;
        if (before != null && s.codeRejections > before && submittedFor.current) markRejected("pod");
      }
      const cred = s.cred;
      if (!cred) return;
      // An app pod has no Connect step: it leaves "creating" when the server says it runs (app-first).
      if (!cred.authed && phaseRef.current === "creating" && !appFirst) setPhase("login");
      if (cred.authed && (phaseRef.current === "creating" || phaseRef.current === "login")) {
        setPhase("agent");
      }
    });
    client.on("links", (urls) => {
      for (const u of urls) {
        if (isSessionUrl(u)) setSessionUrl(u);
        // A Claude link is never a Codex pod's code (a set-up switch leaves the unsigned Claude running).
        else if (isAuthUrl(u) && agentRef.current !== "codex") takeLink(u);
      }
    });
    client.connect();
    return () => {
      client.close();
      clientRef.current = null;
    };
    // Keyed on `connectable` (suspended boundary), not raw status, so
    // running↔waking flaps don't reconnect. gatewayUrl/slug are stable props.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, connectable]);

  useEffect(() => {
    if (sessionUrl && phase !== "ready") setPhase("ready");
  }, [sessionUrl, phase]);

  // Sign-in funnel: the moment the user watched sign-in succeed (Connect → past it), from either
  // path (the live credential frame or the server's step on refresh). Once per page.
  const signinPhase = useRef(phase);
  useEffect(() => {
    if (signinPhase.current === "login" && (phase === "agent" || phase === "ready")) {
      track("agent_signed_in", { agent: isCodex ? "codex" : "claude" });
      if (submittedFor.current !== null) trackPaste("ok", isCodex ? "codex" : "claude");
      trackSigninResult("success", {
        agent: isCodex ? "codex" : "claude",
        plan: live?.agents?.find((a) => a.id === (isCodex ? "codex" : "claude-code"))?.plan ?? null,
      });
    }
    signinPhase.current = phase;
  }, [phase, isCodex]);

  // Adopt the SERVER's step when it has moved ahead of ours. `phase` is seeded from
  // `initialStep` with useState, which ignores later prop values — so without this the
  // 3.5s router.refresh() re-derives the right step server-side and the client happily
  // ignores it. The only other way out of "creating" is a credential frame over the
  // terminal WS, so any WS problem pinned the cockpit on "Create" forever (seen live on
  // civic-turkey-be0b). Forward-only: never drag the user back a step, since the client
  // legitimately runs ahead of durable state (e.g. it saw the agent start before
  // authedAt was persisted).
  useEffect(() => {
    const order: SetupStep[] = ["creating", "login", "agent", "ready"];
    if (order.indexOf(initialStep) > order.indexOf(phaseRef.current)) setPhase(initialStep);
  }, [initialStep]);

  // Suspending ends the pod's Claude session, and the resume brings up a NEW one
  // with a NEW hand-off URL. The poll below only runs while we DON'T have a URL,
  // so without this the client kept serving the pre-suspend link and "Continue in
  // Claude" opened a dead session until a manual refresh (reported 2026-07-23).
  // Drop the held link the moment the pod stops running; the poll refills it on
  // the way back up.
  const prevStatus = useRef(status);
  useEffect(() => {
    if (prevStatus.current === "running" && status !== "running") setSessionUrl(null);
    prevStatus.current = status;
  }, [status]);

  // Image-update progress. The action returns as soon as the update STARTS, so
  // the real stage + elapsed come from polling the event-derived progress. This
  // is what makes the update legible instead of a button stuck on "Updating…".
  const updateElapsed = updateStartedAt ? Math.round((Date.now() - updateStartedAt) / 1000) : 0;
  // Poll the event-derived progress while updating (react-query: gated by `enabled`, bounded retry so
  // a failed poll doesn't strand the "Updating…" UI). The side effects (advance stage, finish) run in
  // an effect that reacts to the freshest poll result.
  const { data: updateProg } = useQuery({
    queryKey: qk.updateProgress(slug),
    enabled: updating,
    refetchInterval: 3000,
    queryFn: () => podUpdateProgress(slug),
  });
  // A resume that builds a new machine starts on the server: the row says so on the next refresh.
  useEffect(() => {
    if (!updatingSince || maintenanceKindInitial !== "resume") return;
    setMaintenanceKind("resume");
    setUpdateStartedAt(Date.parse(updatingSince));
    setUpdating(true);
  }, [updatingSince, maintenanceKindInitial]);
  useEffect(() => {
    if (!updating || !updateProg) return;
    setUpdateStage(updateProg.stage);
    if (updateProg.startedAt) setUpdateStartedAt(Date.parse(updateProg.startedAt));
    if (!updateProg.active) {
      setUpdating(false);
      const resume = maintenanceKind === "resume";
      if (updateProg.error) setActionError(resume ? updateProg.error : `Couldn't update: ${updateProg.error}`);
      if (!updateProg.error || resume) router.refresh(); // a failed resume is suspended again
      queryClient.setQueryData(qk.updateProgress(slug), null); // the next operation must not read this answer
    }
  }, [updateProg, updating, router, maintenanceKind, queryClient, slug]);
  useEffect(() => {
    if (!updating) return;
    const secs = setInterval(() => forceTick((n) => n + 1), 1000); // elapsed counter
    return () => clearInterval(secs);
  }, [updating]);


  // The RC hand-off link: this CLI version never streams a "links" frame to the
  // client, so the WS handler above never fires. The server DOES capture the URL
  // (reconcile reads /healthz). Poll for it while we don't have one and the pod
  // is running — surfaces "Continue in Claude" and advances onboarding. Bounded
  // so a pod that never enables RC doesn't poll forever.
  useEffect(() => {
    if (sessionUrl || status !== "running") return;
    let tries = 0;
    let stop = false;
    const poll = async () => {
      const url = await getPodSessionUrl(slug).catch(() => null);
      if (url && !stop) setSessionUrl(url);
    };
    void poll(); // immediately — the URL is usually already captured server-side
    const t = setInterval(() => {
      if (stop || ++tries > 45) return clearInterval(t); // ~4 min at 5s
      void poll();
    }, 5000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [sessionUrl, status, slug]);

  // Poll the captured sign-in value during the login step. Claude gets its auth
  // URL live via the WS "links" frame above, but a Codex pod's one-time device
  // CODE is scraped from the terminal by the GATEWAY and persisted server-side —
  // no frame reaches this client — so without this poll the panel sits at
  // "Getting your sign-in code…" forever even though the code is already in the DB
  // (seen live on improved-tapir-143b, 2026-07-25). Stops as soon as a value lands.
  useEffect(() => {
    // Also polls while a submitted code is pending: a rejected code makes the pod-agent restart the login,
    // and the NEW link must reach the card (2026-10-15 dead end).
    if ((shownAuthUrl && !authSubmitting) || phase !== "login" || status !== "running") return;
    let tries = 0;
    let stop = false;
    const poll = async () => {
      const v = await getPodAuthUrl(slug).catch(() => null);
      if (v && !stop) takeLink(v);
    };
    void poll(); // immediately — the code is often already captured server-side
    const t = setInterval(() => {
      if (stop || ++tries > 90) return clearInterval(t); // ~4.5 min at 3s
      void poll();
    }, 3000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [shownAuthUrl, authSubmitting, phase, status, slug]);

  // The Connect step is open: ask the pod to start the login. It runs none until someone connects the agent, and
  // the answer carries the link. Repeated until there is one (the pod may still be booting); it does nothing
  // while a login already runs.
  const needsLink = phase === "login" && status === "running" && !shownAuthUrl;
  useEffect(() => {
    if (!needsLink) return;
    let stop = false;
    let t: number | undefined;
    const ask = async () => {
      const r = await connectAgent(slug, isCodex ? "codex" : "claude-code");
      if (stop) return;
      if (r.authUrl && r.authUrl !== deadLink.current) setAuthUrl(r.authUrl);
      else t = window.setTimeout(ask, 5_000);
    };
    void ask();
    return () => {
      stop = true;
      window.clearTimeout(t);
    };
  }, [needsLink, slug, isCodex]);
  // The owner left this step open and the pod ended the login: say the link expired instead of offering a dead
  // one. Only a status READ a minute after the link counts: the poll stops while this tab is hidden, and it is hidden
  // whenever the owner is on Claude's page. Going by the clock called good links expired (5 people, 23-26 Dec 2026).
  const linkSince = useRef(0);
  useEffect(() => {
    linkSince.current = Date.now();
  }, [shownAuthUrl]);
  // Read on every render (one a second while onboarding): an unchanged poll hands back the same `live` object.
  const connecting = live?.agents?.find((x) => x.id === (isCodex ? "codex" : "claude-code"));
  const linkDead =
    phase === "login" && !!shownAuthUrl && liveAt - linkSince.current > 60_000 &&
    connecting?.connected === false && connecting.authState?.state === "needs-login";
  useEffect(() => {
    if (linkDead) setCodeRejected("expired");
  }, [linkDead]);

  useEffect(() => {
    if (phase !== "agent") return;
    // Match the SERVER's ready-wait window (deriveSetupStep uses the same
    // agent-aware value), so the client's "call it ready" moment agrees with what
    // a refresh re-derives — otherwise there was a gap where the client showed
    // "ready" but reloading reverted to "agent". Codex has no RC session URL to
    // wait for, so it flips to ready after a short grace instead of the 90s RC
    // fallback (which left the cockpit on "Starting your agent" while Codex was
    // already answering).
    const wait = readyWaitMsForAgent(agent);
    const t = setInterval(() => {
      if (Date.now() - stepStartedAt > wait) setPhase("ready");
    }, 1000);
    return () => clearInterval(t);
  }, [phase, stepStartedAt, agent]);

  const elapsed = Math.floor((Date.now() - stepStartedAt) / 1000);
  // Signed in with a Claude Team/Enterprise login whose Remote Control is off (needs an org Owner).
  const orgPlan = orgPlanRcOff(live?.agents?.find((a) => a.id === "claude-code"));

  function submitCode(pasted?: string) {
    const code = (pasted ?? authCode).trim();
    if (!code) return;
    // Always over HTTP, never the terminal WebSocket. On a phone the user leaves for the Claude page to get
    // the code; the browser suspends this tab and closes its socket, and TerminalClient.send DROPS input
    // on a closed socket — so the code silently never arrived (Android sign-up, 2026-10-15). The HTTP
    // action also types into the window that is asking (the signin window) and returns its error.
    void sendAgentSigninCode(slug, agent, code).then((r) => {
      if (!r?.error) return;
      setCodeSent(false);
      // The login had already ended (its link is older than 15 minutes): a new link, not "paste it again".
      if (!isCodex && /expired/.test(r.error)) return markRejected("expired");
      submittedFor.current = null;
      setAuthSubmitting(false);
      setSendError(r.error);
      trackSigninResult("fail", { agent: isCodex ? "codex" : "claude", reason: "send", error: r.error });
      trackPaste(/expired/.test(r.error) ? "expired" : "rejected", isCodex ? "codex" : "claude", "send");
    });
    submittedFor.current = authUrl;
    setSendError(null);
    setCodeRejected(false);
    setCodeSent(true);
    setAuthSubmitting(true);
    window.setTimeout(() => setCodeSent(false), 2000); // "Sent ✓" flashes, then → "Authenticating…"
    // No silent fallback: the 30 s paste timeout above says what happened.
  }

  const act = (fn: () => Promise<{ error?: string } | void>, label: string) => {
    setActionError(null);
    start(async () => {
      const r = await fn();
      if (r && "error" in r && r.error) setActionError(`Couldn't ${label}: ${r.error}`);
      router.refresh();
    });
  };

  /** Delete, from any state (running, waking, suspended, stuck removing): confirm, then "Deleting…" on the
   * button until the server answers; an error shows in the banner, which the suspended view renders too
   * (QA 2026-11-23: a failed Delete on a pod that flipped to suspended showed nothing at all). */
  const askDelete = async () => {
    const ok = await confirmDelete({
      title: "Delete this pod?",
      message: "The machine, its volume, and its Claude login are removed for good. This can’t be undone.",
      confirmLabel: "Delete pod",
      destructive: true,
    });
    if (!ok) return;
    setRemoving(true);
    setActionError(null);
    track("pod_deleted", { pod_id: slug, environment: environmentName });
    start(async () => {
      const r = await destroyPod(slug);
      if (r?.error) {
        setRemoving(false);
        setActionError(`Couldn't delete pod: ${r.error}`);
      } else {
        router.push("/dashboard");
      }
    });
  };

  /** Start the image update. Extracted so the merged dialog and the no-manifest
   * fallback confirm run the SAME thing. */
  /** Enable a supported agent that isn't on the pod yet — the Control tab's "Enable {agent}" row.
   * Same confirm + add flow the old "Add an agent" block used. */
  const enableAgent = (a: string) =>
    setConfirm({
      title: `Add ${agentLabel(a)} to this pod?`,
      message: (
        <>
          It starts in its own terminal tab, alongside {agentLabel(agent)} — which keeps running,
          uninterrupted.
        </>
      ),
      warning: (
        <>
          Both agents share this pod&rsquo;s <strong>workspace</strong> and preview port. Switch between
          them rather than running both at once on the same files.
        </>
      ),
      confirmLabel: `Add ${agentLabel(a)}`,
      run: () => {
        setAddingAgent(a);
        setActionError(null);
        track("pod_agent_added", { pod_id: slug, environment: environmentName, agent: a });
        void addPodAgent(slug, a)
          .then((r) => {
            if (r?.error) setActionError(`Couldn't add ${agentLabel(a)}: ${r.error}`);
            // Straight on to sign-in (codex-first-class 3.1): the next step was a separate button the
            // owner had to find on the refreshed card.
            else setWiz(`signin:${a}`);
          })
          .finally(() => setAddingAgent(null));
      },
    });

  // A running job holds updates (update-hold): a manual Update still works, but its confirm names the job.
  const updateHold = live?.updateHolds?.find((h) => Date.parse(h.until) > Date.now());
  const updateWarning = updateHold ? updateHoldWarning(updateHold) : SESSION_INTERRUPT_WARNING;

  const runUpdate = () => {
    setUpdating(true);
    setUpdateStage(null);
    setMaintenanceKind("update");
    setUpdateStartedAt(Date.now());
    setActionError(null);
    track("pod_update_initiated", { pod_id: slug, environment: environmentName });
    // NOT wrapped in start()/useTransition: the action returns immediately and a
    // transition would re-couple the button to the router. Progress arrives via
    // the poll below.
    void updatePodImage(slug).then((r) => {
      if (r?.error) {
        setUpdating(false);
        setActionError(`Couldn't update: ${r.error}`);
      }
    });
  };

  const saveName = () => {
    if (savingName.current) return;
    setEditing(false);
    const next = draft.trim();
    if (next === (name ?? "")) return;
    savingName.current = true;
    const previous = name;
    setName(next || null);
    // A Next server action is canceled when the owner leaves this page while it is
    // pending. A tiny keepalive request finishes across navigation, so the fleet
    // roster cannot silently keep the old name after the cockpit showed the new one.
    void fetch(`/api/pods/${encodeURIComponent(slug)}/name`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ name: next }),
      keepalive: true,
    })
      .then(async (r) => {
        if (!r.ok) {
          const body = (await r.json().catch(() => null)) as { error?: string } | null;
          throw new Error(body?.error || `request failed (${r.status})`);
        }
        router.refresh();
      })
      .catch((e) => {
        setName(previous);
        setActionError(`Couldn't rename: ${e instanceof Error ? e.message : String(e)}`);
      })
      .finally(() => {
        savingName.current = false;
      });
  };

  const agentsLabel = (podAgents ?? [agent]).join(", ");

  /**
   * Which full-page takeover is replacing the cockpit right now (null = none). Mirrors the
   * early-return chain below IN ORDER, so the value names the view that actually renders.
   *
   * A takeover swaps the whole view, but the browser keeps the SCROLL OFFSET of the page you were
   * on. Pressing Update — or opening any wizard — from a control far down a long mobile cockpit
   * therefore dropped you into the middle or bottom of the new flow instead of its first line
   * (owner report, 2026-08-27). Deriving one key here (rather than adding a scroll to each of the
   * six takeover components) means a future takeover added to the chain is covered by default.
   */
  const takeover = onboarding
    ? null
    : updating
      ? "updating"
      : pairingOpen
          ? "pairing"
          : signinWizard
            ? `signin:${signinWizard.agentId}:${signinWizard.mode}`
            : null;
  useEffect(() => {
    // scrollViewToTop, NOT window.scrollTo: the dashboard shell scrolls its <main>, so the window's
    // own scrollY is always 0 here and scrolling the window would be a silent no-op.
    if (takeover) scrollViewToTop(tabsRef.current);
  }, [takeover]);

  // During a transition the cockpit IS the transition — replace it wholesale rather than
  // disabling controls in place. Gated AFTER all hooks (React rules), so the update-poll and
  // WS effects keep running; when the state clears, this falls through to the cockpit below.
  // Not while onboarding — that has its own guided setup flow.
  if (updating && !onboarding) {
    return (
      <PodUpdating
        name={name}
        slug={slug}
        environmentName={environmentName}
        agentsLabel={agentsLabel}
        kind={maintenanceKind === "resume" ? "resume" : transientKind === "resizing" ? "resize" : "update"}
        stage={updateStage}
        elapsedSec={updateElapsed}
        operation={updateProg?.operation ?? operationInitial}
        oomLast24h={updateProg?.oomLast24h ?? 0}
      />
    );
  }

  // QUEUED for a batch update: the same full-page takeover, for the same reason. The pod is
  // healthy right now, but a bulk update recreates pods ONE AT A TIME, so it may sit here ~36
  // minutes in a 24-pod batch and then restart without warning. Letting the owner work in that
  // window means cutting them off part-way through a change.
  //
  // The web TERMINAL deliberately stays open (owner call, 2026-09-06). A deliberate asymmetry,
  // not an oversight: the cockpit's controls mutate durable pod state a recreate can interrupt
  // half-applied, whereas a terminal session is the owner's own work and already interruptible.
  // Locking someone out of a healthy pod for ~36 minutes to spare them a ~90s restart is the
  // worse trade, so the copy says controls are paused and POINTS AT the terminal rather than
  // claiming the pod is unreachable.
  if (updateQueuedSince && !updating && !onboarding) {
    return (
      <PodUpdating
        name={name}
        slug={slug}
        environmentName={environmentName}
        agentsLabel={agentsLabel}
        kind="queued"
        stage={null}
        elapsedSec={0}
        aheadCount={queueAhead}
      />
    );
  }
  // Codex pairing / Claude sign-in take over the cockpit the same way (user-initiated from the Control
  // tab). They return to the cockpit on close, or — for sign-in — automatically once the agent auths.
  if (pairingOpen && !onboarding) {
    return (
      <CodexPairingWizard
        slug={slug}
        name={name}
        onClose={closePairing}
        onPaired={() => {
          void queryClient.invalidateQueries({ queryKey: qk.codexDevices(slug) });
          closePairing();
        }}
      />
    );
  }
  if (signinWizard && !onboarding) {
    const kind: AuthStepKind = signinWizard.agentId === "codex" ? "codex-device" : "claude-subscription";
    return (
      <ProviderAuthWizard
        slug={slug}
        name={name}
        environmentName={environmentName}
        steps={[{ provider: signinWizard.agentId as ProviderId, kind }]}
        stepIndex={0}
        onStepIndex={() => {}}
        // Back to the pod with a clear "✓ connected" (owner, 2026-11-11: a finished Codex sign-in jumped into
        // pairing he had not asked for). Pairing the ChatGPT app stays an optional action on the Codex row.
        onDone={() => {
          const codex = signinWizard.agentId === "codex";
          // The agent row's stepper takes over (Sign in ✓ · Start · Connect) — no separate "connected" pill
          // that disagreed with the row (owner, 2026-11-12).
          markAgentOp(slug, signinWizard.agentId, 1);
          if (!codex && signinWizard.mode === "reconnect") setPasskeyTip(true);
          if (codex)
            void clearCodexDevices(slug).then(() => queryClient.invalidateQueries({ queryKey: qk.codexDevices(slug) }));
          setWiz(null);
        }}
        onCancel={() => setWiz(null)}
        reconnect={signinWizard.mode === "reconnect"}
      />
    );
  }
  // The confirm modal is SHARED: it must render in the suspended branch (its Resume calls
  // setConfirm) AND the main cockpit. It used to live only in the main return, so on a suspended
  // pod setConfirm set state with no dialog in the tree to show it — Resume looked dead.
  const confirmDialog = (
    <AlertDialog open={confirm !== null} onOpenChange={(o) => !o && setConfirm(null)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{confirm?.title}</AlertDialogTitle>
          {confirm?.message && <AlertDialogDescription>{confirm.message}</AlertDialogDescription>}
          {confirm?.warning && (
            <div
              role="note"
              className="mt-2 flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-left text-[13px] text-warning"
            >
              <TriangleAlert aria-hidden="true" className="mt-px size-4 shrink-0" />
              <span>{confirm.warning}</span>
            </div>
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{confirm?.cancelLabel ?? "Cancel"}</AlertDialogCancel>
          <AlertDialogAction
            variant={confirm?.danger ? "destructive" : "default"}
            onClick={() => {
              confirm?.run();
              setConfirm(null);
            }}
          >
            {confirm?.confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  // Resuming (status "waking"): the machine is starting but its agent hasn't answered yet. Without this the
  // set-up wizard flashed (Name it / Build / Ready + Delete pod) — deriveSetupStep reads a not-yet-running
  // app pod as "creating" (podway ops lifecycle test, 2026-11-23). The 3.5 s refresh above brings the
  // cockpit back the moment it runs.
  if (status === "waking") {
    return (
      <PodUpdating
        key="resume"
        name={name}
        slug={slug}
        environmentName={environmentName}
        agentsLabel={agentsLabel}
        kind="resume"
        stage={null}
        elapsedSec={0}
      />
    );
  }

  if (status === "suspended") {
    return (
      <>
      <PodSuspended
        name={name}
        slug={slug}
        environmentName={environmentName}
        agentsLabel={agentsLabel}
        sizeLabel={labelForPod(size, diskGb)}
        currentSuspendedMs={usage?.currentSuspendedMs ?? null}
        runningMs={usage?.runningMs ?? 0}
        suspends={usage?.suspends ?? 0}
        lastActiveAt={lastActiveAt}
        onResume={() => {
          setConfirm({
            title: `Resume ${name?.trim() || slug}?`,
            message: oss
              ? "It starts running again."
              : freePod
                ? "It starts running again. It’s your free pod, so there’s nothing to pay."
                : "It starts running again and resumes billing at its monthly price.",
            confirmLabel: "Resume",
            run: () => {
              track("pod_resumed", { pod_id: slug, environment: environmentName });
              act(() => wakePod(slug), "resume");
            },
          });
        }}
        resuming={pending && !removing}
        machineDropped={machineDropped}
        onDelete={askDelete}
        deleting={removing}
        error={actionError}
      />
      {confirmDialog}
      {deleteDialog}
      </>
    );
  }

  return (
    // min-w-0 + max-w-full: the PAGE must never scroll horizontally on mobile (owner req
    // 2026-08-24). Any child wider than the viewport (a long URL/token, a wide row) is contained
    // rather than widening the page; internal scrollers (the tab strip) keep their own overflow-x-auto.
    //
    // The clip that used to live HERE has moved to the shell's scroller. The old comment claimed
    // `overflow-x-clip` "clips without creating a scroll container" — MEASURED FALSE (2026-09-07):
    // Chromium treats a clip container as the containing block for `position: sticky`, so the tab
    // strip stuck to THIS div instead of the viewport and landed ~260px down the page, wedged under
    // the heading. Clipping on the scroller itself contains the same overflow without trapping it.
    <div className="flex min-w-0 max-w-full flex-col gap-5">
      {/* Header */}
      <header className="flex flex-col gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          {activityChip ? (
            <span
              aria-hidden
              className={cn(
                "size-2.5 shrink-0 rounded-full",
                activityChip.dot,
                activityChip.pulse && "animate-pulse",
              )}
            />
          ) : activityLoading ? (
            <span aria-hidden className="size-2.5 shrink-0 animate-pulse rounded-full bg-muted-foreground/40" />
          ) : (
            <StatusDot status={updating ? transientKind : status} />
          )}
          {editing ? (
            <Input
              autoFocus
              data-testid="cockpit-rename"
              value={draft}
              maxLength={60}
              placeholder={slug}
              className="h-9 max-w-xs text-xl font-bold"
              onChange={(e) => setDraft(e.target.value)}
              onBlur={saveName}
              onKeyDown={(e) => {
                if (e.key === "Enter") saveName();
                if (e.key === "Escape") {
                  setDraft(name ?? "");
                  setEditing(false);
                }
              }}
            />
          ) : (
            <button
              data-testid="cockpit-name"
              className="group flex min-w-0 items-center gap-1.5 text-xl font-bold tracking-tight"
              title="Rename"
              onClick={() => {
                setDraft(name ?? "");
                setEditing(true);
              }}
            >
              <span className="truncate">{display}</span>
              <Pencil className="size-3.5 shrink-0 opacity-0 transition-opacity group-hover:opacity-50" />
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 pl-[19px] text-[13px] text-muted-foreground">
          {/* During setup the step bar says where the pod is; a "Needs you" chip and "active just now"
              only confused (owner, 2026-10-18). */}
          {onboarding || claudeOffer ? null : activityChip ? (
            <span
              data-testid="pod-status"
              className={cn(
                "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-semibold",
                activityChip.className,
              )}
            >
              {activityChip.pulse && (
                <span className={cn("size-1.5 animate-pulse rounded-full", activityChip.dot)} aria-hidden />
              )}
              {activityChip.label}
            </span>
          ) : activityLoading ? (
            // First live poll hasn't returned — a neutral pulsing skeleton (matches the dashboard
            // card), never the lifecycle word "Running" which would then flip to Idle/Working.
            <span
              data-testid="pod-status"
              aria-hidden
              className="inline-flex h-[19px] w-14 animate-pulse items-center rounded-md border border-border bg-surface-2"
            />
          ) : (
            <StatusBadge status={updating ? transientKind : status} />
          )}
          <span className={onboarding ? "" : "ml-1"}>{envLabel ?? environmentName}</span>
          {/* The AGENT's real activity (session mtime) — counts remote-control + autonomous work;
              lastActiveAt only sees terminal traffic and goes stale. Falls back until the first poll. */}
          {/* "5m ago" on the server is "6m ago" by the time a slow page hydrates (React #418). */}
          {!onboarding && <span suppressHydrationWarning>
            · active{" "}
            {live?.agentIdleMs != null
              ? ago(new Date(Date.now() - live.agentIdleMs).toISOString())
              : ago(lastActiveAt)}
          </span>}
        </div>
      </header>

      {/* Errors sit under the header, not at the bottom of a long tab where nobody sees them. */}
      {actionError && (
        <p role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive">
          {actionError}
        </p>
      )}

      {passkeyTip && <ClaudePasskeyTip onClose={() => setPasskeyTip(false)} />}

      {/* "Delete pod" sits on the "← Dashboard" row, on the right (owner, 2026-10-18). Its confirm no longer
          offers "Use Codex instead": Codex left set-up (owner, 2026-11-10); it is added from Agents later. */}
      {onboarding && (
        <BackRowAction>
        <button
          type="button"
          data-testid="onboarding-cancel"
          disabled={removing}
          onClick={async () => {
            const ok = await confirmDelete({
              title: "Delete this pod?",
              message:
                "It removes the pod and everything on it.",
              confirmLabel: "Delete",
              destructive: true,
            });
            if (!ok) return;
            setRemoving(true);
            setActionError(null);
            start(async () => {
              const r = await destroyPod(slug);
              if (r?.error) {
                setRemoving(false);
                setActionError(`Couldn't delete the pod: ${r.error}`);
              } else {
                router.push("/dashboard");
              }
            });
          }}
          className="inline-flex shrink-0 items-center text-[13px] text-muted-foreground hover:text-destructive disabled:opacity-60"
        >
          {removing ? "Deleting…" : "Delete pod"}
        </button>
        </BackRowAction>
      )}

      {/* Onboarding hero — the only prominent CTA until ready */}
      {onboarding && (
        // The set-up screens (create-wizard-v1, owner 2026-10-18): the wizard's step bar on top, then ONLY
        // the current step — its title, a one-line hint with the time, and its content.
        <div className="flex flex-col gap-4" data-testid="setup-page">
          <WizardProgress current={phase} appFirst={appFirst} />
          {/* Claude's Connect renders its own title (it changes in place from step 1 to step 2). */}
          {!(phase === "login" && !isCodex) && <StepHeader
            {...(phase === "login"
              ? connectCopy("codex")
              : phase === "creating"
                ? { title: "Build your pod", hint: "About a minute. You can stay on this page." }
                : {
                    title: isCodex ? "Start Codex" : "Open it in the Claude app",
                    hint: "About a minute. The page updates by itself.",
                  })}
          />}

          {phase === "creating" && (
            <>
            <ProvisionStages
              startedAt={Date.parse(createdAt)}
              agent={agent}
              // While the env's own deploy is reporting progress (an app pod pulling its image),
              // the last stage is "Deploying <app>", not "Starting <agent>".
              appName={live?.setupProgress ? (envTitle ?? environmentName) : undefined}
            />
            {live?.setupProgress && (
              // The env's OWN first-boot deploy milestone (add-deploy-progress), e.g. "Pulling baserow…".
              <p className="flex items-start gap-2 text-[13px] text-muted-foreground">
                <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin" />
                <span>{live.setupProgress}</span>
              </p>
            )}
            </>
          )}
          {phase === "login" && (
            <>
            {isCodex && shownAuthUrl?.startsWith("https://") ? (
              // Codex "Paste the link" (browser sign-in): `authUrl` is the ChatGPT link; the same two steps as Claude.
              <ConnectAgent
                agent="codex"
                deviceCode={null}
                browser={{
                  authUrl: shownAuthUrl,
                  waitingSeconds: elapsed,
                  linkOpened,
                  onOpenLink: openedLink,
                  code: authCode,
                  onCode: setAuthCode,
                  onSubmit: (c) => {
                    if (!parseCodexCallback((c ?? authCode).trim())) return setSendError("invalid");
                    submitCode(c);
                  },
                  submitting: authSubmitting,
                  submitted: codeSent,
                  sendError,
                  rejected: codeRejected,
                  onRetryLink: retryLink,
                  onUseCode: () => void reconnectAgent(slug, "codex", "device"),
                }}
              />
            ) : isCodex ? (
              // For a Codex pod on the device-code fallback, `authUrl` carries the DEVICE CODE (the URL is static).
              <ConnectAgent agent="codex" deviceCode={shownAuthUrl} waitingSeconds={elapsed} onUseLink={() => void reconnectAgent(slug, "codex", "browser")} />
            ) : (
              <ConnectAgent
                agent="claude"
                authUrl={authUrl}
                waitingSeconds={elapsed}
                linkOpened={linkOpened}
                onOpenLink={openedLink}
                code={authCode}
                onCode={setAuthCode}
                onSubmit={(c) => linkOpened && submitCode(c)}
                submitting={authSubmitting}
                submitted={codeSent}
                rejected={codeRejected}
                onRetryLink={retryLink}
                sendError={sendError}
                onRemoteSignin={remoteSigninReady ? () => setRemoteSigninOpen(true) : undefined}
              />
            )}
            </>
          )}
          {remoteSigninFlag && !isCodex && (
            <RemoteSigninViewer
              open={remoteSigninOpen}
              onOpenChange={setRemoteSigninOpen}
              gatewayUrl={gatewayUrl}
              podId={slug}
              connected={phase !== "login"}
            />
          )}
          {phase === "agent" && (
            <>
            {!isCodex && (
              <p data-testid="claude-connected" className="inline-flex w-fit items-center gap-2 rounded-lg border border-success/40 bg-success/10 px-3 py-2 text-sm font-medium text-success">
                <Check className="size-4" /> Claude connected
              </p>
            )}
            <p className="flex items-start gap-2 text-[13px] text-muted-foreground">
              <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin" />
              <span>
                {live?.setupProgress ? (
                  // The env's OWN deploy milestone (add-deploy-progress), verbatim + sanitized.
                  <>{live.setupProgress}</>
                ) : isCodex ? (
                  <>Signed in ✓ — starting Codex. The page updates the moment it&rsquo;s ready.</>
                ) : (
                  <>
                    Signed in ✓ — turning on Remote Control so you can use this pod from the Claude app. The
                    page updates the moment it&rsquo;s ready.
                  </>
                )}
              </span>
            </p>
            {orgPlan && (
              <p role="note" className="text-sm text-warning">
                You signed in with a Claude {orgPlan} account. Remote Control stays off until an Owner of your
                Claude organization turns it on in{" "}
                <a href={ORG_RC_ADMIN_URL} target="_blank" rel="noopener noreferrer" className="underline">
                  Claude Code admin settings
                </a>
                .
              </p>
            )}
            </>
          )}
        </div>
      )}

      {/* Ready state (multi-agent redesign, 2026-07-28): Preview is the only
          pod-level action — the agents' own apps are how you reach a pod, and the
          terminal lives in the Admin tab (last resort, not access). Below it, one
          self-contained card per agent (AgentCards), then the add-agent offer as a
          quiet ghost card. */}
      {!onboarding && (
        <div className="flex flex-col gap-2.5">
          {/* Above everything in the ready state: if the pod itself is unwell, that
              outranks its preview and its agents. Renders nothing when healthy. */}
          <HealthStrip slug={slug} running={status === "running"} sessionUrl={sessionUrl} onResize={() => selectTab("settings")} onUpdate={() => selectTab("settings")} />
          {claudeOffer && previewUrl && status === "running" && (
            <AppFirstLanding
              deploying={live?.setupProgress ?? null}
              slug={slug}
              appTitle={envTitle ?? environmentName}
              env={environmentName}
              url={customDomainUrl ?? previewUrl}
              signIn={appSignIn}
              firstStart={appFirstStart}
              onConnect={() => setWiz("signin:claude-code")}
              guide={props.appGuide ?? null}
              openedBefore={props.appOpened ?? false}
              onOpened={showAllTabs}
              agentSignedIn={!!live?.agents?.some((a) => a.authed)}
              watched={appWatch}
              autoUpdates={appAutoUpdate}
              onConnectChatGpt={
                agentsOnPod.includes("codex")
                  ? () => setWiz("signin:codex")
                  : addableAgents.includes("codex")
                    ? () => enableAgent("codex")
                    : undefined
              }
            />
          )}
          {previewUrl && !(claudeOffer && status === "running") && (
            <div data-tour="preview">
              <PreviewCard
                slug={slug}
                url={customDomainUrl ?? previewUrl}
                altUrl={customDomainUrl ? previewUrl : null}
                // The token URL is the preview subdomain's; only use it when the FRAME shows that
                // subdomain. A live custom domain is the primary slot then and needs no token.
                frameUrl={customDomainUrl ? null : previewFrameUrl}
                isPublic={previewPublic}
                running={status === "running"}
                app={appPod}
                firstStart={appFirstStart}
              />
            </div>
          )}
        </div>
      )}

      {/* Controls — tabbed: Settings / Details / Admin. The active tab lives in
          ?tab= so a refresh (or a shared link) stays where you were instead of
          snapping back to Settings. */}
      {/* The cockpit controls appear only once the pod is READY. While it's still
          creating or the user is signing the agent in, the guided setup above is the
          whole story — the tabs would just be noise (and half of them can't act on a
          pod that isn't up yet). */}
      {!onboarding && firstScreens && (
        <Button variant="ghost" size="sm" className="self-center text-muted-foreground" onClick={showAllTabs}>
          Pod settings
        </Button>
      )}
      {!onboarding && !firstScreens && (
      <div ref={tabsRef} className="scroll-mt-[64px] md:scroll-mt-4">
      <div ref={setTabsSentinel} aria-hidden className="h-px" />
      <Tabs value={activeTab} onValueChange={selectTab}>
        {/* FULL-WIDTH sticky bar. Everything that must span the row — the solid background, the
            divider, the vertical spacing — lives HERE, not on TabsList (which is inline-flex/w-fit,
            so a background or border on it only covered the tabs' width and let content scroll
            through the rest of the row when stuck — owner report, 2026-09-08).
              - not stuck: a rule ABOVE separates the tabs from the preview block, with even spacing.
              - stuck:     an opaque background + a rule BELOW gives the bar a clear edge so content
                           scrolling underneath cannot blend into it. */}
        <div
          className={cn(
            "sticky top-[60px] z-20 -mx-4 mb-4 bg-background px-4 sm:-mx-8 sm:px-8 md:top-0",
            tabsStuck
              ? "border-b border-border/60 py-2.5 shadow-[0_1px_0_0_var(--border)]"
              : "mt-1 border-t border-border/60 pt-4",
          )}
        >
        <TabsList variant="line" className="max-w-full justify-start gap-5 overflow-x-auto overflow-y-clip overscroll-x-contain py-1 [-ms-overflow-style:none] [scrollbar-width:none] [touch-action:pan-x] [&::-webkit-scrollbar]:hidden">
          <TabsTrigger value="control" className="flex-none px-0" data-tour="tab-control">
            Control
            {/* The agent needs the owner — a dead sign-in, a gate it will not answer for itself.
                Reconnect lives in this tab, so this is where the dot belongs. */}
            {agentNeedsOwner && <TabDot tone="warning" label="An agent needs you" />}
          </TabsTrigger>
          <TabsTrigger value="settings" className="flex-none px-0" data-tour="tab-settings">Settings</TabsTrigger>
          <TabsTrigger value="secrets" className="flex-none px-0" data-tour="tab-secrets">
            Secrets
            {pendingSecretCount > 0 && (
              <TabDot
                tone="warning"
                label={`${pendingSecretCount} secret${pendingSecretCount === 1 ? "" : "s"} requested`}
              />
            )}
          </TabsTrigger>
          <TabsTrigger value="insights" className="flex-none px-0" data-tour="tab-insights">Insights</TabsTrigger>
          <TabsTrigger value="admin" className="flex-none px-0" data-tour="tab-admin">
            Admin
            {/* ONE colour for "this wants you", matching the pod card, which already renders BOTH
                "Update available" and "Sign-in expired" in warning amber. An earlier version made the
                update dot sky on a news-vs-action distinction that exists nowhere else in the UI —
                and an available update does want a click, so it was never news (owner, 2026-09-06).
                The tab says WHERE to look; its content says what. */}
            {(podNeedsOwner || updateAvailable) && (
              <TabDot
                tone="warning"
                label={podNeedsOwner ? "This pod reported a problem" : "An update is available"}
              />
            )}
          </TabsTrigger>
        </TabsList>
        </div>

        {/* Control — the agents (Claude/Codex), the primary thing you
            do with a pod, so it's the first tab and the default. */}
        <TabsContent value="control" className="min-h-[20rem]">
          {/* ONE card of rows (like Settings): Claude + Codex always shown (an Enable row when not on
              the pod). Divider rows come from each row's `border-t first:border-t-0`. */}
          <Card className="gap-1 border-0 bg-transparent py-0 shadow-none">
            <CardContent className="px-0">
              <AgentCards
                slug={slug}
                podName={props.name}
                status={status}
                primaryAgent={agent}
                agentsOnPod={agentsOnPod}
                addableAgents={status === "running" ? addableAgents : []}
                onEnable={enableAgent}
                enabling={addingAgent}
                sessionUrl={sessionUrl}
                authedAt={props.authedAt}
                updateAvailable={updateAvailable}
                onConfirm={setConfirm}
                onPairCodex={openPairing}
                onSignin={(agentId, mode) => setWiz(`${mode}:${agentId}`)}
                optionalSignin={claudeOffer}
                backgroundTasks={backgroundTasksLabel(live)}
              />
            </CardContent>
          </Card>

          {/* Agentic behavior lives in CONTROL, not Settings: it is about what the agents DO, which is
              what this tab is for. ONE row with two switches behind it — two because the halves differ
              (holding a stop costs nothing; waking an idle pod starts a turn), one row because this is an
              infrequent, consequential choice that must not read as two everyday toggles.
              The DESCRIPTION names BOTH states so they are legible WITHOUT opening the dialog: this
              mechanism fails silently, and a switch reading "on" proves nothing.
              Both editions — a self-host pod runs an agent too, so this is not gated on !oss. */}
          <Card className="gap-1 border-0 bg-transparent py-0 shadow-none">
            <CardContent className="px-0">
              <SettingRow label="Agentic behavior" desc={describeAgenticBehavior(agentic)}>
                <AgenticBehaviorDialog
                  value={agentic}
                  disabled={pending || updating}
                  onSave={async (next) => {
                    setAgentic(next);
                    act(() => setPodAgenticBehavior(slug, next), "update agentic behavior");
                  }}
                />
              </SettingRow>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="settings" className="min-h-[20rem] space-y-4">
          <Card className="gap-1 border-0 bg-transparent py-0 shadow-none">
            <CardContent className="px-0">
          {/* The Software/Update row moved to the Admin tab, above Pod health — velsa,
              2026-09-06. Updating is an operational act like Suspend and Delete, and it
              belongs beside the health surface that tells you whether to do it. */}
          {/* Suspend/Resume moved to the Admin tab (above Delete) — velsa, 2026-08-31. */}
          {/* Say WHY everything is dead. A settings pane full of disabled controls
              with no explanation reads as a broken page, not as a busy pod. */}
          {updating && (
            <p className="rounded-lg border border-warning/35 bg-warning/10 px-3 py-2 text-[12.5px] text-warning">
              {transientKind === "resizing" ? "Resizing" : "Updating"} this pod — settings are
              read-only until it finishes.
            </p>
          )}
          <SettingRow
            label={oss ? "Resources" : "Size"}
            desc={
              oss
                ? `${podCpus != null ? `${podCpus} vCPU` : "CPU: no limit"} · ${
                    podMemoryMb != null
                      ? `${(podMemoryMb / 1024).toFixed(podMemoryMb % 1024 ? 1 : 0)} GB RAM`
                      : "RAM: no limit"
                  }`
                : <>
                    {`${POD_TIERS[size].label}: ${POD_TIERS[size].cpus} vCPU · ${POD_TIERS[size].memoryGb} GB RAM · ${diskGb} GB disk${diskBelowTier ? ` (resize for ${POD_TIERS[size].diskGb} GB)` : ""}`}
                    <span className="block">Bigger pods run heavier apps and build faster. Changing the size restarts the pod.</span>
                  </>
            }
          >
            <div className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
              <Button
                pending={transientKind === "resizing" && updating} pendingLabel="Resizing…"
                variant="outline"
                size="sm"
                disabled={
                  pending || onboarding || updating || (status !== "running" && status !== "suspended")
                }
                onClick={() => {
                  setResizeTo(size);
                  setResizeCpus(podCpus);
                  setResizeMemoryMb(podMemoryMb);
                  setResizeOpen(true);
                }}
              >
                Change
              </Button>
              {/* Progress belongs HERE, not under Software: a resize showed nothing
                  at all, so the pod read "Running" for the minutes it was down. */}
              {updating && transientKind === "resizing" && (
                <span className="text-[12px] tabular-nums text-muted-foreground">
                  {updateStage ?? "starting"} · {updateElapsed}s
                </span>
              )}
            </div>
          </SettingRow>

          {previewUrl && (
            <SettingRow
              label="Preview access"
              desc={
                <>
                  {previewPublic
                    ? "Who can open your app's web address: anyone who has it."
                    : "Who can open your app's web address: only you. Make it public to share it."}
                  {attachedDomain && previewPublic && (
                    <span className="block" data-testid="preview-locked">Locked while {attachedDomain} is attached.</span>
                  )}
                </>
              }
            >
              <Button
                variant="outline"
                size="sm"
                disabled={pending || updating || (!!attachedDomain && previewPublic)}
                onClick={() => {
                  setPreviewPub((v) => !v);
                  act(() => setPodPreviewPublic(slug, !previewPublic), "update preview");
                }}
              >
                {previewPublic ? "Make private" : "Make public"}
              </Button>
            </SettingRow>
          )}

          {/* Custom domain (add-custom-domains) — directly under Preview: podway URL, then your own
              domain. Cloud-only; the row self-hides on self-host. */}
          <CustomDomainRow slug={slug} oss={oss} provisioned={customDomainsAvailable} />

          {/* App watch (app pods only): Podway checks the app every 5 min, restarts it if it is down, emails
              the owner, and wakes the agent to find the cause (control-plane/src/app-watch.ts). */}
          {props.appWatch !== undefined && (
            <SettingRow
              label="Watch app"
              desc={
                appWatch
                  ? "Podway checks your app every 5 minutes. If it is down, Podway restarts it, emails you and wakes your AI admin."
                  : "Off. Nobody checks your app. You find out it is down when you open it."
              }
            >
              <Switch
                checked={appWatch}
                disabled={pending}
                aria-label="Watch app"
                onCheckedChange={(on) => {
                  setAppWatchState(on);
                  act(() => setPodAppWatch(slug, on), "update app watch");
                }}
              />
            </SettingRow>
          )}

          {/* Automatic app updates (app pods only): once a week at night Podway applies a SAFE app
              version with snapshot + auto-rollback (control-plane/src/app-auto-update.ts). */}
          {props.appAutoUpdate !== undefined && (
            <SettingRow
              label="Automatic app updates"
              desc="Once a week, at night, Podway installs a new version of your app if it is marked safe. It takes a snapshot first and goes back if the app does not start."
            >
              <Switch
                checked={appAutoUpdate}
                disabled={pending}
                aria-label="Automatic app updates"
                onCheckedChange={(on) => {
                  setAppAutoUpdateState(on);
                  act(() => setPodAppAutoUpdate(slug, on), "update automatic app updates");
                }}
              />
            </SettingRow>
          )}

          {/* "Made with Podway" badge on the public site (gateway injection). Default by plan — on for a
              free pod, off for a paid one; the gateway caches it a minute. Cloud only. */}
          {props.badge !== undefined && (
            <SettingRow
              label="Made with Podway badge"
              desc="Shows a small badge on your public site. Visitors can hide it. Changes apply within a minute."
            >
              <Switch
                checked={badge}
                disabled={pending}
                aria-label="Made with Podway badge"
                onCheckedChange={(on) => {
                  setBadgeState(on);
                  act(() => setPodBadge(slug, on), "update the badge");
                }}
              />
            </SettingRow>
          )}

          {/* Config now syncs AUTOMATICALLY: the reconcile sweep detects when this running pod has
              drifted from the env's current .claude/skills/settings layer and re-applies it in place,
              no button and no restart (control-plane reconcileConfigDrift). So there is no manual
              "Sync config" control here anymore. */}

          {/* The relay row lived here and has been REMOVED (owner call, 2026-09-07). The relay is
              ONE account-level capability shared by every pod — the settings page says so in its own
              comment — so a per-pod row implied per-pod relays, and the usage figures it showed were
              account-wide totals rendered against a single pod. It lives in Dashboard Settings only.
              components/relay-status.tsx is still used there. */}

          <GithubConnect slug={slug} />

          {/* Rarely needed (pod Settings copy pass, 2026-11-26): the same "Advanced · rarely needed"
              heading the account Settings uses, so an owner can skip these. Own wrapper so the first
              row's first:border-t-0 still applies. Renders only when one of its rows does (OSS without
              Claude has none). */}
          {(!oss || (hasClaudeAgent && status === "running")) && (
            <div className="pt-4">
              <div className="mb-1 text-[11px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                Advanced · rarely needed
              </div>
              <div>
          {/* Fleet-updates (C): exclude a pod from the bulk "update idle pods" button. Cloud-only —
              self-host updates are a host-level compose pull, not a per-pod action. A pod running a
              service (always-on) is the shape you'd exclude, so it restarts only when YOU choose. */}
          {!oss && (
            <SettingRow
              label="Include in pod updates"
              desc="When on, this pod gets Podway updates with your other pods, only while it is idle. Turn it off for a pod that must never restart unless you say so."
            >
              <Switch
                checked={autoUpdate !== "off"}
                disabled={pending || updating}
                aria-label="Include in pod updates"
                onCheckedChange={(on) => {
                  const next = on ? "inherit" : "off";
                  setAutoUpdateState(next);
                  act(() => setPodAutoUpdate(slug, on), "update auto-update");
                }}
              />
            </SettingRow>
          )}

          {/* Claude Code's own settings (attribution, question/permission timeouts, notifications) — only
              when Claude runs here and the pod is up (the editor reads/writes ~/.claude in the pod). */}
          {hasClaudeAgent && status === "running" && (
            <SettingRow
              label="Claude settings"
              desc="How Claude signs its work and what it does while you are away."
            >
              <ClaudeSettingsDialog slug={slug} />
            </SettingRow>
          )}
              </div>
            </div>
          )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="secrets" className="min-h-[20rem]">
          <Card className="border-0 bg-transparent py-0 shadow-none">
            <CardContent className="px-0">
              <SecretsPanel
                slug={slug}
                appRestart={
                  appPod
                    ? { run: restartApp, busy: restartingApp, done: appRestarted, disabled: pending || updating || status !== "running" }
                    : undefined
                }
              />
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="insights" className="min-h-[20rem]">
          <Tabs defaultValue={initialInsightsView}>
            {/* Sub-tabs so Insights shows ONE view at a time — the stacked layout ran too long. */}
            <TabsList variant="line" className="mb-4 justify-start gap-5">
              <TabsTrigger value="metrics" className="flex-none px-0">Metrics</TabsTrigger>
              <TabsTrigger value="activity" className="flex-none px-0">Activity</TabsTrigger>
              <TabsTrigger value="details" className="flex-none px-0">Details</TabsTrigger>
              <TabsTrigger value="reports" className="flex-none px-0">Reports</TabsTrigger>
            </TabsList>

            <TabsContent value="reports">
              <PodReportsList slug={slug} />
            </TabsContent>

            <TabsContent value="metrics">
          <Card className="gap-1 border-0 bg-transparent py-0 shadow-none">
            <CardContent className="px-0">
              <PodStats slug={slug} oss={oss} cpus={podCpus} memoryMb={podMemoryMb} />
              {/* A SINCE-LAUNCH lifecycle view — deliberately a different span from
                  the windowed charts above, so it's labeled and divided off rather
                  than stacked flush (which read as one continuous 24h timeline). */}
              {usage && (
                <div className="mt-3 flex flex-col gap-2 border-t border-border/60 pt-3">
                  <div className="flex items-baseline justify-between">
                    <span className="text-[12px] font-medium text-muted-foreground">
                      Running history
                    </span>
                    <span className="text-[10.5px] text-muted-foreground/60">since launch</span>
                  </div>
                  <LifecycleTimeline
                    intervals={usage.intervals}
                    suspends={usage.suspends}
                    crashes={crashes}
                    maintenance={maintenance}
                  />
                </div>
              )}
            </CardContent>
          </Card>
            </TabsContent>

            <TabsContent value="activity">
          <ActivityTab slug={slug} initialEvents={activityEvents} running={status === "running"} />
            </TabsContent>

            <TabsContent value="details">
          <Card className="gap-1 border-0 bg-transparent py-0 shadow-none">
            <CardContent className="px-0">
          {[
            ["Slug", <span key="s" className="font-mono text-[12.5px]">{slug}</span>],
            ["Environment", environmentName],
            ["Created", ago(createdAt)],
          ].map(([label, value]) => (
            <div
              key={label as string}
              className="flex items-center justify-between gap-4 border-t border-border/60 py-3.5 text-sm first:border-t-0"
            >
              <span className="font-medium">{label}</span>
              <span className="min-w-0 truncate text-right text-muted-foreground">{value}</span>
            </div>
          ))}
          <div className="flex items-center justify-between gap-4 border-t border-border/60 py-3.5 text-sm">
            <span className="font-medium">Walkthrough</span>
            <button
              type="button"
              onClick={() => {
                setWalkthroughDone(false);
                setWalkthroughReplay(true);
              }}
              className="text-[var(--link-accent)] hover:underline"
            >
              Replay walkthrough
            </button>
          </div>
          {skills.length > 0 && (
            <div className="flex items-start justify-between gap-4 border-t border-border/60 py-3.5 text-sm">
              <span className="shrink-0 font-medium">Skills</span>
              <div className="flex flex-wrap justify-end gap-1.5">
                {skills.map((s) => (
                  <Badge key={s} variant="secondary" className="font-normal">{s}</Badge>
                ))}
              </div>
            </div>
          )}
          {rules.length > 0 && (
            <div className="flex items-start justify-between gap-4 border-t border-border/60 py-3.5 text-sm">
              <span className="shrink-0 font-medium">Rules</span>
              <div className="flex flex-wrap justify-end gap-1.5">
                {rules.map((r) => (
                  <Badge key={r} variant="secondary" className="font-normal">{r}</Badge>
                ))}
              </div>
            </div>
          )}
            </CardContent>
          </Card>
            </TabsContent>
          </Tabs>
        </TabsContent>

        <TabsContent value="admin" className="min-h-[20rem]">
          <Card className="gap-1 border-0 bg-transparent py-0 shadow-none">
            <CardContent className="px-0">
            <SettingRow
              label="Software"
              /* Say WHAT the update contains, not just that one exists — the owner
                 shouldn't have to open a dialog to find out whether it's worth a
                 restart. Falls back to the generic line when no notes were recorded. */
              desc={
                updateAvailable
                  ? oss && !updateInfo
                    ? ossReleaseVersion
                      ? // Self-host WITH a published release for the target: name the version + what's new.
                        `Update available · v${ossReleaseVersion.replace(/^v/i, "")} — ${
                          ossReleaseSummary?.trim() || "your files, plan and sign-in are kept"
                        }`
                      : // No published release names the target — the honest fallback is the from→to digests.
                        `New pod-base available · ${imageDigest ? shortDigest(imageDigest) : "?"} → ${
                          newImageDigest ? shortDigest(newImageDigest) : "latest"
                        } — your files, plan and sign-in are kept`
                    : // Cloud: version FROM → TO, then one short sentence of what's new (owner request,
                      // 2026-08-31). No digests, no "kept" tail — the Update modal carries the detail.
                      `Update available · ${
                        imageVersionName(updateInfo?.current?.version ?? currentVersion) ?? "current build"
                      } → ${imageVersionName(updateInfo?.target?.version) ?? "latest"} — ${updateHeadline(
                        updateInfo?.target?.summary,
                        updateInfo?.target?.notes,
                      )}`
                  : imageVersionName(currentVersion)
                    ? `Up to date · ${imageVersionName(currentVersion)}`
                    : imageDigest
                      ? "Up to date"
                      : "Version unknown"
              }
            >
              {updateAvailable ? (
                <div className="flex flex-col items-end gap-1">
                {/* No ⓘ beside Update (owner request, 2026-08-31): the row says version → version +
                    one line, and the Update modal carries the changelog + the session-interrupt
                    warning + confirm. */}
                {updateInfo ? (
                  <UpdateAction
                    info={updateInfo}
                    busy={pending || updating}
                    updating={updating}
                    onConfirm={runUpdate}
                    holdWarning={updateHold ? updateHoldWarning(updateHold) : null}
                  />
                ) : (
                  <Button
                    pending={updating} pendingLabel="Updating…"
                    variant="outline"
                    size="sm"
                    className="border-warning/40 text-warning hover:bg-warning/10 hover:text-warning"
                    disabled={pending || updating}
                    onClick={() =>
                      // No manifest row for this image (built before the manifest, or
                      // not recorded yet) — there is nothing to show, so fall back to
                      // the plain confirm rather than an empty dialog.
                      setConfirm({
                        title: "Update this pod?",
                        message: (
                          <>
                            {oss && (imageDigest || newImageDigest) && (
                              <span className="mb-2 block font-mono text-[12px] text-muted-foreground">
                                {imageDigest ? shortDigest(imageDigest) : "?"} →{" "}
                                {newImageDigest ? shortDigest(newImageDigest) : "latest"}
                              </span>
                            )}
                            Your files, your agent&rsquo;s plan and your sign-in are{" "}
                            <strong>kept</strong>. The pod hands its state off and restarts — the
                            current chat ends and your agent resumes. Usually 2–3 minutes.
                          </>
                        ),
                        warning: updateWarning,
                        confirmLabel: "Update and restart",
                        run: runUpdate,
                      })
                    }
                  >
                    Update
                  </Button>
                )}
                {updating && (
                  <span className="text-[12px] tabular-nums text-muted-foreground">
                    {updateStage ?? "starting"} · {updateElapsed}s
                  </span>
                )}
                </div>
              ) : (
                <span className="text-[12.5px] text-muted-foreground">—</span>
              )}
            </SettingRow>
              {/* The full check list lives here, not on the happy path — same rule
                  as the terminal: routine use never meets the machinery. */}
              {/* border-T, like every SettingRow — dividers come from the row BELOW, with
                  first:border-t-0 on the first. This block used border-B, which was invisible while it
                  was first in the tab and made a DOUBLE line with the Terminal row under it. Now that
                  Software sits above, the missing top border showed up as no divider at all
                  (owner, 2026-09-06). */}
              <div className="border-t border-border/60 py-3.5">
                <div className="mb-2 text-sm font-medium">Pod health</div>
                <HealthPanel
                  slug={slug}
                  running={status === "running"}
                  onConfirm={setConfirm}
                  agentLabel={isCodex ? "Codex" : "Claude"}
                  agentConnected={!!sessionUrl || !!live?.agents?.some((a) => a.authed)}
                />
              </div>
              {appPod && (
                <SettingRow
                  label="Restart app"
                  desc={
                    appRestarted
                      ? "App restarted. Give it a minute to come back."
                      : "For a hung app: restarts it inside the pod. The pod keeps running and your data is kept."
                  }
                >
                  <Button
                    pending={restartingApp}
                    pendingLabel="Restarting…"
                    variant="outline"
                    size="sm"
                    disabled={pending || updating || restartingApp || status !== "running"}
                    onClick={restartApp}
                  >
                    Restart app
                  </Button>
                </SettingRow>
              )}
              <SettingRow label="Terminal" desc="Raw web terminal — the backup / power surface">
                <Button asChild variant="outline" size="sm">
                  <a href={`/pods/${slug}`} target="_blank" rel="noopener">
                    Open <ArrowUpRight />
                  </a>
                </Button>
              </SettingRow>
              <SettingRow
                label="Suspend"
                desc={
                  status === "suspended"
                    ? "Suspended — click Resume to start it again"
                    : "Running 24/7 — suspend to free compute for another pod"
                }
              >
                {status === "suspended" ? (
                  <Button
                    pending={lifecycleBusy === "resume"} pendingLabel="Resuming…"
                    variant="outline"
                    size="sm"
                    className="border-success/40 text-success hover:bg-success/10 hover:text-success"
                    disabled={pending || updating || lifecycleBusy !== null}
                    onClick={() => {
                      track("pod_resumed", { pod_id: slug, environment: environmentName });
                      setActionError(null);
                      setLifecycleBusy("resume");
                      void wakePod(slug).then((r) => {
                        if (r && "error" in r && r.error) {
                          setLifecycleBusy(null);
                          setActionError(`Couldn't resume: ${r.error}`);
                        } else {
                          router.refresh();
                        }
                      });
                    }}
                  >
                    Resume
                  </Button>
                ) : (
                  <Button
                    pending={lifecycleBusy === "suspend"} pendingLabel="Suspending…"
                    variant="outline"
                    size="sm"
                    /* Plain outline, no warning tint (owner, 2026-09-06). Suspending is routine and
                       reversible — you resume from the same row — so tinting it amber put it in the
                       same visual class as "something needs your attention", which is what the tab
                       dots now mean. The confirm dialog still carries the session-interrupt warning,
                       which is where that weight belongs. */
                    disabled={pending || updating || lifecycleBusy !== null || status !== "running" || onboarding}
                    onClick={() =>
                      setConfirm({
                        title: "Suspend this pod?",
                        message: `Pauses the pod to free compute; your files and data are kept.${suspendDropsMachine ? " After 3 days, programs installed outside your home folder are removed." : ""}`,
                        warning: "All running tasks will be interrupted.",
                        confirmLabel: "Suspend",
                        run: () => {
                          track("pod_suspended", { pod_id: slug, environment: environmentName });
                          setActionError(null);
                          setLifecycleBusy("suspend");
                          void sleepPod(slug).then((r) => {
                            if (r && "error" in r && r.error) {
                              setLifecycleBusy(null);
                              setActionError(`Couldn't suspend: ${r.error}`);
                            } else {
                              router.refresh();
                            }
                          });
                        },
                      })
                    }
                  >
                    Suspend
                  </Button>
                )}
              </SettingRow>
              <SettingRow label="Delete this pod" desc="Machine, volume, and login — gone for good">
            <Button
              pending={removing} pendingLabel="Deleting…"
              variant="outline"
              size="sm"
              className="border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
              disabled={pending || removing || updating}
              onClick={askDelete}
            >
              Delete
            </Button>
          </SettingRow>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
      </div>
      )}



      {confirmDialog}
      {deleteDialog}
      {restartDialog}

      <AlertDialog open={resizeOpen} onOpenChange={setResizeOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Resize pod</AlertDialogTitle>
            <AlertDialogDescription>
              {oss
                ? "Change CPU and memory live — no restart. Returning to “No limit” isn’t offered here (it would recreate the pod and lose its data)."
                : "Applying a new size restarts the pod (a minute or two) — your work and login are kept. CPU and RAM change to the tier; disk can only grow."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {oss ? (
            <HostResourceChooser
              capacity={hostCapacity}
              cpus={resizeCpus}
              memoryMb={resizeMemoryMb}
              onCpus={setResizeCpus}
              onMemoryMb={setResizeMemoryMb}
            />
          ) : (
            <SizePicker
              value={resizeTo}
              onChange={setResizeTo}
              note={(s) =>
                [
                  s === size ? (freePod ? "Current · free" : "Current") : null,
                  POD_TIERS[s].diskGb < diskGb
                    ? `keeps ${diskGb} GB disk`
                    : s === size && diskGb < POD_TIERS[s].diskGb
                      ? `disk ${diskGb} → ${POD_TIERS[s].diskGb} GB`
                      : null,
                ]
                  .filter(Boolean)
                  .join(" · ") || null
              }
            />
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            {oss ? (
              <AlertDialogAction
                disabled={resizeCpus === podCpus && resizeMemoryMb === podMemoryMb}
                onClick={() => {
                  setResizeOpen(false);
                  if (resizeCpus === podCpus && resizeMemoryMb === podMemoryMb) return;
                  setActionError(null);
                  // Live: applies via docker update (no restart). Refresh so the new limits +
                  // stats reflect immediately; the control plane refuses removing a limit.
                  void resizePodLive(slug, { cpus: resizeCpus, memoryMb: resizeMemoryMb }).then((r) => {
                    if (r?.error) setActionError(`Couldn’t resize: ${r.error}`);
                    else router.refresh();
                  });
                }}
              >
                Apply
              </AlertDialogAction>
            ) : (
              <AlertDialogAction
                disabled={resizeTo === size && !diskBelowTier}
                onClick={() => {
                  setResizeOpen(false);
                  if (resizeTo === size && !diskBelowTier) return;
                  // Same shape as runUpdate: mark it in-flight locally so the state and
                  // progress render immediately, and do NOT wrap it in a transition —
                  // the action returns as soon as the pod is marked, and progress
                  // arrives via the poll. Wrapping it (which is what `act` does) is why
                  // a resize used to show nothing at all until it had finished.
                  setUpdating(true);
                  setUpdateStage("stopping");
                  setMaintenanceKind("resize");
                  setUpdateStartedAt(Date.now());
                  setActionError(null);
                  void resizePod(slug, resizeTo).then((r) => {
                    if (r?.error) {
                      setUpdating(false);
                      setActionError(`Couldn't resize: ${r.error}`);
                    }
                  });
                }}
              >
                {resizeTo !== size
                  ? `Resize to ${POD_TIERS[resizeTo].label}`
                  : diskBelowTier
                    ? `Grow disk to ${POD_TIERS[size].diskGb} GB`
                    : "No change"}
              </AlertDialogAction>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* First arrival at ready: a once-per-pod coach-mark tour of how to connect.
          Marked seen on show (effect above); Done just closes it. */}
      {showWalkthrough && (
        <ConnectWalkthrough
          agents={agentsOnPod}
          onDone={() => {
            setWalkthroughDone(true);
            setWalkthroughReplay(false);
          }}
        />
      )}

      {/* Deep-link post-create walkthrough (deeplink-onboarding): exactly two cards, in place of
          the coach-mark tour above, for a pod's first arrival from a `/start` link. */}
      {showDeeplinkWalkthrough && previewUrl && (
        <DeeplinkWalkthrough
          appTitle={envTitle ?? environmentName}
          onDone={dismissDeeplinkWalkthrough}
        />
      )}
    </div>
  );
}

