import "server-only";

/** Apps committed + baked but NOT offered (catalog, landing lineup). One list for all. */
export const HIDDEN_APPS = new Set([
  "excalidraw",
  "code-server",
  "it-tools",
  "filebrowser",
  "homepage",
  "wikijs",
  // Not owner-curation: firefly-iii is committed + baked but fails restart-survival on a
  // hard pod reboot (storage-perms corruption). Hidden until fixed + re-smoked. See 0audit.md.
  "firefly-iii",
  // Baked in 0.8.164, but its first-boot smoke failed (22 Dec 2026): the first Redis call timed out and setup
  // tries the owner sign-up once. Hidden until setup retries it and a scratch-pod smoke passes.
  "formbricks",
  // Nobody can sign in on a new pod: Outline has no password accounts, it needs Google, Slack or OIDC keys first.
  // One person lost 1.5 h on it (26 Dec 2026). Hidden until the pod page guides that setup.
  "outline",
  // New (28 Dec 2026). Hidden until an image bakes it and the owner has tried a real chat on a pod.
  "hermes-agent",
]);

/** "Popular apps" on Create a pod: the apps most people started in the 30 days to 2026-12-28.
 * ponytail: a hand-kept list; count pod_events instead if it goes stale often. */
export const POPULAR_APPS = ["uptime-kuma", "stirling-pdf", "open-webui", "umami", "openclaw", "gitea"];

/** Catalog wording that differs from an env's manifest title (create-wizard-v1). The manifest title stays
 * (pod cards show it as the pod's type); the catalog, the create screen and the default pod name use this. */
const CATALOG_COPY: Record<string, { title?: string; description?: string; podName?: string; short?: string }> = {
  "nextjs-starter": { title: "Start from scratch", description: "A new web app for Claude to build", podName: "my web app", short: "A new web app for Claude to build" },
  "public-project": { podName: "my project", short: "Paste a link, no account needed" },
  "byo-project": { podName: "my project", short: "Bring a repo from your GitHub" },
};

/** One short line for a workspace's row on Create a pod. */
export const catalogShort = (e: { name: string; description?: string }): string => CATALOG_COPY[e.name]?.short ?? e.description ?? "";

/** An env's catalog title, description and default pod name. */
export function catalogCopy(e: { name: string; title: string; description?: string }): { title: string; description: string; podName: string } {
  const c = CATALOG_COPY[e.name] ?? {};
  const title = c.title ?? e.title;
  return { title, description: c.description ?? e.description ?? "", podName: c.podName ?? `my ${title}` };
}
