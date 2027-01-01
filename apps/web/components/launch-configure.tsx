"use client";

import { CARDS_PAUSED_SHORT, FREE_POD_REFUSALS, FREE_POD_TAKEN, FREE_POD_TAKEN_CARDS_PAUSED, type CardsPausedState } from "@/lib/pod-copy";
import { useEffect, useRef, useState, useTransition } from "react";
import { track } from "@/lib/track";
import { claimAutoCreate } from "@/lib/autostart";
import { remoteSigninFlag } from "@/lib/remote-signin-flag";
import { isCoarsePointer, keyboardPrimed } from "@/lib/keyboard-handoff";
import { useRouter } from "next/navigation";
import { launchPod } from "@/lib/actions";
import WizardProgress from "@/components/wizard-progress";
import { AgentLogo } from "@/components/agent-logo";
import ProvisionStages from "@/components/provision-stages";
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { SecretInput } from "@/components/ui/secret-input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { BoxInfo } from "@/lib/boxes";
import SizePicker from "@/components/size-picker";
import HostResourceChooser, { type HostCapacity } from "@/components/host-resource-chooser";
import { openSupportChat } from "@/lib/support-chat";
import { PublicRepoField } from "@/components/public-repo-field";
import { GithubRepoField } from "@/components/github-repo-field";
import AddCardButton from "@/components/add-card-dialog";
import TellMeWhenCardsWork from "@/components/cards-paused";
import { CARDED_RAM_GB, DEFAULT_POD_SIZE, POD_SIZES, POD_TIERS, maxSize, sizeAtLeast, type PodSize } from "@podway/shared/tiers";
import { CARD_FOR_FREE_POD, CARD_FOR_FREE_POD_NOTE, FREE_POD_LABEL } from "@/lib/pricing-catalog";
import type { DeclaredSecret } from "@/lib/environments";
import type { EnvPair } from "@/lib/env-paste";
import { sendGaEvent } from "@/lib/ga-events";

/** sessionStorage: the last free-pod refusal this tab saw. */
const REFUSED_KEY = "podway:free-pod-refused";
const KEY_RE = /^[A-Z][A-Z0-9_]*$/;

// SHELVED: api-key auth mode works headless but the interactive TUI won't run cleanly on
// a key (it refuses inference — "Not logged in") and Remote Control is subscription-only,
// so an api-key pod is broken/degraded. The whole plumbing stays (schema→boot→greeter);
// only the launch UI is hidden until the TUI-on-key path is fixed. Flip to re-enable.
const SHOW_API_KEY_MODE = false;

/**
 * The "Name it" screen (create-wizard-v1): one screen with the name, the inputs this env needs (a GitHub
 * repo or public link, required secrets), and "Create my pod". Size and agents sit under a closed "More
 * options". Create runs the launch action and hands off to the pod's durable setup page — the
 * post-create phases (creating → login → agent → ready) are DB-derived there and
 * untouched by this file. Pods run 24/7 (2026-07-20 sleep-kill pivot) — no lifecycle
 * choice; suspend is an explicit verb on the running pod.
 *
 * The draft (fields) is mirrored to sessionStorage so a refresh — or the sign-in round trip of a
 * signed-out visitor — keeps every choice, and is cleared once a pod is created.
 */

const AGENT_LABELS: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex" };

type Draft = {
  name: string;
  size: PodSize;
  /** Self-host explicit sizing (self-host-pod-sizing): CPU cores + memory (MB), null ⇒ unlimited. */
  cpus: number | null;
  memoryMb: number | null;
  values: Record<string, string>;
  /** Extra keys added by pasting a .env (beyond the env's declared secrets). */
  extraKeys: string[];
  githubRepo: string | null;
  agent: string;
  providers: string[];
  /** Persist the auth-mode choice, never the key value (a plaintext key must not sit
   * in sessionStorage). */
  agentAuth: "subscription" | "api-key";
};

export default function LaunchConfigure({
  env,
  secrets,
  byoRepo = false,
  publicRepo = false,
  agentIds = [],
  enabled,
  initialStep,
  ram,
  oss = false,
  capacity = null,
  initialName,
  initialSize,
  deeplink = false,
  refSource,
  agreementId,
  billingEnabled = false,
  creditCents = 0,
  hasCard = false,
  cardsPaused = null,
  freePodTaken = false,
  signInHref,
  autoCreate = false,
  freeRamGb = 0,
  cardRequired = false,
  freeOffer,
  minSize,
  sizeNote,
  appName,
  agentChip,
  nextSteps,
  boxes,
}: {
  env: string;
  /** The env's minimum pod size — the picker floors to it (an app + DB needs more than a workspace). */
  minSize?: PodSize;
  /** The env's one-line size hint (manifest `sizeNote`), shown under the size picker. */
  sizeNote?: string;
  /** For a `kind: app` env, the app's display title — the launch stages show "Deploying <app>". */
  appName?: string;
  secrets: DeclaredSecret[];
  byoRepo?: boolean;
  /** Any public GitHub project by link (public-project): the GitHub step asks for a link instead. */
  publicRepo?: boolean;
  /** Agent CLI ids the env declares (multi-agent-plan.md slice 3). The picker shows
   * only when the env offers more than one; a single-agent env stays chromeless. */
  agentIds?: string[];
  enabled: boolean;
  /** Optional starting step from `?step=` — a bookmark/share lands right; the
   * sessionStorage draft (if any) still wins so a reload resumes exactly. */
  initialStep?: string;
  /** The account's RAM budget (GB), so a launch that won't fit is blocked here rather than
   * failing on submit. `unlimited` (admins) skips the gate. */
  ram: { used: number; cap: number; unlimited: boolean };
  /** Self-host (self-host-pod-sizing): swap the cloud tier cards for a real-host resource
   * chooser. `capacity` is the Docker host's CPU/RAM + what running pods reserved (null if
   * docker was unreachable). Both default off ⇒ cloud tier picker, unchanged. */
  oss?: boolean;
  capacity?: HostCapacity | null;
  /** Deep-link create (deeplink-onboarding): a fresh, pre-generated pod name to open the Basics
   * step with — only applied when there's no resumable draft, so it never clobbers a user's own
   * edit on refresh. Create still requires an explicit click either way. */
  initialName?: string;
  /** Deep-link create: a size to open the Size picker on (a pricing card / campaign link picks the
   * tier). Floored to the env's `minSize` so an app can't start below its supported tier. Only the
   * pre-draft default — a resumable draft still wins, same as `initialName`. */
  initialSize?: PodSize;
  /** Deep-link create: marks this launch as coming from `/start`, so the post-create hand-off
   * shows the 2-card walkthrough (Card A live app, Card B steer from Claude) instead of the
   * default coach-mark tour. */
  deeplink?: boolean;
  /** Attribution source active for this launch (deeplink-onboarding) — copied onto the created
   * pod by launchPod. Plumbing only; never shown as a form field. */
  refSource?: string;
  /** The landing agreement the visitor signed (landing-agreement spec); passed to launchPod. */
  agreementId?: string;
  /** Cloud cost-at-create (billing-ux): whether Stripe billing is configured, the owner's current
   * credit balance (cents), and whether a card is on file — used by the Review step's cost card to
   * show what's charged now. All default to the "off/none" state (OSS + billing-off safe). */
  billingEnabled?: boolean;
  creditCents?: number;
  hasCard?: boolean;
  /** Nobody can save a card now (lib/pod-copy.ts CARDS_PAUSED): say so instead of offering "Add card". */
  cardsPaused?: CardsPausedState | null;
  /** No card, no credit, and the one free pod already exists (account-limits freePodTaken). */
  freePodTaken?: boolean;
  /** Anonymous visitor (public /start): the wizard works, and Create goes HERE (sign-in) instead of
   * launching. The sessionStorage draft brings their choices back after OAuth (landing-funnel-fixes). */
  signInHref?: string;
  /** Signed in after a deep-link "Sign in and create" (`go=1`): send the saved draft once, no second tap. */
  autoCreate?: boolean;
  /** The no-card free RAM budget (GB): a pod that keeps a no-card account within it is free during early access
   * (billing never charges it — control-plane dunning.ts). */
  freeRamGb?: number;
  /** A claimed free-pod offer (selfh.st insider, partner): one pod up to `ramGb` is free, card or not. */
  freeOffer?: { ramGb: number; label: string };
  /** No-card account created after the card cutoff (shared/tiers.ts freePodNeedsCard): it runs nothing
   * until it adds a card, and its free pod is free once the card is on file. */
  cardRequired?: boolean;
  /** Public /start app page: one chip for the agent choice ("AI admin") instead of the agent names. */
  agentChip?: string;
  /** Public /start app page: what happens after Create, shown under the button. */
  nextSteps?: React.ReactNode;
  /** Admins only, and only with a second box (multi-box-us): a Box pick under More options. Unset ⇒ placement. */
  boxes?: BoxInfo[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  // A refused free pod: kept for this tab, so the next app does not offer "Create my free pod" again (one person
  // pressed it 8 times on 4 apps, 2026-12-23). "Try again" clears it, e.g. after support helped.
  const refused = error !== null && FREE_POD_REFUSALS.includes(error);
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(REFUSED_KEY);
      if (freeMode && !signInHref && saved && FREE_POD_REFUSALS.includes(saved)) setError(saved);
    } catch {
      /* no storage: the button shows, and the server refuses again */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const rememberRefusal = (message: string | null) => {
    try {
      if (message) sessionStorage.setItem(REFUSED_KEY, message);
      else sessionStorage.removeItem(REFUSED_KEY);
    } catch {
      /* best-effort */
    }
  };
  const [name, setName] = useState(initialName ?? "");
  const nameRef = useRef<HTMLInputElement>(null);
  const didAutofocus = useRef(false);
  // Floor the starting size to the env's minimum (an app + DB stack won't run on the global default).
  // An env that declares a minSize (every `kind: app`) has been sized to that tier — it's the RIGHT
  // default, not a floor under the generic Medium. Defaulting apps to their minSize right-sizes them
  // (Uptime Kuma → Mini, not Medium); the user can still bump up. Non-app envs default to Medium.
  // A deep-linked size (pricing card) opens the picker there, floored to the env's minSize; otherwise
  // the env's minSize (right-sizes an app) or the generic default.
  // No-card account on cloud billing = the free path (create-wizard-v1): it never sees a price unless it
  // picks a size the free allowance doesn't cover. Its default size is the biggest one that IS free.
  const freeMode = !oss && billingEnabled && !hasCard && creditCents <= 0 && !freePodTaken;
  const freeBudgetGb = Math.max(freeRamGb, freeOffer?.ramGb ?? 0);
  // Any account whose free pod slot is unused (a carded or credited one keeps a free pod too — freeRamGb)
  // opens on the biggest FREE size, not Medium: a free user saw two warnings on "Your own project" (podway
  // ops, 2026-11-23). Same "fits the free budget" rule as the freePod label below.
  const freeDefault = !oss && billingEnabled && !freePodTaken
    ? [...POD_SIZES].reverse().find((s) => POD_TIERS[s].memoryGb <= freeBudgetGb - ram.used && (!minSize || sizeAtLeast(s, minSize)))
    : undefined;
  const [size, setSize] = useState<PodSize>(
    initialSize ? (minSize ? maxSize(initialSize, minSize) : initialSize) : (freeDefault ?? minSize ?? DEFAULT_POD_SIZE),
  );
  // Self-host resource limits (self-host-pod-sizing); null ⇒ unlimited, the OSS default.
  const [cpus, setCpus] = useState<number | null>(null);
  const [memoryMb, setMemoryMb] = useState<number | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [extraKeys, setExtraKeys] = useState<string[]>([]);
  const [githubRepo, setGithubRepo] = useState<string | null>(null);
  // The pod's providers (agent CLIs) — multi-select, ≥1. Defaults to the
  // env's first agent so a single-agent env is unchanged.
  // Cloud: no Codex at create (owner, 2026-11-10: its device code lost 2 of 3 new users). Codex is added
  // from the cockpit's Enable Codex wizard. Self-host keeps its full choice.
  const allowed = oss ? agentIds : agentIds.filter((id) => id !== "codex");
  const offered = allowed.length ? allowed : ["claude-code"];
  const [agent, setAgent] = useState<string>(offered[0]);
  const [providers, setProviders] = useState<string[]>([offered[0]]);
  // Auth mode is a per-pod compliance choice (api-key-pod-mode.md): subscription
  // (default) or a BYO API key for unattended/automated pods.
  const [agentAuth, setAgentAuth] = useState<"subscription" | "api-key">("subscription");
  const [agentApiKey, setAgentApiKey] = useState("");
  const [box, setBox] = useState("auto"); // "auto" = placement decides (Radix Select refuses an empty value)
  const toggleProvider = (id: string) =>
    setProviders((prev) => (prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]));

  const hasSecrets = secrets.length > 0;
  // "More options" (size + agents) starts closed; an old `?step=agents` link opens it.
  const [moreOpen, setMoreOpen] = useState(initialStep === "agents");

  const DRAFT_KEY = `podway:launch-draft:${env}`;
  // Focus + select the pod name on open (owner ask, 2026-09-21): it opens with a friendly default
  // ("my gatus"), so selecting it lets the user type over it.
  // Touch: only when the tap that opened this screen primed the keyboard (lib/keyboard-handoff) — a
  // focus outside a gesture shows the ring but no keyboard on iOS, which reads as broken.
  useEffect(() => {
    if (didAutofocus.current) return;
    didAutofocus.current = true;
    if (isCoarsePointer() && !keyboardPrimed()) return;
    nameRef.current?.focus();
    nameRef.current?.select();
  }, []);
  // Restore the draft once, on mount. Done in an effect (not a lazy initializer) so
  // server and first client render agree — sessionStorage doesn't exist on the server.
  const restored = useRef(false);
  // A draft from before sign-in = the visitor already tapped Create (autoCreate only fires then).
  // STATE, not a ref: the auto-create below must run on the render AFTER the draft's fields are applied.
  // As a ref it fired in the same pass as the restore, while `name` still held the default — so the pod
  // lost the name the visitor typed before signing in.
  const [hadDraft, setHadDraft] = useState(false);
  // The draft's fields are applied (or there was none): only then may a pending create-after-card fire.
  const [restoredDraft, setRestoredDraft] = useState(false);
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    let draft: Partial<Draft> | null = null;
    try {
      const raw = sessionStorage.getItem(DRAFT_KEY);
      if (raw) draft = JSON.parse(raw) as Partial<Draft>;
    } catch {
      /* corrupt/absent draft — start clean */
    }
    if (draft) {
      setHadDraft(true);
      if (typeof draft.name === "string") setName(draft.name);
      // An explicit ?size= (a fresh deep link) beats an older draft; the URL drops ?size after the
      // first step, so a reload mid-wizard still restores the draft's size.
      if (draft.size && !initialSize) setSize(minSize ? maxSize(draft.size, minSize) : draft.size);
      if (typeof draft.cpus === "number" || draft.cpus === null) setCpus(draft.cpus ?? null);
      if (typeof draft.memoryMb === "number" || draft.memoryMb === null)
        setMemoryMb(draft.memoryMb ?? null);
      if (draft.values) setValues(draft.values);
      if (Array.isArray(draft.extraKeys)) setExtraKeys(draft.extraKeys);
      if (typeof draft.githubRepo === "string" || draft.githubRepo === null)
        setGithubRepo(draft.githubRepo ?? null);
      if (draft.agent && offered.includes(draft.agent)) setAgent(draft.agent);
      if (Array.isArray(draft.providers) && draft.providers.length) setProviders(draft.providers.filter((p) => offered.includes(p)));
      if (draft.agentAuth) setAgentAuth(draft.agentAuth);
    }
    setRestoredDraft(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist the draft on every change — but only after the initial restore, so we never
  // clobber a saved draft with the default state during the first render.
  useEffect(() => {
    if (!restored.current) return;
    try {
      const draft: Draft = { name, size, cpus, memoryMb, values, extraKeys, githubRepo, agent, providers, agentAuth };
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    } catch {
      /* storage full/blocked — durability is best-effort */
    }
  }, [DRAFT_KEY, name, size, cpus, memoryMb, values, extraKeys, githubRepo, agent, providers, agentAuth]);

  // Pasting a `.env` blob into any secret field fills the declared keys and turns any
  // unknown valid keys into extra variables (rendered below, sent with launch).
  const applyPaste = (pairs: EnvPair[]) => {
    const valid = pairs.filter((p) => KEY_RE.test(p.key));
    if (valid.length === 0) return;
    setValues((vals) => {
      const next = { ...vals };
      for (const { key, value } of valid) next[key] = value;
      return next;
    });
    setExtraKeys((keys) => {
      const declared = new Set(secrets.map((s) => s.key));
      const add = valid
        .map((p) => p.key)
        .filter((k) => !declared.has(k) && !keys.includes(k));
      return add.length ? [...keys, ...add] : keys;
    });
  };

  const requiredFilled = secrets
    .filter((s) => s.required)
    .every((s) => (values[s.key] ?? "").trim().length > 0);
  // A BYO repo is OPTIONAL (owner, 2026-10-24): the outreach link opened BYO, and a Create locked
  // behind "Connect GitHub + pick a repo" lost the visitor in 5 seconds. Without one, ~/work starts
  // empty, the kickoff says how to add a repo later (the pod's Settings → GitHub), and the user can
  // still just start building. A PUBLIC-project env still needs its link — that link IS the project.
  const repoPicked = publicRepo ? Boolean(githubRepo) : true;
  // A name is required — it's how the pod (and the session in the user's Claude app) is
  // identified; an unnamed pod reads as a mistake in the list.
  const nameFilled = name.trim().length > 0;
  // RAM budget: the chosen size must fit the account's free memory (admins skip this).
  const ramCost = POD_TIERS[size].memoryGb;
  const ramFree = ram.cap - ram.used;
  const ramFit = ram.unlimited || ramCost <= ramFree;
  // A no-card account on the free budget can raise it by adding a card (account-limits.ts) — say so
  // at the ceiling instead of a dead end. Only when the carded budget would actually fit this size.
  // ponytail: client reads the DEFAULT carded budget (64); a server-only PODWAY_CARDED_RAM_GB override
  // would not show here — pass it as a prop if prod ever sets one.
  // Free alpha Mini (owner, 2026-10-08): mirrors the dunning rule, so "free" here is never a lie.
  // (A free-pod offer covers one pod up to its size, card or not — control-plane billing.ts freePodId.)
  // ponytail: "fits in free RAM" is stricter than billing's one-free-pod rule (a carded owner whose
  // free slot is unused because they only run big pods sees a price here, then isn't charged).
  const freeBudget = freeBudgetGb;
  const freePod = !oss && billingEnabled && ram.used + ramCost <= freeBudget;
  const needsCard = cardRequired && !hasCard;
  const freeLabel = freeOffer?.label ?? (hasCard ? "Free during early access" : FREE_POD_LABEL);
  const freeSizeLabel = freeDefault ? POD_TIERS[freeDefault].label : null;
  const canRaiseWithCard = billingEnabled && !hasCard && !cardsPaused && ram.cap < CARDED_RAM_GB && ramCost <= CARDED_RAM_GB - ram.used;
  // api-key mode needs a key before launch (there's no /login to fall back on).
  const keyProvided = agentAuth !== "api-key" || agentApiKey.trim().length > 0;
  // The "needs more memory than you have left" line is about pods you already run: a visitor with no account,
  // or an account with nothing running, gets the size's price line instead, not a quota (QA F15).
  const quotaHint = !signInHref && ram.used > 0;
  const launchable = nameFilled && requiredFilled && repoPicked && enabled && ramFit && keyProvided && !freePodTaken;

  // Design A: after "Sign in and create", send the saved draft once by itself (never without a draft —
  // a bare go=1 link must not create a pod; never twice — claimAutoCreate is once per tab).
  useEffect(() => {
    if (!autoCreate || signInHref || !hadDraft || !launchable || pending) return;
    if (!claimAutoCreate(env, sessionStorage)) return;
    track("autostart_started", { env, variant: "A" });
    submit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoCreate, launchable, hadDraft]);
  // Add a card → the pod is created by itself (owner, 2026-12-13): no second tap on Create. Saving the card
  // marks the intent (sessionStorage, so it survives a reload or a redirect back); once the page shows the
  // card on file and the draft can launch, it is sent once. The draft itself already holds name/size/etc.
  const AFTER_CARD_KEY = `podway:create-after-card:${env}`;
  function createAfterCard() {
    try {
      sessionStorage.setItem(AFTER_CARD_KEY, String(Date.now()));
    } catch {
      /* storage blocked — the user taps Create */
    }
  }
  useEffect(() => {
    if (!hasCard || !restoredDraft || !launchable || pending || signInHref) return;
    let at = 0;
    try {
      at = Number(sessionStorage.getItem(AFTER_CARD_KEY) ?? 0);
      if (at) sessionStorage.removeItem(AFTER_CARD_KEY); // once
    } catch {
      return;
    }
    if (!at || Date.now() - at > 30 * 60_000) return; // a stale intent never creates a pod
    track("autostart_started", { env, variant: "after-card" });
    submit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasCard, restoredDraft, launchable]);
  // The card step (owner, 2026-12-13): counts who sees "Add a card to start your free pod", once per view, so the
  // funnel shows how many stop there. signed_in=false is the preview on /start before sign-in.
  const cardStepTracked = useRef(false);
  useEffect(() => {
    if (!freePod || !needsCard || cardStepTracked.current) return;
    cardStepTracked.current = true;
    track("card_step_shown", { environment: env, size, signed_in: !signInHref });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [freePod, needsCard]);
  // The signed-out deep-link form: offered once per page view.
  useEffect(() => {
    if (signInHref && deeplink) track("autostart_offered", { env, ref: refSource ?? null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function submit() {
    setError(null);
    if (signInHref) {
      track("pod_launch_signin_required", { environment: env, size });
      window.location.assign(signInHref); // the draft effect already saved every field
      return;
    }
    track("pod_launch_submitted", {
      environment: env,
      agent,
      size,
      has_custom_name: Boolean(name.trim()),
      has_github_repo: Boolean(githubRepo),
      secret_count: secrets.length,
    });
    start(async () => {
      const cleaned: Record<string, string> = {};
      for (const key of [...secrets.map((s) => s.key), ...extraKeys]) {
        const v = (values[key] ?? "").trim();
        if (v) cleaned[key] = v;
      }
      const asked = performance.now();
      const page = window.location.pathname;
      const r = await launchPod(env, {
        name: name.trim() || undefined,
        secrets: Object.keys(cleaned).length ? cleaned : undefined,
        // Every pod runs 24/7 now; always-on derives keepAwake so nothing ever
        // idle-sleeps it, regardless of provider (docs/strategy/infra-strategy.md).
        lifecycle: "always-on",
        size,
        // Self-host: send the explicit limits (null ⇒ omit ⇒ unlimited). Cloud ignores them.
        cpus: oss ? cpus ?? undefined : undefined,
        memoryMb: oss ? memoryMb ?? undefined : undefined,
        githubRepo: githubRepo ?? undefined,
        // The owner's explicit provider pick (≥1).
        agents: providers.length ? providers : undefined,
        agentAuth,
        agentApiKey: agentAuth === "api-key" ? agentApiKey.trim() || undefined : undefined,
        // Attribution (deeplink-onboarding): the ref active for this launch, if any — launchPod
        // falls back to the account's first-touch ref when this is absent.
        ref: refSource,
        agreementId,
        dedupe: deeplink,
        box: box === "auto" ? undefined : box,
      });
      // How long "Creating…" stood there before the answer, and whether the owner had already left (one waited 13 s
      // for a refusal and never saw it, 2026-12-31).
      track("pod_launch_answered", {
        environment: env,
        ok: !("error" in r),
        ms: Math.round(performance.now() - asked),
        left: window.location.pathname !== page,
      });
      if ("error" in r) {
        setError(r.error);
        if (FREE_POD_REFUSALS.includes(r.error)) rememberRefusal(r.error);
        return;
      }
      if (r.reused) track("autostart_duplicate_blocked", { env });
      // GA funnel event (2026-10-19): once per created pod, consented visitors only (sendGaEvent). Mark
      // `pod_created` as a Key event in GA Admin to count it as a conversion.
      sendGaEvent("pod_created", { environment: env });
      // The pod exists — this draft is spent. Clear it so a later launch starts fresh.
      try {
        sessionStorage.removeItem(DRAFT_KEY);
      } catch {
        /* best-effort */
      }
      const landingParams = new URLSearchParams();
      // Deep-link create (deeplink-onboarding): flag the pod's landing so its post-create moment
      // shows the 2-card walkthrough instead of the default coach-mark tour.
      if (deeplink) landingParams.set("from", "deeplink");
      // "Sign in through your pod" (agent-credentials): a create link's ?remote_signin=1 reaches the pod page.
      if (remoteSigninFlag()) landingParams.set("remote_signin", "1");
      const qs = landingParams.toString();
      router.push(`/dashboard/pods/${r.id}${qs ? `?${qs}` : ""}`);
    });
  }

  if (pending) {
    return (
      <div className="flex flex-col gap-5">
        <WizardProgress current="creating" appFirst={!oss && !!appName} />
        <Card>
          <CardHeader>
            <CardTitle>{appName ? `Creating your ${appName}…` : "Creating your pod"}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3.5">
            <ProvisionStages agent={agent} appName={appName} />
            <p className="text-[13px] text-muted-foreground">
              A real machine with persistent storage, booting from scratch (times are approximate).
              {!oss && appName ? `You’ll land on your ${appName} when it’s ready.` : "You’ll be handed to the sign-in step automatically."}
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  // The current choice, shown as chips on the closed "More options" row (variant C, owner 2026-10-18).
  const summary = [oss ? null : `${POD_TIERS[size].label} pod`, ...(agentChip ? [agentChip] : providers.map((id) => AGENT_LABELS[id] ?? id))].filter(
    (x): x is string => Boolean(x),
  );
  const price = POD_TIERS[size].monthlyUsd;
  const credit = creditCents / 100;

  return (
    <div className="flex flex-col gap-5">
      <WizardProgress current="configure" appFirst={!oss && !!appName} />

      {/* One screen, no outer card — the content sits directly on the page (owner call, 2026-08-30). */}
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-2">
          <Label htmlFor="pod-name" className="flex items-center gap-2">
            Name
            <span className="text-destructive">*</span>
          </Label>
          <Input
            ref={nameRef}
            id="pod-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Name this pod"
            maxLength={60}
          />
        </div>

        {(byoRepo || publicRepo) && (
          <div className="flex flex-col gap-2">
            {publicRepo ? (
              <PublicRepoField initial={githubRepo} onSelect={setGithubRepo} />
            ) : oss ? (
              // Self-host connects GitHub from INSIDE the pod (gh device login), which needs the
              // pod running — so the clone happens after boot, not here.
              <div className="rounded-lg border border-border bg-muted/40 px-3.5 py-3 text-[13px] text-muted-foreground">
                You&apos;ll connect GitHub and pick a repo <span className="font-medium text-foreground">after the pod boots</span> —
                open the pod, then <span className="font-medium text-foreground">Settings → Connect GitHub</span>. It clones into{" "}
                <code className="rounded bg-muted px-1 py-0.5 text-[11px]">~/work</code> once you&apos;re signed in.
              </div>
            ) : (
              <GithubRepoField onSelect={setGithubRepo} />
            )}
          </div>
        )}

        {hasSecrets && (
          <div className="flex flex-col gap-5">
              {secrets.map((s, i) => (
              <div key={s.key} className="flex flex-col gap-2">
                <Label htmlFor={`secret-${i}`} className="flex items-center gap-2">
                  {s.key}
                  {s.required && <span className="text-destructive">*</span>}
                  {s.url && (
                    <a
                      className="text-xs font-medium text-[var(--link-accent)] hover:underline"
                      href={s.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Get it&nbsp;↗
                    </a>
                  )}
                </Label>
                {s.description && (
                  <p className="text-[13px] text-muted-foreground">{s.description}</p>
                )}
                <SecretInput
                  id={`secret-${i}`}
                  value={values[s.key] ?? ""}
                  onChange={(v) => setValues((vals) => ({ ...vals, [s.key]: v }))}
                  onPasteEnv={applyPaste}
                  placeholder={s.required ? "Required" : "Optional"}
                />
              </div>
            ))}

            {extraKeys.map((key, i) => (
              <div key={key} className="flex flex-col gap-2">
                <Label htmlFor={`extra-${i}`} className="flex items-center justify-between gap-2">
                  <span className="font-mono">{key}</span>
                  <button
                    type="button"
                    className="text-xs font-medium text-muted-foreground hover:text-destructive"
                    onClick={() => {
                      setExtraKeys((ks) => ks.filter((k) => k !== key));
                      setValues((vals) => {
                        const next = { ...vals };
                        delete next[key];
                        return next;
                      });
                    }}
                  >
                    Remove
                  </button>
                </Label>
                <SecretInput
                  id={`extra-${i}`}
                  value={values[key] ?? ""}
                  onChange={(v) => setValues((vals) => ({ ...vals, [key]: v }))}
                  onPasteEnv={applyPaste}
                  placeholder="value…"
                />
              </div>
            ))}

            {(secrets.length > 0 || extraKeys.length > 0) && (
              <p className="text-[13px] text-muted-foreground">
                Stored encrypted, scoped to this pod, and available to the app from first boot. Tip:
                paste a <code className="rounded bg-muted px-1 py-0.5 text-[11px]">.env</code> into any
                field to fill several at once.
              </p>
            )}
          </div>
        )}

        <details
          open={moreOpen}
          onToggle={(e) => setMoreOpen(e.currentTarget.open)}
          className="group"
        >
          {/* No box (owner, 2026-10-18): a "›" that turns down when open, and the current choice as chips. */}
          <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1.5 py-1 text-sm font-medium [&::-webkit-details-marker]:hidden">
            <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
            <span>More options</span>
            <span className="ml-auto flex flex-wrap justify-end gap-1.5">
              {summary.map((c) => (
                <span key={c} className="rounded-full bg-muted px-2.5 py-0.5 text-[12px] font-normal text-foreground">
                  {c}
                </span>
              ))}
            </span>
          </summary>
          <div className="flex flex-col gap-5 pt-4 pl-6">
            <div className="flex flex-col gap-2">
              <Label>{oss ? "Machine resources" : "Pod size"}</Label>
              {oss ? (
                <HostResourceChooser
                  capacity={capacity}
                  cpus={cpus}
                  memoryMb={memoryMb}
                  onCpus={setCpus}
                  onMemoryMb={setMemoryMb}
                />
              ) : (
                <SizePicker
                  value={size}
                  onChange={setSize}
                  disabledSizes={minSize ? POD_SIZES.filter((s) => !sizeAtLeast(s, minSize)) : []}
                  note={(s) =>
                    minSize && !sizeAtLeast(s, minSize)
                      ? `${POD_TIERS[minSize].label} minimum`
                      : freeMode && ram.used + POD_TIERS[s].memoryGb <= freeBudget
                        ? "Free"
                        : null
                  }
                />
              )}
              {!oss && (
                <p className="text-[13px] text-muted-foreground">
                  You can change the size later.
                </p>
              )}
              {!oss && sizeNote && <p className="text-[13px] text-warning">{sizeNote}</p>}
            </div>
            {boxes && (
              <div className="flex flex-col gap-2">
                <Label>Box (admin)</Label>
                <Select value={box} onValueChange={setBox}>
                  <SelectTrigger className="w-[240px] max-w-full" aria-label="Box">
                    <SelectValue placeholder="Automatic" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">Automatic</SelectItem>
                    {boxes.map((b) => (
                      <SelectItem key={b.name} value={b.name}>
                        {b.region}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-[13px] text-muted-foreground">Pin this pod to one box, e.g. a test pod on a new box.</p>
              </div>
            )}
            {/* Agents — multi-select, ≥1. Cloud offers only Claude at create, so no picker; Codex comes later. */}
            {offered.length === 1 ? (
              <p className="text-[13px] text-muted-foreground">
                Your pod runs {AGENT_LABELS[offered[0]] ?? offered[0]}.{!oss && " You can add Codex later from your pod's page."}
              </p>
            ) : (
            <div className="flex flex-col gap-2.5">
              <div className="flex items-baseline gap-2">
                <Label>Agents</Label>
                <span className="text-[12px] font-normal text-muted-foreground/80">pick one or more</span>
              </div>
              <div className="flex flex-wrap gap-2.5">
                {offered.map((id) => {
                  const on = providers.includes(id);
                  return (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={on}
                      onClick={() => {
                        if (on && providers.length === 1) return; // enforce ≥1
                        toggleProvider(id);
                      }}
                      className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
                        on ? "border-primary/50 bg-accent text-foreground" : "border-border text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <span
                        aria-hidden
                        className={`flex size-[15px] items-center justify-center rounded border text-[10px] ${
                          on ? "border-primary bg-primary text-primary-foreground" : "border-border"
                        }`}
                      >
                        {on ? "✓" : ""}
                      </span>
                      <AgentLogo agent={id} className="size-4" />
                      {AGENT_LABELS[id] ?? id}
                    </button>
                  );
                })}
              </div>
              <p className={`text-[13px] ${providers.length === 0 ? "text-warning" : "text-muted-foreground"}`}>
                {providers.length === 0
                  ? "Pick at least one agent — a pod must run at least one."
                  : "The agent CLIs that run on this pod. You'll sign in to each during setup."}
              </p>
            </div>
            )}


            {SHOW_API_KEY_MODE && (
            <div className="flex flex-col gap-2">
              <Label>Agent authentication</Label>
              <div
                className="inline-flex w-fit rounded-md border border-border p-0.5"
                role="radiogroup"
                aria-label="Agent authentication"
              >
                {(["subscription", "api-key"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    role="radio"
                    aria-checked={agentAuth === m}
                    onClick={() => setAgentAuth(m)}
                    className={`rounded px-3 py-1.5 text-sm font-medium transition-colors ${
                      agentAuth === m
                        ? "bg-accent text-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {m === "subscription" ? "Subscription" : "API key"}
                  </button>
                ))}
              </div>
              <p className="text-[13px] text-muted-foreground">
                {agentAuth === "subscription"
                  ? "Signs in with your Claude/Codex subscription — best for interactive use."
                  : "Runs on your own API key — the clean path for unattended, scheduled, or agent-to-agent pods (pay-per-token)."}
              </p>
              {agentAuth === "api-key" && (
                <SecretInput
                  className="max-w-md"
                  placeholder={agent === "codex" ? "OPENAI_API_KEY (sk-…)" : "ANTHROPIC_API_KEY (sk-ant-…)"}
                  value={agentApiKey}
                  onChange={setAgentApiKey}
                />
              )}
            </div>
            )}
          </div>
        </details>

        <div className="flex flex-col gap-3 pt-1">
          {freePod && !needsCard && !refused && <p className="text-[13px] font-medium text-success">{freeLabel}</p>}
          {freePod && needsCard && cardsPaused && <p className="text-[13px] text-muted-foreground">{CARDS_PAUSED_SHORT}</p>}
          {freePod && needsCard && !cardsPaused && (
            <div className="flex flex-col gap-1" data-testid="card-for-free-pod">
              <p className="text-[13px] font-medium text-success">{CARD_FOR_FREE_POD}</p>
              <p className="text-[12.5px] text-muted-foreground">{CARD_FOR_FREE_POD_NOTE}</p>
              {!signInHref && (
                <div className="mt-1.5 w-fit">
                  <AddCardButton hasCard={false} onSaved={createAfterCard} />
                </div>
              )}
            </div>
          )}
          {freeMode && !freePod && (
            <>
              <p className="text-[13px] text-muted-foreground">
                {POD_TIERS[size].label} costs ${POD_TIERS[size].monthlyUsd}/month and needs a card.
                {cardsPaused ? ` ${CARDS_PAUSED_SHORT}` : ""}
                {freeSizeLabel ? ` Pick ${freeSizeLabel} to keep it free.` : ""}
              </p>
              {cardsPaused && !signInHref && <TellMeWhenCardsWork wanted={size} asked={cardsPaused.asked} />}
              {canRaiseWithCard && (
                <div className="w-fit">
                  <AddCardButton hasCard={false} onSaved={createAfterCard} />
                </div>
              )}
            </>
          )}
          {freePodTaken && (
            <>
              <p className="text-[13px] text-muted-foreground">{cardsPaused ? FREE_POD_TAKEN_CARDS_PAUSED : FREE_POD_TAKEN}</p>
              {cardsPaused ? (
                <TellMeWhenCardsWork wanted="second-pod" asked={cardsPaused.asked} />
              ) : (
                <div className="w-fit">
                  <AddCardButton hasCard={false} onSaved={createAfterCard} />
                </div>
              )}
            </>
          )}
          {!ram.unlimited && !freeMode && !freePodTaken && !ramFit && (
            <p className="text-[13px] text-destructive">
              Uses <strong>{ramCost} GB</strong> of the <strong>{ramFree} GB</strong> memory you have left.{" "}
              {!ramFit && !canRaiseWithCard && (
                <>
                  Suspend a pod to free some, or{" "}
                  <button
                    type="button"
                    onClick={() => openSupportChat(`I'd like more than ${ram.cap} GB on my Podway account.`)}
                    className="font-medium text-[var(--link-accent)] hover:underline"
                  >
                    contact support
                  </button>{" "}
                  for more.
                </>
              )}
              {!ramFit && canRaiseWithCard && <>Suspend a pod to free some, or add a card to raise your limit to {CARDED_RAM_GB} GB.</>}
            </p>
          )}
          {!ramFit && canRaiseWithCard && !freeMode && !freePodTaken && (
            <div className="w-fit">
              <AddCardButton hasCard={false} onSaved={createAfterCard} />
            </div>
          )}
            {!oss && billingEnabled && !freeMode && !freePodTaken && !freePod && ramFit && (
              <p className="text-[13px] text-muted-foreground">
                {POD_TIERS[size].label} costs ${price}/month.
                {credit > 0 ? ` Your $${credit % 1 === 0 ? credit : credit.toFixed(2)} credit is used first.` : ""}
              </p>
            )}
          {refused ? (
            <div role="alert" data-testid="free-pod-refused" className="rounded-lg border border-border bg-white/[0.02] px-3.5 py-3 text-sm">
              {error}
            </div>
          ) : (
            error && <p className="text-sm text-destructive">{error}</p>
          )}
          {/* A missing public link needs no line here: the link field already says what to do. */}
          {!launchable && !error && !(publicRepo && !repoPicked) && (ramFit || quotaHint || !requiredFilled || !keyProvided) && (
            <p className="text-[13px] text-muted-foreground">
              {!requiredFilled
                  ? "Fill the required secrets to continue."
                  : !keyProvided
                    ? "Enter your API key (or switch to Subscription) to continue."
                    : !ramFit
                      ? `This ${ramCost} GB pod needs more memory than you have left (${ramFree} GB) — pick a smaller size, suspend a pod, or ${canRaiseWithCard ? `add a card to raise your limit to ${CARDED_RAM_GB} GB` : "contact support for more"}.`
                      : "Provisioning isn’t enabled yet."}
            </p>
          )}
          <div className="flex flex-col gap-2">
            {refused ? (
              <div className="flex flex-wrap items-center gap-3">
                <Button variant="outline" className="w-full sm:w-fit" onClick={() => openSupportChat(`I could not create a free pod. The page said: "${error}"`)}>
                  Contact support
                </Button>
                <button
                  type="button"
                  className="text-[13px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
                  onClick={() => {
                    rememberRefusal(null);
                    setError(null);
                  }}
                >
                  Try again
                </button>
              </div>
            ) : (
              <Button className="w-full sm:w-fit" onClick={submit} disabled={!launchable}>
                {signInHref ? "Sign in and create" : freeMode && freePod ? "Create my free pod" : "Create my pod"}
              </Button>
            )}
            {nextSteps}
            {signInHref && (
              <p className="text-[12.5px] text-muted-foreground">
                {needsCard
                  ? cardsPaused ? CARDS_PAUSED_SHORT : "After sign-in, add a card and your pod starts."
                  : <>After sign-in your pod starts right away. You don&rsquo;t tap Create again.</>}{" "}
                <a
                  href={`/start?tab=apps${refSource ? `&ref=${encodeURIComponent(refSource)}` : ""}`}
                  onClick={() => track("autostart_cancelled", { env })}
                  className="underline underline-offset-2 hover:text-foreground"
                >
                  Wrong app? Cancel and choose another
                </a>
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
