import { ProviderError } from "../types.js";
import type { IncusConfig } from "./provider.js";
import type { IncusClientOptions } from "./http-client.js";

/**
 * Env-driven Incus wiring (infra-strategy.md M1). The provider is only
 * constructed when PODWAY_INCUS_URL is set — Fly-only deployments never touch
 * this. Cert/key are PEM contents (Fly secrets carry multiline values fine).
 */

export function isIncusConfigured(env = process.env): boolean {
  return Boolean(env.PODWAY_INCUS_URL);
}

export function loadIncusClientOptions(env = process.env): IncusClientOptions {
  const baseUrl = env.PODWAY_INCUS_URL;
  const clientCertPem = env.PODWAY_INCUS_CLIENT_CERT;
  const clientKeyPem = env.PODWAY_INCUS_CLIENT_KEY;
  if (!baseUrl || !clientCertPem || !clientKeyPem) {
    throw new ProviderError(
      "PODWAY_INCUS_URL, PODWAY_INCUS_CLIENT_CERT and PODWAY_INCUS_CLIENT_KEY are all required",
      "invalid",
    );
  }
  return { baseUrl, clientCertPem, clientKeyPem, project: env.PODWAY_INCUS_PROJECT ?? "default" };
}

export function loadIncusConfig(env = process.env): IncusConfig {
  return {
    // The POOL is genuinely still named `podbay` on the box and always will be — Incus has no
    // `storage rename`, and recreating it means moving every pod's home volume. Not a leftover.
    pool: env.PODWAY_INCUS_POOL ?? "podbay",
    imageAlias: env.PODWAY_INCUS_IMAGE_ALIAS ?? "pod-base",
    // Fingerprint printed by scripts/incus/build-image.sh at publish time.
    imageDigest: env.PODWAY_INCUS_IMAGE_DIGEST ?? "",
    region: env.PODWAY_INCUS_REGION ?? "hetzner-eu",
    agentPort: Number(env.PODWAY_INCUS_AGENT_PORT ?? 8080),
    cpus: Number(env.PODWAY_INCUS_POD_CPUS ?? 2),
    memoryGb: Number(env.PODWAY_INCUS_POD_MEMORY_GB ?? 4),
    homeVolumeGb: Number(env.PODWAY_INCUS_POD_HOME_GB ?? 10),
    // Floor 10: the image itself is 10 GiB, Incus refuses a smaller root. Unset/garbage → 20.
    rootDiskGb: Math.max(10, Number(env.PODWAY_INCUS_POD_ROOT_GB) || 20),
  };
}

/** One Incus box: its provider name (the `pods.provider` value), API client, pod config and its
 * overcommit ceiling (undefined = no box gate). */
export interface IncusBox {
  name: string;
  client: IncusClientOptions;
  config: IncusConfig;
  ramGb?: number;
}

/**
 * Every configured Incus box (multi-box-us). Box 1 is "incus" and reads PODWAY_INCUS_* plus
 * PODWAY_BOX_RAM_GB, exactly as before. More boxes are listed in PODWAY_INCUS_BOXES (comma list of
 * ids, e.g. "phx") and become provider "incus-<id>": PODWAY_INCUS_<ID>_URL is required; _CLIENT_CERT,
 * _CLIENT_KEY and _REGION fall back to box 1 (one client cert trusted by every box); _RAM_GB is that
 * box's own ceiling; _BUNDLE_URL is where its pods fetch app bundles (its own podbay-bundles; unset ⇒
 * PODWAY_BUNDLE_BASE_URL, box 1's). Image alias/digest, pool and pod defaults are shared: every box gets the same image.
 * Unset PODWAY_INCUS_URL ⇒ no boxes (self-host / fake).
 */
export function loadIncusBoxes(env = process.env): IncusBox[] {
  if (!isIncusConfigured(env)) return [];
  const client = loadIncusClientOptions(env);
  const config = loadIncusConfig(env);
  const boxes: IncusBox[] = [{ name: "incus", client, config, ramGb: Number(env.PODWAY_BOX_RAM_GB) || undefined }];
  for (const id of (env.PODWAY_INCUS_BOXES ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)) {
    if (!/^[a-z0-9]+$/.test(id)) throw new ProviderError(`PODWAY_INCUS_BOXES: bad box id "${id}" (a-z, 0-9)`, "invalid");
    const k = (s: string) => env[`PODWAY_INCUS_${id.toUpperCase()}_${s}`];
    const baseUrl = k("URL");
    if (!baseUrl) throw new ProviderError(`PODWAY_INCUS_${id.toUpperCase()}_URL is required for box "${id}"`, "invalid");
    boxes.push({
      name: `incus-${id}`,
      client: { ...client, baseUrl, clientCertPem: k("CLIENT_CERT") ?? client.clientCertPem, clientKeyPem: k("CLIENT_KEY") ?? client.clientKeyPem },
      config: { ...config, region: k("REGION") ?? config.region, bundleBaseUrl: k("BUNDLE_URL") },
      ramGb: Number(k("RAM_GB")) || undefined,
    });
  }
  return boxes;
}

/** PODWAY_NEW_POD_BOXES as provider names: a box id ("phx") or provider name ("incus-phx", "incus") both work,
 * so `phx,incus` means Phoenix first, box 1 when Phoenix is full. An entry naming no configured box is
 * dropped with an error log (not thrown: a typo must not take every page down); none left ⇒ box 1.
 * Unset/empty ⇒ undefined (box 1). */
export function parseNewPodBoxes(
  env: Record<string, string | undefined>,
  boxes: { name: string }[],
  warn: (msg: string) => void = (m) => console.error(m),
): string[] | undefined {
  const raw = (env.PODWAY_NEW_POD_BOXES ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const out = raw.flatMap((s) => {
    const name = boxes.some((b) => b.name === s) ? s : `incus-${s}`;
    if (boxes.some((b) => b.name === name)) return [name];
    warn(`PODWAY_NEW_POD_BOXES: no box "${s}" — ignored`);
    return [];
  });
  return out.length ? out : undefined;
}
