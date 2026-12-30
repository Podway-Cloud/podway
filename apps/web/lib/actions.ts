"use server";

import { recentDuplicate } from "@/lib/launch-guard";
import type { AgentAuthState } from "@podway/shared";

import { revalidatePath } from "next/cache";
import { randomUUID } from "node:crypto";
import { cookies, headers } from "next/headers";
import { createLogger } from "@podway/shared/log";
import { getPostHogClient } from "./posthog-server";
import type { MetricsSnapshot, PodIssue } from "@podway/shared";
import type { PodLiveSignals, ClaudeSettings, UpdateSkipReason } from "@podway/control-plane";
import { IDLE_UPDATE_DWELL_MS, billingMockCharges } from "@podway/control-plane";
import { requireUser, editionOss } from "./session";
import { parseGithubRepo } from "./github-link";
import { syncOwnerBilling } from "./billing-sync";
import { DEFAULT_POD_SIZE, maxSize, type PodSize } from "@podway/shared/tiers";
import { accountRamCapGb, freePodTaken } from "@/lib/account-limits";
import { ACCOUNT_RESUME_BLOCKED, FREE_POD_ACCOUNT_BLOCKED, FREE_POD_HELD, FREE_POD_NETWORK_TAKEN, FREE_POD_TAKEN, FREE_POD_TAKEN_CARDS_PAUSED } from "@/lib/pod-copy";
import { DEVICE_COOKIE, DEVICE_COOKIE_MAX_AGE, freePodNetwork, recordFreePodNetwork } from "@/lib/free-pod-network";
import { accountDenied, freePodHold } from "@/lib/free-pod-risk";
import { clientIp } from "@/lib/rate-limit";
import { getConnectionToken } from "./github-connect";
import { kickoffBrief } from "./landing-agreement";
import { agreementIdFrom, getLandingAgreement, markAgreementSigned } from "./landing-agreement-store";
import { customDomainsProvisioned } from "./custom-domain-config";
import { customDomainService } from "./custom-domain-service";
import { getEnvironmentDetail } from "./environments";
import { getPodService, incusBoxList, isProvisioningEnabled } from "./pod-service";
import { launchBoxFor } from "./boxes";
import { markWalkthroughSeenForUser, resetWalkthroughForUser } from "./walkthrough";
import { imageState } from "./pod-image";
import { pendingBundleUpdate, bulkBundleTarget } from "./bundle-update";
import { recordAttributedUserEvent } from "./landing-experiment-store";
import { withToldAt } from "./agent-notices";
import { getAccountRef } from "./attribution";
import { sanitizeRef } from "@podway/shared";
import {
  startDeviceFlow,
  pollDeviceFlow,
  githubConnectConfigured,
  type DeviceStart,
} from "./github-device";

const log = createLogger("web");

/** Live resource metrics for the Stats tab (owner-scoped); null if unavailable. */
export async function getPodMetrics(
  slug: string,
  windowMs?: number,
): Promise<MetricsSnapshot | null> {
  const user = await requireUser();
  return getPodService()
    .podMetrics(user.id, slug, windowMs)
    .catch(() => null);
}

/** The pod's remote-control hand-off URL (owner-scoped). getPod reconciles a
 * running, logged-in pod to CAPTURE it from /healthz, so polling this during
 * onboarding surfaces the greeter's RC link even when the CLI never streamed a
 * "links" frame to the client. Null until captured. */
export async function getPodSessionUrl(slug: string): Promise<string | null> {
  const user = await requireUser();
  const pod = await getPodService()
    .getPod(user.id, slug)
    .catch(() => null);
  return pod?.sessionUrl ?? null;
}

/** The pod's captured sign-in value (owner-scoped) — Claude's auth URL, or for a
 * Codex pod the one-time device CODE the gateway scraped from the terminal. Polled
 * during the sign-in step: Claude also gets it live via the WS "links" frame, but
 * Codex's code arrives server-side only, so the cockpit must fetch it. Null until
 * captured; cleared once the pod is authed. */
export async function getPodAuthUrl(slug: string): Promise<string | null> {
  const user = await requireUser();
  const pod = await getPodService()
    .getPod(user.id, slug)
    .catch(() => null);
  return pod?.authUrl ?? null;
}

/** Mint a fresh Codex pairing code (owner-scoped) for the cockpit's "connect your
 * Codex app" hand-off — the codex analog of Claude's session URL. On demand: the code
 * is short-lived (~10 min) and single-use, so it's never persisted. Returns an `error`
 * string the UI can show (daemon still starting / pod needs updating / unreachable)
 * rather than throwing, so the wizard can offer a retry. */
export async function getCodexPairingCode(
  slug: string,
): Promise<
  | { manualPairingCode: string; pairingCode: string; expiresAt: number; deviceName: string }
  | { error: string }
> {
  const user = await requireUser();
  try {
    return await getPodService().codexPair(user.id, slug);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Couldn’t reach this pod to pair" };
  }
}


/** Whether the pod's Codex remote-control daemon is up — i.e. this pod is registered
 * and available in the user's Codex app. NOT a claim that a device is paired (that
 * lives server-side and isn't observable from the pod). Non-throwing. */
/** Per-agent truth from the pod's /healthz (multi-agent agent cards). Empty when
 * the pod is unreachable, asleep, or its image predates per-agent reporting —
 * the cards degrade to legacy pod-level signals rather than guessing. */
export async function getAgentStates(
  slug: string,
): Promise<
  {
    id: string;
    window: number | null;
    authed: boolean;
    loginExpired?: boolean;
    needsReauth?: boolean;
    /** The login's HARD expiry (ms) — drives the cockpit's "expiring soon · Reconnect" affordance. */
    expiresAt?: number | null;
    rcActive: boolean;
    authUrl?: string | null;
    sessionUrl?: string | null;
    authState?: AgentAuthState;
    connected?: boolean;
  }[]
> {
  const user = await requireUser();
  return getPodService()
    .agentStates(user.id, slug)
    .then((agents) =>
      // Clean a trailing sentence-period an older pod-agent scraped onto the RC session URL
      // (…/session_x. → the "Open in Claude" link 404s). The reconcile already cleans the DB copy,
      // but the cockpit's live href reads THIS (healthz) value, so clean it here too until every pod
      // runs the pod-agent extractLinks fix. Applies to sessionUrl + authUrl.
      agents.map((a) => ({
        ...a,
        sessionUrl: a.sessionUrl?.replace(/[.,;:!?]+$/, "") ?? a.sessionUrl,
        authUrl: a.authUrl?.replace(/[.,;:!?]+$/, "") ?? a.authUrl,
      })),
    )
    .catch(() => []);
}

/** Is the pod's app actually serving on its preview port? The pod reports whether
 * anything LISTENS there, which is the honest way to tell a real page from a dead
 * preview — an iframe is cross-origin, so its contents can never be inspected.
 * null = unknown (pod unreachable, or an image too old to report it). */
export async function getPodAppListening(slug: string): Promise<boolean | null> {
  const user = await requireUser();
  const m = await getPodService()
    .podMetrics(user.id, slug)
    .catch(() => null);
  return m?.app ? m.app.listening : null;
}

/** Run the pod's doctor. `fix` applies the safe repairs. */
export async function runPodDoctor(
  slug: string,
  mode: "check" | "safe" | "invasive",
): Promise<
  | {
      checked: number;
      issues: {
        id: string;
        severity: string;
        title: string;
        detail: string;
        fixed: boolean;
        invasive?: boolean;
        /** An agent's own failing job: when podway messaged the agent about it (null = not yet). */
        toldAt?: string | null;
      }[];
    }
  | { error: string }
> {
  const user = await requireUser();
  try {
    const r = await getPodService().runDoctor(user.id, slug, mode); // owner-scoped: throws on someone else's pod
    return { ...r, issues: await withToldAt(slug, r.issues) };
  } catch (e) {
    return { error: message(e) };
  }
}

/** Restart the pod's app (cockpit Admin tab → Restart app). Owner-scoped; the pod keeps running. */
export async function restartPodApp(slug: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await getPodService().restartAppForOwner(user.id, slug); // throws on someone else's pod
  } catch (e) {
    return { error: message(e) };
  }
}

/** What PODWAY did to this pod (suspend, resume, image change, doctor repairs).
 * Owner-scoped and narrow: their pod's actions, not our lifecycle log. */
export async function getPodAdminActions(
  slug: string,
): Promise<{ action: string; at: string }[]> {
  const user = await requireUser();
  return getPodService()
    .podAdminActions(user.id, slug)
    .catch(() => []);
}

/** Problems the pod reports about itself — [] when healthy. */
export async function getPodIssues(slug: string): Promise<PodIssue[]> {
  const user = await requireUser();
  return getPodService()
    .podIssues(user.id, slug)
    .catch(() => []);
}

/** Send an agent its sign-in code from the cockpit (never via the terminal). */
export async function sendAgentSigninCode(
  slug: string,
  agent: string,
  code: string,
): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await getPodService().sendAgentInput(user.id, slug, agent, code.trim());
  } catch (e) {
    return { error: message(e) };
  }
}

/** Read the cockpit-editable slice of the pod's Claude settings.json. {} when the pod has none. */
export async function getClaudeSettings(slug: string): Promise<ClaudeSettings> {
  const user = await requireUser();
  return getPodService()
    .getClaudeSettings(user.id, slug)
    .catch(() => ({}));
}

/** Merge a validated Claude-settings patch into the pod's ~/.claude/settings.json (preserving
 * podway-managed keys). Returns the settings as actually written on success. */
export async function saveClaudeSettings(
  slug: string,
  patch: ClaudeSettings,
): Promise<{ settings: ClaudeSettings } | { error: string }> {
  const user = await requireUser();
  try {
    const settings = await getPodService().saveClaudeSettings(user.id, slug, patch);
    return { settings };
  } catch (e) {
    return { error: message(e) };
  }
}

/** The Codex remote-control switch. OFF persists on the pod until switched on. */
export async function setCodexRc(slug: string, on: boolean): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await getPodService().setCodexRc(user.id, slug, on);
  } catch (e) {
    return { error: message(e) };
  }
}

export async function getCodexRcActive(slug: string): Promise<boolean> {
  const user = await requireUser();
  return getPodService()
    .codexRcActive(user.id, slug)
    .catch(() => false);
}

/** Devices the owner has CONFIRMED pairing for (self-reported). Pairing itself is
 * recorded server-side by OpenAI and can't be observed from the pod, so the owner
 * telling us is the only honest completion signal — and the name they give is the
 * only "who connected" answer available. */
export async function getCodexDevices(slug: string): Promise<{ name: string; at: string }[]> {
  const user = await requireUser();
  const pod = await getPodService()
    .getPod(user.id, slug)
    .catch(() => null);
  return pod?.codexDevices ?? [];
}

/** Record the owner's "I've paired this" confirmation, with their name for the device. */
export async function confirmCodexDevice(slug: string, name: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await getPodService().confirmCodexDevice(user.id, slug, name);
  } catch (e) {
    return { error: message(e) };
  }
}

/** Drop a confirmed device (unpaired, or the label was wrong). */
export async function forgetCodexDevice(slug: string, name: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await getPodService().forgetCodexDevice(user.id, slug, name);
  } catch (e) {
    return { error: message(e) };
  }
}

/** After a Codex sign-in: drop the self-reported device list (see PodService.clearCodexDevices). */
export async function clearCodexDevices(slug: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await getPodService().clearCodexDevices(user.id, slug);
  } catch (e) {
    return { error: message(e) };
  }
}

type ActionResult = { error: string } | void;

function message(e: unknown): string {
  return e instanceof Error ? e.message : "Something went wrong";
}

/** Launch a pod from a catalog environment. Returns the new pod id — the
 * client opens the workspace in a new tab (a server redirect can't). */
export async function launchPod(
  environmentName: string,
  config?: {
    name?: string;
    secrets?: Record<string, string>;
    lifecycle?: string;
    size?: string;
    /** Self-host explicit sizing (self-host-pod-sizing): CPU cores + memory (MB) the owner
     * chose against the real host. Omitted ⇒ unlimited (the OSS default). Ignored in cloud. */
    cpus?: number;
    memoryMb?: number;
    githubRepo?: string;
    /** Agent(s) chosen at launch — the pod's providers, ≥1 (multi-agent-plan slice 3). */
    agents?: string[];
    /** Auth mode + BYO key (api-key-pod-mode.md). */
    agentAuth?: "subscription" | "api-key";
    agentApiKey?: string;
    /** Attribution source active for THIS launch (deeplink-onboarding) — an explicit `/start?ref=`
     * from a fresh visit this session. Absent ⇒ falls back to the account's first-touch ref.
     * Cloud only; self-host has no attribution surface. */
    ref?: string;
    /** The landing agreement the visitor signed before sign-up (landing-agreement spec): its text is
     * appended to the new pod's kickoff so the agent continues from it. Cloud only. */
    agreementId?: string;
    /** A deep-link create (/start?app=…): the same app again within 10 min opens the pod just made. */
    dedupe?: boolean;
    /** Admin only (multi-box-us): pin the pod to this box (provider name). Dropped for anyone else. */
    box?: string;
  },
): Promise<{ id: string; reused?: boolean } | { error: string }> {
  // A Server Action is a directly-invocable POST, so it carries its own sign-in gate. Sign-up is
  // open (owner, 2026-11-02); the free-pod and RAM limits below are what bound a new account.
  const user = await requireUser();
  if (!isProvisioningEnabled()) {
    return { error: "Pod provisioning isn't enabled yet — check back soon." };
  }
  try {
    // Duplicate guard, deep-link creates only: the same app again within 10 minutes opens the pod just made
    // (one docs visitor made 4 in 3 min). A user who opens the catalog and starts a second pod on purpose
    // still gets it.
    if (config?.dedupe) {
      const dup = recentDuplicate(await getPodService().listPods(user.id), environmentName, Date.now());
      if (dup) return { id: dup.id, reused: true };
    }
    // A BYO env is defined by the user's own repo — refuse to launch one without it (cloud clones
    // at boot from a launch-time token). Self-host is the exception: it has no launch-time GitHub
    // token (the in-pod `gh` login runs only once the pod exists), so an OSS BYO pod launches with
    // an empty ~/work and the owner connects GitHub + clones from the pod afterward.
    const detail = await getEnvironmentDetail(environmentName).catch(() => null);
    // Apps are cloud-only: their docker-compose deploy can't run on the self-host (OSS) edition, where a
    // pod IS a container (docker-in-docker fails). Refuse rather than launch a broken app pod there.
    if (detail?.kind === "app" && editionOss()) {
      return { error: "Apps aren't available on the self-host edition — they need Docker, which the self-host pod model can't provide." };
    }
    // Any public GitHub project (public-project): the link is required and checked again here — the
    // launch form's check is a convenience, this is the trust boundary. No GitHub account, no token.
    let githubRepo = config?.githubRepo;
    if (detail?.publicRepo) {
      const checked = await checkPublicGithubRepo(githubRepo ?? "");
      if ("error" in checked) return { error: checked.error };
      githubRepo = checked.repo;
    }
    // BYO-repo: resolve the clone token from the user's encrypted connection here,
    // so it's passed straight to the provider (injected into the pod) and never
    // logged or written to the pod row. Missing token → surface a clear error
    // rather than launching a pod that can't clone.
    let githubToken: string | undefined;
    if (githubRepo && !detail?.publicRepo) {
      githubToken = (await getConnectionToken(user.id)) ?? undefined;
      if (!githubToken) return { error: "Your GitHub connection expired — reconnect and pick the repo again." };
    }
    // Attribution (deeplink-onboarding): the ref active for THIS launch — an explicit `/start?ref=`
    // from a fresh visit this session, else the account's durable first-touch ref, so every pod an
    // attributed account creates is tied back to a source, not just the very first one. Cloud only.
    const ref = editionOss() ? null : (sanitizeRef(config?.ref) ?? (await getAccountRef(user.id)));
    if (await freePodTaken(user.id, user.email)) return { error: billingMockCharges() ? FREE_POD_TAKEN_CARDS_PAUSED : FREE_POD_TAKEN };
    const ip = clientIp(await headers());
    const jar = await cookies();
    const known = jar.get(DEVICE_COOKIE)?.value;
    const device = known && /^[0-9a-f-]{36}$/.test(known) ? known : randomUUID();
    const network = await freePodNetwork(user.id, user.email, ip, device);
    if (network.blocked) return { error: FREE_POD_ACCOUNT_BLOCKED };
    if (network.taken) return { error: FREE_POD_NETWORK_TAKEN };
    // Risk score (free path only): a risky free pod is held for an admin instead of created.
    const size = (detail?.minSize ? maxSize((config?.size as PodSize) ?? detail.minSize, detail.minSize) : config?.size) as string | undefined;
    if (network.free) {
      const held = await freePodHold(user, environmentName, { name: config?.name, size, agents: config?.agents, lifecycle: config?.lifecycle, ref: ref ?? undefined }, ip);
      if (held === "denied") return { error: FREE_POD_ACCOUNT_BLOCKED };
      if (held === "held") return { error: FREE_POD_HELD };
    }
    const agreementId = editionOss() ? null : agreementIdFrom(config?.agreementId);
    const signed = agreementId ? await getLandingAgreement(agreementId).catch(() => null) : null;
    // Never log secret values — pass only the keys if we ever need to trace.
    const rec = await getPodService().launchPod(user.id, environmentName, {
      name: config?.name,
      secrets: config?.secrets,
      lifecycle: config?.lifecycle as never,
      // Floor the size to the env's minimum server-side (defense-in-depth: a below-floor POST bypasses
      // the picker). An app + DB stack won't run below its declared floor. When no size is chosen, an
      // env with a minSize defaults TO that minSize (its right-size), not the generic Medium.
      size: size as never,
      // Self-host only: honored for `local` pods, ignored for cloud tiers (service enforces).
      cpus: editionOss() ? config?.cpus : undefined,
      memoryMb: editionOss() ? config?.memoryMb : undefined,
      githubRepo,
      agents: config?.agents as never,
      agentAuth: config?.agentAuth,
      agentApiKey: config?.agentApiKey,
      githubToken,
      // Account slot budget — admins are exempt (they run the fleet).
      ramCap: await accountRamCapGb(user.id, user.email),
      ref: ref ?? undefined,
      brief: signed ? kickoffBrief(signed.prompt, signed.agreement) : undefined,
      box: launchBoxFor(user, config?.box, incusBoxList()),
    });
    await recordFreePodNetwork(network.hashes, user.id).catch((err) => log.error("free_pod_network_record_failed", { userId: user.id, err }));
    if (network.free) {
      try {
        jar.set(DEVICE_COOKIE, device, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: DEVICE_COOKIE_MAX_AGE });
      } catch (err) {
        log.error("free_pod_device_cookie_failed", { userId: user.id, err }); // the pod exists: never fail the launch
      }
    }
    if (agreementId && signed) await markAgreementSigned(agreementId, user.id, rec.id).catch(() => undefined);
    if (!editionOss()) await recordAttributedUserEvent(user.id, "pod_created", rec.id);
    await syncOwnerBilling(user.id); // new pod → a subscription item at its size price
    // Fire-and-forget, and NOT awaited inside this try. The pod exists by now: an
    // awaited flush that rejects would be caught below and reported as "launch
    // failed" for a pod that was successfully created, and with flushAt:1 it also
    // put a PostHog round-trip on the launch path. Analytics must never be able to
    // fail — or slow — the operation it observes.
    const ph = getPostHogClient();
    if (ph) {
      ph.capture({
        distinctId: user.id,
        event: "pod_created",
        properties: { pod_id: rec.id, environment: environmentName, size: config?.size },
      });
      void ph.flush().catch(() => undefined);
    }
    revalidatePath("/dashboard");
    return { id: rec.id };
  } catch (e) {
    log.error("launch_failed", { userId: user.id, environmentName, err: e });
    return { error: message(e) };
  }
}

/** Toggle whether the pod's preview URL is public (anyone with the link) or
 * owner-only. */
export async function setPodPreviewPublic(slug: string, isPublic: boolean): Promise<ActionResult> {
  const user = await requireUser();
  if (!isPublic && customDomainsProvisioned()) {
    const attached = (await customDomainService().listForPod(slug).catch(() => [])).find((d) => !d.redirectTo);
    if (attached) return { error: `Remove ${attached.hostname} first. A custom domain needs a public preview.` };
  }
  try {
    await getPodService().setPreviewPublic(user.id, slug, isPublic);
  } catch (e) {
    log.error("set_preview_public_failed", { userId: user.id, podId: slug, err: e });
    return { error: message(e) };
  }
  revalidatePath("/dashboard");
  revalidatePath(`/dashboard/pods/${slug}`);
}

/** Reconnect an agent whose sign-in expired — wipes the dead token + respawns it into /login so the
 * cockpit's existing sign-in UI can surface a fresh device-auth URL. */
export async function reconnectAgent(slug: string, agent: string, codexLogin: "browser" | "device" = "browser"): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await getPodService().reconnectAgent(user.id, slug, agent, codexLogin === "device" ? "device" : "browser");
  } catch (e) {
    log.error("reconnect_agent_failed", { userId: user.id, podId: slug, agent, err: e });
    return { error: message(e) };
  }
  revalidatePath(`/dashboard/pods/${slug}`);
}

/** Result of a Restore-remote-control attempt: either the action itself failed (network/pod
 * unreachable — `error`), or it ran and reports what it OBSERVED (`ok`/`reason`/`rcState`) — the
 * cockpit must render the observed outcome, never assume success just because the call completed. */
export type RestoreRcResult = { error: string } | { ok: boolean; reason?: string; rcState?: string };

/** Explicit cockpit action for `rcState: "down"` (rc-reconnect-hardening §4.2): calls the same bounded
 * RC-restore primitive doctor uses and returns its observed result. `agent` is accepted for call-site
 * symmetry with reconnectAgent/sendAgentSigninCode, but the underlying pod endpoint has no per-agent
 * selector — it always acts on the primary Claude session. */
export async function restoreRemoteControl(slug: string, agent: string): Promise<RestoreRcResult> {
  const user = await requireUser();
  let result: { ok: boolean; reason?: string; rcState?: string };
  try {
    result = await getPodService().restoreRemoteControl(user.id, slug);
  } catch (e) {
    log.error("restore_remote_control_failed", { userId: user.id, podId: slug, agent, err: e });
    return { error: message(e) };
  }
  revalidatePath(`/dashboard/pods/${slug}`);
  return result;
}

/** Return a setup-token pod to its subscription login: restore the
 * backed-up credential, flip agentAuth back, and respawn Claude. For turning off unattended mode, or
 * un-sticking a setup-token pod left under Podway control (the inference token can't drive native RC). */
export async function revertToSubscription(slug: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await getPodService().revertToSubscription(user.id, slug);
  } catch (e) {
    return { error: message(e) };
  }
  revalidatePath(`/dashboard/pods/${slug}`);
}

/** Record that the owner finished/skipped the post-create connect walkthrough, so it
 * never re-runs on ANY pod (per-user, durable across devices). Idempotent. */
export async function markWalkthroughSeen(): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await markWalkthroughSeenForUser(user.id);
  } catch (e) {
    log.error("mark_walkthrough_seen_failed", { userId: user.id, err: e });
    return { error: message(e) };
  }
}

/** Live signals for the owner's dashboard cards (agent activity, :3000 liveness,
 * live-critical trouble). Fetched CLIENT-side so navigating to the dashboard renders
 * the cards from lifecycle state immediately and the live sweep never blocks the page. */
export async function getOwnerLiveSignals(): Promise<PodLiveSignals[]> {
  const user = await requireUser();
  return getPodService()
    .ownerLiveSignals(user.id)
    .catch(() => []);
}

/** Persist the owner's hand-ordered pod list (drag-to-reorder on the dashboard).
 * Sends the COMPLETE order; the service ignores ids the caller doesn't own. */
export async function reorderPods(orderedSlugs: string[]): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await getPodService().setPodOrder(user.id, orderedSlugs);
  } catch (e) {
    log.error("reorder_pods_failed", { userId: user.id, err: e });
    return { error: message(e) };
  }
  revalidatePath("/dashboard");
}

/** Replay the walkthrough: clear the per-user "seen" stamp so it shows once more. */
export async function resetWalkthrough(): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await resetWalkthroughForUser(user.id);
  } catch (e) {
    log.error("reset_walkthrough_failed", { userId: user.id, err: e });
    return { error: message(e) };
  }
}

/** Whether the pod has a working GitHub login (for private-repo clones), and the
 * login name. Also reports whether GitHub connect is configured at all so the
 * cockpit can hide the chip when no OAuth app client_id is set. */
/** Install the owner's ACCOUNT GitHub token on this pod when the pod has none. The account connection
 * is reused by every pod, but its token reaches a pod only on connect (fan-out to pods that existed
 * then) or at launch with a repo picked — so a pod launched later without a repo had no git/gh
 * credentials while the dashboard said "Connected" (bug c4a1a699, 2026-10-26). Cloud only: self-host
 * logs in inside the pod. Best-effort: a failure leaves the pod as it was. */
async function ensurePodGithubToken(userId: string, slug: string): Promise<boolean> {
  if (editionOss()) return false;
  const token = await getConnectionToken(userId);
  if (!token) return false;
  try {
    await getPodService().setGithubToken(userId, slug, token);
    return true;
  } catch (e) {
    log.warn("gh_pod_token_heal_failed", { userId, podId: slug, err: e });
    return false;
  }
}

export async function githubConnStatus(
  slug: string,
): Promise<{ configured: boolean; connected: boolean; login: string | null; workRepo?: string | null }> {
  const user = await requireUser();
  // Self-host connects via an IN-POD `gh` device login (no podway OAuth app), so it's always
  // "configured" in OSS; cloud still requires the OAuth client_id.
  if (!githubConnectConfigured() && !editionOss()) return { configured: false, connected: false, login: null };
  const read = () =>
    getPodService()
      .githubStatus(user.id, slug)
      .catch(() => ({ connected: false, login: null as string | null, workRepo: null as string | null }));
  let s = await read();
  if (!s.connected && (await ensurePodGithubToken(user.id, slug))) s = await read();
  return { configured: true, ...s };
}

/** Self-host: begin an IN-POD GitHub device login (the pod runs the OAuth device flow with gh's own
 * client — no podway OAuth app). Returns the one-time code + URL; the client polls pollPodGhLogin. */
export async function startPodGhLogin(
  slug: string,
): Promise<{ userCode: string; verificationUri: string; deviceCode: string; interval: number; expiresIn: number } | { error: string }> {
  const user = await requireUser();
  try {
    return await getPodService().startGhLogin(user.id, slug);
  } catch (e) {
    log.error("gh_pod_login_start_failed", { userId: user.id, podId: slug, err: e });
    return { error: message(e) };
  }
}

/** Poll the in-pod GitHub device login; the token is installed IN the pod once GitHub authorizes. */
export async function pollPodGhLogin(
  slug: string,
  deviceCode: string,
): Promise<
  | { status: "pending" }
  | { status: "slow_down" }
  | { status: "expired" }
  | { status: "connected"; login: string }
  | { status: "error"; message: string }
> {
  const user = await requireUser();
  try {
    const r = await getPodService().pollGhLogin(user.id, slug, deviceCode);
    if (r.status === "connected") {
      revalidatePath(`/dashboard/pods/${slug}`);
      return { status: "connected", login: r.login };
    }
    if (r.status === "error") return { status: "error", message: r.error };
    return { status: r.status };
  } catch (e) {
    log.error("gh_pod_login_poll_failed", { userId: user.id, podId: slug, err: e });
    return { status: "error", message: message(e) };
  }
}

/** Begin the GitHub device flow for a pod (owner-scoped). Returns the one-time
 * code + verification URL to show the user; the client then polls
 * completeGithubConnect with the returned deviceCode. */
export async function startGithubConnect(slug: string): Promise<DeviceStart | { error: string }> {
  const user = await requireUser();
  try {
    await getPodService().getPod(user.id, slug); // ownership gate (throws if not owner)
    return await startDeviceFlow();
  } catch (e) {
    log.error("gh_connect_start_failed", { userId: user.id, podId: slug, err: e });
    return { error: message(e) };
  }
}

/** Poll the GitHub device flow once; on authorization, push the token into the
 * pod so `git clone` of private repos works. The deviceCode is single-use and
 * short-lived, and only ever the pod owner's own login — safe to round-trip
 * through the owner's browser. */
export async function completeGithubConnect(
  slug: string,
  deviceCode: string,
): Promise<
  | { status: "pending" }
  | { status: "slow_down"; interval: number }
  | { status: "connected"; login: string }
  | { status: "error"; message: string }
> {
  const user = await requireUser();
  try {
    const poll = await pollDeviceFlow(deviceCode);
    if (poll.status !== "authorized") return poll;
    const { login } = await getPodService().setGithubToken(user.id, slug, poll.token);
    revalidatePath(`/dashboard/pods/${slug}`);
    return { status: "connected", login };
  } catch (e) {
    log.error("gh_connect_complete_failed", { userId: user.id, podId: slug, err: e });
    return { status: "error", message: message(e) };
  }
}

/** Forget the pod's GitHub connection (cockpit "Disconnect", behind a confirm). */
export async function disconnectGithubConn(slug: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await getPodService().clearGithubToken(user.id, slug);
  } catch (e) {
    log.error("gh_disconnect_failed", { userId: user.id, podId: slug, err: e });
    return { error: message(e) };
  }
  revalidatePath(`/dashboard/pods/${slug}`);
}

/** The connected user's repos (owner-gated), listed with the pod's own gh credentials. */
export async function githubConnRepos(
  slug: string,
): Promise<{ repos: { fullName: string; private: boolean; updatedAt: string }[] } | { error: string }> {
  const user = await requireUser();
  try {
    const repos = await getPodService().listPodRepos(user.id, slug);
    return { repos };
  } catch (e) {
    log.error("gh_repos_failed", { userId: user.id, podId: slug, err: e });
    return { error: message(e) };
  }
}

/** Clone a chosen repo into the pod's ~/work — only when empty (one pod = one repo). */
export async function cloneRepoIntoPod(
  slug: string,
  repo: string,
  force = false,
): Promise<{ status: "cloned"; dest: string } | { status: "not-empty" } | { error: string }> {
  const user = await requireUser();
  try {
    await ensurePodGithubToken(user.id, slug); // the pod may never have received the account token
    const r = await getPodService().cloneRepoIntoPod(user.id, slug, repo, force);
    if (r.ok) {
      revalidatePath(`/dashboard/pods/${slug}`);
      return { status: "cloned", dest: r.dest };
    }
    if (r.reason === "not-empty") return { status: "not-empty" };
    return { error: "That doesn't look like a valid repository." };
  } catch (e) {
    log.error("gh_clone_failed", { userId: user.id, podId: slug, err: e });
    return { error: message(e) };
  }
}

/** Change a pod's lifecycle policy (owner-scoped). */
export async function setLifecycle(slug: string, lifecycle: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await getPodService().setLifecycle(user.id, slug, lifecycle as never);
  } catch (e) {
    log.error("set_lifecycle_failed", { userId: user.id, podId: slug, lifecycle, err: e });
    return { error: message(e) };
  }
  revalidatePath("/dashboard");
  revalidatePath(`/dashboard/pods/${slug}`);
}

/** Change a pod's compute tier (owner-scoped). Brief suspend to apply. */
export async function resizePod(slug: string, size: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    // Detached: it returns as soon as the pod is marked in-flight, so the cockpit
    // can render "Resizing…" and poll for progress instead of hanging on the action.
    await getPodService().startPodResize(user.id, slug, size as never, {
      ramCap: await accountRamCapGb(user.id, user.email),
    });
    await syncOwnerBilling(user.id); // new size → item price updates (Stripe prorates)

  } catch (e) {
    log.error("resize_pod_failed", { userId: user.id, podId: slug, size, err: e });
    return { error: message(e) };
  }
  revalidatePath("/dashboard");
  revalidatePath(`/dashboard/pods/${slug}`);
}

/** Self-host LIVE resize: change a running pod's CPU/memory in place (docker update, no restart).
 * OSS-only; positive limits only (removing a limit needs a recreate — see resizePodLive). */
export async function resizePodLive(
  slug: string,
  sizing: { cpus?: number | null; memoryMb?: number | null },
): Promise<ActionResult> {
  const user = await requireUser();
  if (!editionOss()) return { error: "Live resize is only available in the self-host edition." };
  try {
    await getPodService().resizePodLive(user.id, slug, sizing);
  } catch (e) {
    log.error("resize_pod_live_failed", { userId: user.id, podId: slug, err: e });
    return { error: message(e) };
  }
  revalidatePath("/dashboard");
  revalidatePath(`/dashboard/pods/${slug}`);
}

/** Rename a pod (empty → clears back to the slug). */
export async function renamePod(slug: string, name: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await getPodService().setName(user.id, slug, name);
  } catch (e) {
    log.error("rename_failed", { userId: user.id, podId: slug, err: e });
    return { error: message(e) };
  }
  revalidatePath("/dashboard");
  revalidatePath(`/dashboard/pods/${slug}`);
}

export async function wakePod(slug: string): Promise<ActionResult> {
  const user = await requireUser();
  if (!editionOss() && (await accountDenied(user.id))) return { error: ACCOUNT_RESUME_BLOCKED };
  try {
    await getPodService().wake(user.id, slug, {
      ramCap: await accountRamCapGb(user.id, user.email),
    });
    await syncOwnerBilling(user.id); // running again → back to its size price

  } catch (e) {
    log.error("wake_failed", { userId: user.id, podId: slug, err: e });
    revalidatePath("/dashboard");
    revalidatePath(`/dashboard/pods/${slug}`);
    return { error: message(e) };
  }
  revalidatePath("/dashboard");
  revalidatePath(`/dashboard/pods/${slug}`);
}

export async function sleepPod(slug: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await getPodService().sleep(user.id, slug);
    await syncOwnerBilling(user.id); // suspended → drops to the $1 item

  } catch (e) {
    log.error("sleep_failed", { userId: user.id, podId: slug, err: e });
    revalidatePath("/dashboard");
    revalidatePath(`/dashboard/pods/${slug}`);
    return { error: message(e) };
  }
  revalidatePath("/dashboard");
  revalidatePath(`/dashboard/pods/${slug}`);
}

/** The declared secrets for a pod plus whether each is set (never the values). */
export async function listPodSecrets(slug: string): Promise<
  | {
      key: string;
      description: string | null;
      required: boolean;
      set: boolean;
      url: string | null;
      declared: boolean;
    }[]
  | { error: string }
> {
  const user = await requireUser();
  try {
    return await getPodService().listSecrets(user.id, slug);
  } catch (e) {
    log.error("list_secrets_failed", { userId: user.id, podId: slug, err: e });
    return { error: message(e) };
  }
}

/** Secrets the agent asked for from inside the pod (names + reason only). Auto-hidden
 * once set, so this returns only what still needs filling. */
export async function getPodSecretRequests(
  slug: string,
): Promise<{ key: string; description: string; at: string }[] | { error: string }> {
  const user = await requireUser();
  try {
    return await getPodService().secretRequests(user.id, slug);
  } catch (e) {
    log.error("secret_requests_failed", { userId: user.id, podId: slug, err: e });
    return { error: message(e) };
  }
}

/** Dismiss (clear) one secret request the agent made from inside the pod — the owner
 * decides they won't provide it. Symmetric to the agent's `podway secrets withdraw`.
 * Owner-gated; low-stakes and reversible (the agent can re-request). */
export async function dismissSecretRequest(slug: string, key: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await getPodService().dismissSecretRequest(user.id, slug, key);
  } catch (e) {
    log.error("dismiss_secret_request_failed", { userId: user.id, podId: slug, key, err: e });
    return { error: message(e) };
  }
}

/** Activation funnel: the owner opened the pod's app from the dashboard. Owner-gated; recorded once per
 * pod as an `app_opened` pod event. Fire-and-forget from the link's click: it never blocks opening the app. */
export async function recordAppOpened(slug: string): Promise<void> {
  const user = await requireUser();
  await getPodService().recordAppOpened(user.id, slug).catch((e) => log.warn("record_app_opened_failed", { podId: slug, err: e }));
}

/** Dismiss a pod's incident banner (OOM/crash) DURABLY — server-side, so it stays
 * dismissed across devices and reloads, not just this browser. Owner-gated. */
export async function dismissPodIncident(slug: string, eventId: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await getPodService().dismissIncident(user.id, slug, eventId);
  } catch (e) {
    log.error("dismiss_incident_failed", { userId: user.id, podId: slug, eventId, err: e });
    return { error: message(e) };
  }
  revalidatePath("/dashboard");
  revalidatePath(`/dashboard/pods/${slug}`);
}

/** Reveal ONE app secret's decrypted value for the owner. Owner-gated and audited
 * server-side (`secret_revealed`). The value crosses the wire only on this explicit,
 * per-key request — never in the list. */
export async function revealPodSecret(
  slug: string,
  key: string,
): Promise<{ value: string } | { error: string }> {
  const user = await requireUser();
  try {
    return { value: await getPodService().revealSecret(user.id, slug, key) };
  } catch (e) {
    log.error("reveal_secret_failed", { userId: user.id, podId: slug, key, err: e });
    return { error: message(e) };
  }
}

/** Reveal EVERY set secret at once, for the Secrets tab's "Export all" → `.env`. Owner-scoped +
 * audit-logged server-side (one `secrets_exported` event). Values live only in this response. */
export async function revealAllPodSecrets(
  slug: string,
): Promise<{ env: Record<string, string> } | { error: string }> {
  const user = await requireUser();
  try {
    return { env: await getPodService().revealAllSecrets(user.id, slug) };
  } catch (e) {
    log.error("reveal_all_secrets_failed", { userId: user.id, podId: slug, err: e });
    return { error: message(e) };
  }
}

/** Set (or replace) an app secret's value for a pod. Write-only. */
export async function setPodSecret(slug: string, key: string, value: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await getPodService().setSecret(user.id, slug, key, value);
  } catch (e) {
    log.error("set_secret_failed", { userId: user.id, podId: slug, key, err: e });
    return { error: message(e) };
  }
  revalidatePath("/dashboard");
  revalidatePath(`/dashboard/pods/${slug}`);
}

/** Clear an app secret's value for a pod. */
export async function clearPodSecret(slug: string, key: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await getPodService().clearSecret(user.id, slug, key);
  } catch (e) {
    log.error("clear_secret_failed", { userId: user.id, podId: slug, key, err: e });
    return { error: message(e) };
  }
  revalidatePath("/dashboard");
  revalidatePath(`/dashboard/pods/${slug}`);
}

export async function destroyPod(slug: string): Promise<ActionResult> {
  const user = await requireUser();
  // Start the teardown and wait up to 10 s: long enough for an Incus delete (~1-2 s) and destroy()'s one
  // retry, so a failure comes back HERE as an error the page shows (QA 2026-11-23: a failed Delete was
  // silent). A slower teardown keeps running; the row reads "Removing…" until it is gone.
  const teardown = getPodService().destroy(user.id, slug);
  teardown.catch((e) => log.error("destroy_failed", { userId: user.id, podId: slug, err: e }));
  const quick = await Promise.race([
    teardown.then(() => "done" as const, () => "failed" as const),
    new Promise<"pending">((r) => setTimeout(() => r("pending"), 10_000)),
  ]);
  await syncOwnerBilling(user.id); // pod gone → its subscription item is removed
  revalidatePath("/dashboard");
  if (quick === "failed") return { error: "the teardown failed. It stays marked as removing — try Delete again in a moment." };
}

/**
 * Re-run provisioning for a FAILED pod (owner-scoped). Flips it back to
 * "provisioning"; the durable provisioner loop rebuilds it within a few seconds.
 */
export async function retryPod(slug: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await getPodService().retryProvision(user.id, slug);
  } catch (e) {
    log.error("retry_pod_failed", { userId: user.id, podId: slug, err: e });
    return { error: "Couldn't retry provisioning — try again shortly." };
  }
  revalidatePath("/dashboard");
  revalidatePath(`/dashboard/pods/${slug}`);
}

/**
 * Apply the current pod image to this pod (owner-scoped), keeping its volume —
 * files, plan and Claude login survive; the pod restarts (docs P2.5).
 *
 * The image is read from OUR env, never accepted from the client: letting a
 * caller name the image would let them boot a pod on anything they like.
 */
export async function updatePodImage(slug: string): Promise<ActionResult> {
  const user = await requireUser();
  // Cloud pins the target via PODWAY_BASE_IMAGE. Self-host updates to the pod-base tag it runs
  // (LocalProvider.updateImage ignores this arg and pulls its own image) — so any non-empty value
  // lets the flow proceed; use the configured local image for honesty.
  const image =
    process.env.PODWAY_BASE_IMAGE ??
    (editionOss() ? process.env.PODWAY_LOCAL_IMAGE || "ghcr.io/podway-cloud/pod-base:latest" : undefined);
  if (!image) return { error: "No pod image is configured" };
  try {
    // One Update button, two paths (fast-ship-loop D4, owner 2026-11-02): when the IMAGE is current and
    // only the app bundle is behind, a quick in-place switch; otherwise the image update. Decided HERE,
    // server-side, from the same rule the cockpit row used — the client never picks the path.
    const pod = await getPodService().getPod(user.id, slug);
    const quick = !imageState(pod).behind ? await pendingBundleUpdate(pod).catch(() => null) : null;
    if (quick) {
      await getPodService().startPodBundleUpdate(user.id, slug, quick.delivery);
      return;
    }
    // Starts the update and returns — the recreate takes minutes and awaiting it
    // here held Next's server-action queue, freezing every link and tab in the
    // dashboard. Progress is polled via podUpdateProgress below.
    await getPodService().startPodImageUpdate(user.id, slug, image);
  } catch (e) {
    log.error("update_pod_image_failed", { userId: user.id, podId: slug, err: e });
    return { error: message(e) };
  }
}


/**
 * "Agentic behavior" — how much a pod does on its own while its owner is away.
 *
 * Two flags in one call because the modal saves them together, but they stay SEPARATE all the way
 * down: `hold` (the Stop hook) only refuses a stop and never starts a turn, so it is free; `wake`
 * nudges an idle pod and each nudge is a BILLED agent turn. Collapsing them anywhere in the stack
 * would hide a bill behind what reads as a behaviour setting.
 */
export async function setPodAgenticBehavior(
  slug: string,
  next: { hold: boolean; wake: boolean; autopick: boolean; schedule?: unknown; questions?: unknown },
): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await getPodService().setAgenticBehavior(user.id, slug, next);
    revalidatePath("/dashboard");
  } catch (e) {
    return { error: message(e) };
  }
}

/** App watch on/off for an app pod, from the pod Settings toggle. */
export async function setPodAppWatch(slug: string, on: boolean): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await getPodService().setAppWatch(user.id, slug, on);
    revalidatePath("/dashboard");
  } catch (e) {
    return { error: message(e) };
  }
}

/** Automatic app updates on/off for an app pod, from the pod Settings toggle. */
export async function setPodAppAutoUpdate(slug: string, on: boolean): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await getPodService().setAppAutoUpdate(user.id, slug, on);
    revalidatePath("/dashboard");
  } catch (e) {
    return { error: message(e) };
  }
}

/** "Made with Podway" badge on the pod's public site, from the pod Settings toggle. Cloud only. */
export async function setPodBadge(slug: string, on: boolean): Promise<ActionResult> {
  const user = await requireUser();
  if (editionOss()) return { error: "Not available in self-host." };
  try {
    await getPodService().setBadge(user.id, slug, on);
    revalidatePath(`/dashboard/pods/${slug}`);
  } catch (e) {
    return { error: message(e) };
  }
}

/** Fleet-updates (C): per-pod auto-update opt-out, from the pod Settings toggle. */
export async function setPodAutoUpdate(slug: string, enabled: boolean): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await getPodService().setAutoUpdate(user.id, slug, enabled ? "inherit" : "off");
    revalidatePath("/dashboard");
  } catch (e) {
    return { error: message(e) };
  }
}

/** Fleet-updates (A): the bulk "Update N idle pods". The server decides from ONE plan (control-plane
 * startBulkUpdate, fresh agent signals) and says what it did: the pods it started, and every pod it left
 * with a plain reason. A pod left because it was busy updates by itself once idle. Cloud-only. */
export async function updateIdlePods(): Promise<
  { started: number; slugs: string[]; skipped: { id: string; name: string; reason: UpdateSkipReason }[] } | { error: string }
> {
  if (editionOss()) return { error: "Bulk update is a cloud-only action." };
  const user = await requireUser();
  const pin = process.env.PODWAY_INCUS_IMAGE_DIGEST ?? null;
  const image = process.env.PODWAY_BASE_IMAGE;
  // Full updates need the image; with no pin there are none (Quick updates only).
  if (!image && pin) return { error: "No pod image is configured." };
  try {
    // Each pod takes the same path as its own Update button: behind the image → a full update; only the
    // bundle behind → a Quick update.
    const quick = await bulkBundleTarget().catch(() => null);
    const r = await getPodService().startBulkUpdate(user.id, pin, IDLE_UPDATE_DWELL_MS, image ?? "", { bundle: quick ?? undefined });
    revalidatePath("/dashboard");
    return { started: r.started.length, slugs: r.started, skipped: r.skipped };
  } catch (e) {
    return { error: message(e) };
  }
}

/**
 * Add a second agent (a DIFFERENT type) to a running pod — multi-agent slice 3.
 * The control plane enforces the rules (different type, env-declared, running,
 * owner-scoped, idempotent); this just surfaces the outcome to the cockpit.
 */
export async function addPodAgent(slug: string, agent: string): Promise<ActionResult> {
  const user = await requireUser();
  try {
    await getPodService().addAgent(user.id, slug, agent);
  } catch (e) {
    log.error("add_pod_agent_failed", { userId: user.id, podId: slug, agent, err: e });
    return { error: message(e) };
  }
}

/** Poll target for the cockpit while an image update runs. */
export async function podUpdateProgress(
  slug: string,
): Promise<{
  active: boolean;
  stage: string | null;
  startedAt: string | null;
  error: string | null;
  operation?: import("@podway/shared/pod-operation").PodOperation | null;
  oomLast24h?: number;
}> {
  const user = await requireUser();
  try {
    return await getPodService().podUpdateProgress(user.id, slug);
  } catch {
    return { active: false, stage: null, startedAt: null, error: null };
  }
}


/** Is this link a PUBLIC GitHub project? Used by the "Any public GitHub project" launch form (as the
 * owner types) and again by launchPod (the trust boundary). Unauthenticated GitHub API: a rate limit
 * or outage does not block — the pod's clone then decides. */
export async function checkPublicGithubRepo(link: string): Promise<{ repo: string } | { error: string }> {
  await requireUser();
  const repo = parseGithubRepo(link);
  if (!repo) return { error: "That doesn't look like a link to a GitHub project." };
  try {
    const r = await fetch(`https://api.github.com/repos/${repo}`, {
      headers: { accept: "application/vnd.github+json", "user-agent": "podway" },
      signal: AbortSignal.timeout(6000),
      cache: "no-store",
    });
    if (r.status === 404) return { error: "No public GitHub project at that link." };
    if (!r.ok) return { repo }; // rate-limited / GitHub down — let the clone decide
    const j = (await r.json()) as { full_name?: string; private?: boolean };
    if (j.private) return { error: "That project is private. Use “Your own project” for it." };
    return { repo: j.full_name ?? repo };
  } catch {
    return { repo };
  }
}
