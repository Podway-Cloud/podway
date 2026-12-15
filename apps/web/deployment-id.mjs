/**
 * The deploymentId for Next's version-skew protection. Each web build gets its own id (the git commit,
 * passed as NEXT_DEPLOYMENT_ID by scripts/deploy-app.sh and the self-host image workflow). A tab
 * opened before a deploy then does a full reload on its next navigation instead of erroring with
 * "Failed to find Server Action" / "router state header could not be parsed" (v329, 2026-11-06).
 * A production build without the variable falls back to a build timestamp — never empty, so skew
 * protection can't be silently off. Dev has none (every dev restart would reload open tabs).
 */
export function resolveDeploymentId(env = process.env, now = Date.now()) {
  const id = env.NEXT_DEPLOYMENT_ID?.trim();
  if (id) return id;
  return env.NODE_ENV === "production" ? `build-${now}` : undefined;
}
