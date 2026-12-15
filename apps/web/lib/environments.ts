import "server-only";
import { promises as fs } from "node:fs";
import path from "node:path";
import { validateEnvironment, resolveWithConfig } from "@podway/shared";

export interface DeclaredSecret {
  key: string;
  description: string | null;
  required: boolean;
  /** Optional https link to where to obtain this value (provider's keys page). */
  url: string | null;
}

/** A one-line summary of what a pod comes with, derived from the env (not authored). */
export interface Capability {
  agents: string[]; // display names, e.g. "Claude Code"
  base: string; // "devcontainer" | "image (…)" | "dockerfile"
  webFetch: boolean;
  secretCount: number;
  requiredSecretCount: number;
}

export interface EnvLifecycle {
  default: string;
  locked: boolean;
}

export interface CatalogEntry {
  /** Stable kebab-case id (used in URLs / ?env=). */
  name: string;
  /** Human display name for the catalog; falls back to `name` when unset. */
  title: string;
  /** `workspace` = an open-ended coding env shown in the "Workspaces" tab; `app` = a self-hosted app;
   * `playbook` = an outcome tile, currently hidden. (The former `engine` kind is normalized to
   * `workspace` on read.) */
  kind: "playbook" | "workspace" | "app";
  /** The smallest pod size this env's stack runs on; the picker floors to it. Absent = global default. */
  minSize?: "mini" | "s" | "m" | "l" | "xl";
  /** A one-line size hint shown under the launch size picker (manifest `sizeNote`). */
  sizeNote?: string;
  description: string;
  /** Longer description (2-3 sentences) for the new-pod page; falls back to `description`. */
  descriptionLong: string;
  author: string | null;
  /** The app's upstream source repo (GitHub), shown as a link on the card. Null when unset. */
  sourceUrl: string | null;
  /** The app's own website / live demo — the card links the app NAME here. Null when unset. */
  siteUrl: string | null;
  /** Logo filename under public/selfhost-apps/ (e.g. "memos.png"); null → default "<name>.svg". */
  logo: string | null;
  tags: string[];
  /** Secrets the env declares — drives the launch dialog's required fields. */
  secrets: DeclaredSecret[];
  capability: Capability;
  /** Lifecycle policy: the env default and whether it's locked (drives the picker). */
  lifecycle: EnvLifecycle;
}

/** Canonical catalog kind. `engine` is the DEPRECATED former name for `workspace` — accepted from old
 * / external env definitions and normalized here, so nothing downstream ever sees `engine`. Unmarked
 * envs default to `playbook` (a hidden tile), matching the schema default. */
function normalizeKind(raw: "playbook" | "engine" | "workspace" | "app" | undefined): "playbook" | "workspace" | "app" {
  if (raw === "engine") return "workspace";
  return raw ?? "playbook";
}

function normalizeLifecycle(raw: unknown): EnvLifecycle {
  if (!raw) return { default: "auto", locked: false };
  if (typeof raw === "string") return { default: raw, locked: false };
  const o = raw as { default?: string; locked?: boolean };
  return { default: o.default ?? "auto", locked: o.locked ?? false };
}

/** Full pitch for one env's detail page — the capability summary plus the wired
 * `.claude` layer (skills + rules), derived from the resolved env. */
export interface EnvironmentDetail extends CatalogEntry {
  network: string;
  skills: string[];
  rules: string[];
  /** Env intentionally accepts a BYO GitHub repo at launch (gates the picker). */
  byoRepo: boolean;
  /** Env opens any public GitHub project by link (gates the link field). */
  publicRepo: boolean;
  /** Raw agent CLI ids the env declares (e.g. ["claude-code"]) — the launch agent
   * picker's options (multi-agent-plan.md slice 3). `agents` above is the display form. */
  agentIds: string[];
  /** The app's generated first sign-in (manifest `signIn`): which secret holds it and the user to sign
   * in as (null = password alone). Null when the env generates none. */
  signIn: { key: string; user: string | null } | null;
}

const AGENT_LABELS: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex" };

function agentLabels(agents: readonly string[]): string[] {
  return agents.map((a) => AGENT_LABELS[a] ?? a);
}

function baseKind(base: { image?: string; dockerfile?: string; devcontainer?: string }): string {
  if (base.devcontainer) return "devcontainer";
  if (base.dockerfile) return "dockerfile";
  if (base.image) return `image (${base.image})`;
  return "custom";
}

function toDeclaredSecrets(
  secrets:
    | { key: string; description?: string | null; required?: boolean; url?: string | null; generate?: boolean }[]
    | undefined,
): DeclaredSecret[] {
  // A `generate: true` secret is made by Podway at creation, so the launch form never asks for it.
  return (secrets ?? []).filter((s) => !s.generate).map((s) => ({
    key: s.key,
    description: s.description ?? null,
    required: s.required ?? false,
    url: s.url ?? null,
  }));
}

/** Where the first-party environments live at runtime. */
export function getEnvironmentsRoot(): string {
  return (
    process.env.PODWAY_ENVIRONMENTS_ROOT ?? path.join(process.cwd(), "..", "..", "environments")
  );
}

/** Read the environment catalog: valid environments with display metadata. Skips invalid dirs. */
export async function listEnvironments(root = getEnvironmentsRoot()): Promise<CatalogEntry[]> {
  let names: string[];
  try {
    names = (await fs.readdir(root, { withFileTypes: true }))
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return [];
  }
  const out: CatalogEntry[] = [];
  for (const name of names) {
    let yaml: string;
    try {
      yaml = await fs.readFile(path.join(root, name, "podway.yaml"), "utf8");
    } catch {
      continue; // not an environment
    }
    const result = validateEnvironment(yaml);
    if (!result.ok || !result.value) continue;
    const env = result.value;
    const meta = env.metadata ?? {};
    const secrets = toDeclaredSecrets(env.secrets);
    out.push({
      name: env.name,
      title: meta.title ?? env.name,
      kind: normalizeKind(env.kind),
      minSize: env.minSize,
      description: meta.description ?? "",
      descriptionLong: meta.descriptionLong ?? meta.description ?? "",
      author: meta.author ?? null,
      sourceUrl: meta.sourceUrl ?? null,
      siteUrl: meta.siteUrl ?? null,
      logo: meta.logo ?? null,
      tags: meta.tags ?? [],
      secrets,
      capability: {
        agents: agentLabels(env.agents ?? []),
        base: baseKind(env.base ?? {}),
        webFetch: env.capabilities.webFetch.enabled,
        secretCount: secrets.length,
        requiredSecretCount: secrets.filter((s) => s.required).length,
      },
      lifecycle: normalizeLifecycle(env.lifecycle),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Resolve one env to its full detail pitch, or null if unknown/invalid. */
export async function getEnvironmentDetail(
  name: string,
  root = getEnvironmentsRoot(),
): Promise<EnvironmentDetail | null> {
  // Guard against traversal — env names are single path segments.
  if (!name || name.includes("/") || name.includes("..")) return null;
  const dir = path.join(root, name);
  let yaml: string;
  try {
    yaml = await fs.readFile(path.join(dir, "podway.yaml"), "utf8");
  } catch {
    return null;
  }
  const result = validateEnvironment(yaml);
  if (!result.ok || !result.value) return null;
  const meta = result.value.metadata ?? {};

  let resolved;
  try {
    resolved = await resolveWithConfig(dir);
  } catch {
    return null;
  }
  const secrets = toDeclaredSecrets(resolved.secrets);
  const signInSecret = resolved.secrets.find((s) => s.generate && s.signIn);
  // Derive skill + rule names from the wired .claude layer paths.
  const files = resolved.claudeConfig?.files ?? [];
  const skills = files
    .map((f) => f.match(/^\.claude\/skills\/([^/]+)\/SKILL\.md$/i)?.[1])
    .filter((s): s is string => !!s);
  const rules = files
    .map((f) => f.match(/^\.claude\/rules\/([^/]+)\.md$/i)?.[1])
    .filter((s): s is string => !!s);

  return {
    name: resolved.name,
    title: meta.title ?? resolved.name,
    kind: normalizeKind(result.value.kind),
    minSize: result.value.minSize,
    sizeNote: result.value.sizeNote,
    description: meta.description ?? "",
    descriptionLong: meta.descriptionLong ?? meta.description ?? "",
    author: meta.author ?? null,
    sourceUrl: meta.sourceUrl ?? null,
    siteUrl: meta.siteUrl ?? null,
    logo: meta.logo ?? null,
    tags: meta.tags ?? [],
    secrets,
    capability: {
      agents: agentLabels(resolved.agents ?? []),
      base: baseKind(resolved.base ?? {}),
      webFetch: resolved.capabilities.webFetch.enabled,
      secretCount: secrets.length,
      requiredSecretCount: secrets.filter((s) => s.required).length,
    },
    lifecycle: { default: resolved.lifecycle.default, locked: resolved.lifecycle.locked },
    network: resolved.network?.policy ?? "full",
    skills,
    rules,
    byoRepo: resolved.byoRepo,
    publicRepo: resolved.publicRepo,
    agentIds: [...(resolved.agents ?? [])],
    signIn: signInSecret ? { key: signInSecret.key, user: signInSecret.signIn!.user } : null,
  };
}
