import "server-only";
import type { BoxInfo } from "./boxes";
import { customDomainService } from "./custom-domain-service";
import {
  PodService,
  BillingService,
  DrizzlePodStore,
  DrizzleSecretStore,
  SecretVault,
  FetchMemory,
} from "@podway/control-plane";
import { createAppDb } from "@podway/db";
import { credKeyFromEnv } from "@podway/shared/crypto";
import {
  FakeProvider,
  LocalProvider,
  ProviderError,
  IncusProvider,
  IncusApi,
  isIncusConfigured,
  loadIncusBoxes,
  parseNewPodBoxes,
  type SandboxProvider,
  type HostCapacity,
} from "@podway/provider";
import { getEnvironmentsRoot } from "./environments";

/** Test/e2e: in-memory provider instead of Fly. */
function isFakeProvider(): boolean {
  return process.env.PODWAY_FAKE_PROVIDER === "1";
}

/** OSS / self-host: pods run as local (or ssh://) Docker containers instead of on Fly. */
function isLocalProvider(): boolean {
  return process.env.PODWAY_LOCAL_PROVIDER === "1";
}

/** Pod provisioning requires a Fly token (or the fake/local provider). */
export function isProvisioningEnabled(): boolean {
  return isFakeProvider() || isLocalProvider() || Boolean(process.env.FLY_API_TOKEN);
}

/**
 * Self-host preview URL for a pod: the container's `:3000` published to a host port,
 * e.g. `http://127.0.0.1:<port>` (or the remote host for an ssh:// any-VM). Cloud derives
 * previews from PODWAY_PREVIEW_BASE instead; this fills the gap so the self-host cockpit can
 * actually open the running dev server. Returns null when not local, or the pod isn't running /
 * hasn't published the port yet.
 */
export async function localPreviewUrl(slug: string): Promise<string | null> {
  if (!isLocalProvider()) return null;
  try {
    // publishedAddress (not podAddress): the link is for the BROWSER, so it must be the host
    // port mapping even when the control plane runs inside the compose network.
    return await new LocalProvider().publishedAddress(slug, 3000);
  } catch {
    return null;
  }
}

/** The Docker host's compute + what podway pods have reserved, for the self-host size picker.
 * Null when not in local-provider mode or docker can't be reached. (self-host-pod-sizing task 2.2) */
export async function hostCapacity(): Promise<HostCapacity | null> {
  if (!isLocalProvider()) return null;
  try {
    return await new LocalProvider().hostCapacity();
  } catch {
    return null;
  }
}

/** The digest of the pod-base image currently pulled on the host — a pod on a different digest has
 * an update available. Null in cloud / when docker is unreachable. (self-host update detection) */
export async function latestPodImageDigest(): Promise<string | null> {
  if (!isLocalProvider()) return null;
  try {
    return (await new LocalProvider().latestImageDigest()) ?? null;
  } catch {
    return null;
  }
}

/** Stand-in provider used before Fly is wired — reads go through the store, writes are refused. */
class DisabledProvider implements SandboxProvider {
  private nope(): never {
    throw new ProviderError("pod provisioning is not enabled", "unsupported");
  }
  async createPod() {
    return this.nope();
  }
  async getPod() {
    return this.nope();
  }
  async listPods() {
    return [];
  }
  async exec() {
    return this.nope();
  }
  async sleep() {
    return this.nope();
  }
  async wake() {
    return this.nope();
  }
  async setKeepAwake() {
    return this.nope();
  }
  async resize() {
    return this.nope();
  }
  async fetchMetrics() {
    return null;
  }
  async previewShot() {
    return null;
  }
  async githubStatus() {
    return { connected: false, login: null };
  }
  async secretRequests() {
    return [];
  }
  async removeSecretRequest(): Promise<never> {
    return this.nope();
  }
  async setGithubToken() {
    return this.nope();
  }
  async listRepos() {
    return [];
  }
  async cloneRepo(): Promise<never> {
    return this.nope();
  }
  async clearGithubToken(): Promise<never> {
    return this.nope();
  }
  async podHealth(): Promise<never> {
    return this.nope();
  }
  async setCodexRc(): Promise<never> {
    return this.nope();
  }
  async sendAgentInput(): Promise<never> {
    return this.nope();
  }
  async runDoctor(): Promise<never> {
    return this.nope();
  }
  async podReport(): Promise<never> {
    return this.nope();
  }
  async codexPair(): Promise<never> {
    return this.nope();
  }
  async codexRcActive(): Promise<never> {
    return this.nope();
  }
  async snapshot() {
    return this.nope();
  }
  async destroy() {
    return this.nope();
  }
  async endpoint() {
    return this.nope();
  }
  async podAddress() {
    return this.nope();
  }
  async agentReady() {
    return false;
  }
  async agentIdleMs() {
    return null;
  }
  async agentSessionUrl() {
    return null;
  }
  async updateImage() {
    return this.nope();
  }
  async agentStatus() {
    return null;
  }
  async injectSecrets() {
    return this.nope();
  }
}

/** Per-pod app-secret vault (pod-secrets), keyed by PODWAY_CRED_KEY. */
function secretVault(db = createAppDb()): SecretVault | undefined {
  if (!process.env.PODWAY_CRED_KEY) return undefined;
  return new SecretVault(new DrizzleSecretStore(db), credKeyFromEnv());
}

// The fake provider holds pod state in memory, so it must be a singleton across
// requests — otherwise a pod launched in one request is "not found" in the next.
// Stored on globalThis (not a module `let`) because Next runs server actions and
// page renders in SEPARATE module graphs, so a module-level singleton wouldn't be
// shared between e.g. the wake action and the dashboard render.
const fakeKey = Symbol.for("podway.fakeProvider");
type FakeGlobal = typeof globalThis & { [fakeKey]?: FakeProvider };

function chooseProvider(): SandboxProvider {
  if (isFakeProvider()) {
    const g = globalThis as FakeGlobal;
    g[fakeKey] ??= new FakeProvider({ agentEndpoint: process.env.PODWAY_FAKE_AGENT_ENDPOINT, agentInputEndpoint: process.env.PODWAY_FAKE_AGENT_INPUT });
    return g[fakeKey];
  }
  if (isLocalProvider()) return new LocalProvider(); // stateless (queries Docker) — no singleton needed
  // Cloud runs Incus only. The Fly provider was deleted on 2026-09-04 (its app and registry no
  // longer exist); the base here is a read-only stand-in and Incus is wired in below.
  return new DisabledProvider();
}

/** Server-only PodService: app DB always, real/fake provider + secret vault.
 * Incus joins the provider map only when PODWAY_INCUS_URL is set (never in fake
 * mode); PODWAY_DEFAULT_PROVIDER flips where NEW pods land (infra-strategy M1). */
/** Every Incus box as the web shows it (multi-box-us): [] on fake/self-host/unconfigured. Admin pages and the
 * admin launch-on-box pick read this; one box ⇒ one entry. */
export function incusBoxList(): BoxInfo[] {
  if (isFakeProvider() || isLocalProvider() || !isIncusConfigured()) return [];
  try {
    return loadIncusBoxes().map((b) => ({ name: b.name, region: b.config.region, ramGb: b.ramGb }));
  } catch {
    return [];
  }
}

export function getPodService(): PodService {
  const db = createAppDb();
  const store = new DrizzlePodStore(db);
  const base = chooseProvider();
  const localMode = isLocalProvider();
  // OSS self-host runs one provider named "local"; cloud runs "incus" only.
  const providers: Record<string, SandboxProvider> = localMode ? { local: base } : {};
  // One provider per Incus box: "incus" (box 1) plus "incus-<id>" per PODWAY_INCUS_BOXES (multi-box-us).
  const boxes = !isFakeProvider() && !localMode && isIncusConfigured() ? loadIncusBoxes() : [];
  for (const b of boxes) providers[b.name] = new IncusProvider(new IncusApi(b.client), b.config);
  const defaultProviderName = process.env.PODWAY_DEFAULT_PROVIDER ?? (localMode ? "local" : "incus");
  const svc = new PodService(providers[defaultProviderName] ?? base, store, {
    environmentsRoot: getEnvironmentsRoot(),
    secretVault: secretVault(db),
    // An image update also puts the current app bundle on (the same rule as the pod's Quick update).
    // Dynamic import: bundle-update reads the manifests, which must not load with this module.
    latestBundleFor: async (p) => (await (await import("./bundle-update")).pendingBundleUpdate(p))?.delivery ?? null,
    // A deleted pod takes its custom domains with it (cert revoked, hostname freed).
    onPodDestroyed: (pod) => customDomainService().removeForPod(pod.id, pod.name),
    // The resume already raised the bill to a running pod's price; it is suspended again.
    onResumeFailed: async (pod) => (await import("./billing-sync")).syncOwnerBilling(pod.ownerId),
    boxRamGb: Number(process.env.PODWAY_BOX_RAM_GB) || undefined,
    boxRamGbByProvider: Object.fromEntries(boxes.flatMap((b) => (b.ramGb ? [[b.name, b.ramGb]] : []))),
    // Box ids or provider names ("phx,incus" = new accounts to Phoenix, box 1 as overflow); unknown ⇒ throws.
    newPodBoxes: boxes.length ? parseNewPodBoxes(process.env, boxes) : undefined,
    providers,
    defaultProviderName,
    // Shared fetch memory: pods report what they learned on the reconcile poll and
    // get the fleet's plan back on the same pass.
    fetchMemory: new FetchMemory(db),
  });
  ensureProvisioner();
  return svc;
}

/** The billing service (Phase 2). Cloud-only; every caller also gates on `stripeConfigured()`. */
export function getBillingService(): BillingService {
  return new BillingService(createAppDb());
}

/**
 * Start the durable-provisioning worker once, in this (long-lived, Node) web
 * process — the home of launchPod and every pod control, so its provider is the
 * single lifecycle authority (docs/runbooks/durable-provisioning-plan.md). Kicked off
 * lazily on the first getPodService() call (a page render or server action)
 * rather than from instrumentation.ts, which the bundler compiles for the edge
 * runtime and can't resolve the pg driver there. Multiple web instances are fine
 * — the DB lease makes claims exclusive.
 */
const provisionerKey = Symbol.for("podway.provisioner");
type ProvisionerGlobal = typeof globalThis & { [provisionerKey]?: boolean };
function ensureProvisioner(): void {
  const g = globalThis as ProvisionerGlobal;
  const intervalMs = Number(process.env.PODWAY_PROVISION_INTERVAL_MS ?? 4000);
  if (g[provisionerKey] || intervalMs <= 0) return;
  g[provisionerKey] = true;
  let running = false;
  setInterval(() => {
    if (running) return; // never overlap ticks
    running = true;
    void getPodService()
      .provisionPending()
      .catch(() => undefined)
      .finally(() => {
        running = false;
      });
  }, intervalMs).unref?.();
}
