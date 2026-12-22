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
  // Committed, not yet baked: shown once a pod-base image carries their templates.
  "dify",
  "discourse",
  "signoz",
  // Its compose + engine are baked into pod-base; hidden until an image ships them (then delete this line).
  "formbricks",
]);

/** Catalog wording that differs from an env's manifest title (create-wizard-v1). The manifest title stays
 * (pod cards show it as the pod's type); the catalog, the create screen and the default pod name use this. */
const CATALOG_COPY: Record<string, { title?: string; description?: string; podName?: string }> = {
  "nextjs-starter": { title: "Start from scratch", description: "A new web app for Claude to build", podName: "my web app" },
  "public-project": { podName: "my project" },
  "byo-project": { podName: "my project" },
};

/** An env's catalog title, description and default pod name. */
export function catalogCopy(e: { name: string; title: string; description?: string }): { title: string; description: string; podName: string } {
  const c = CATALOG_COPY[e.name] ?? {};
  const title = c.title ?? e.title;
  return { title, description: c.description ?? e.description ?? "", podName: c.podName ?? `my ${title}` };
}
