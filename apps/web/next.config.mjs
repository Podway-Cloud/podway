import { fileURLToPath } from "node:url";
import path from "node:path";
import { createMDX } from "fumadocs-mdx/next";
import { resolveDeploymentId } from "./deployment-id.mjs";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  // Version-skew protection: an old tab reloads instead of erroring after a deploy (deployment-id.mjs).
  deploymentId: resolveDeploymentId(),
  // Next 16 `next dev` writes an AGENTS.md block when it detects an AI agent (always, on a pod). It is an
  // untracked file the deploy guard refuses, and our agents follow the repo's own CLAUDE.md — so off.
  agentRules: false,
  // Trace workspace packages (e.g. @podway/db) into the standalone bundle.
  outputFileTracingRoot: repoRoot,
  // The blog title cards read their fonts from disk (app/blog/[slug]/og/card.tsx); file tracing
  // cannot see a runtime readFile path, so ship the .woff files with every blog route explicitly.
  outputFileTracingIncludes: { "/blog/**/*": ["./app/blog/*/og/*.woff"] },
  transpilePackages: ["@podway/db"],
  // pglite ships wasm + fs access, and pg does a conditional require('fs') that
  // Next's bundler can't resolve (it broke the instrumentation entry that boots
  // the provisioner). Keep both external so they load via node require at runtime.
  serverExternalPackages: ["@electric-sql/pglite", "pg"],
  // Analytics is proxied through our own origin so ad-blockers don't silently drop
  // it (and so the browser never talks to a third-party host directly).
  // /pricing (the old dev-pod plans page) is gone — owner, 2026-10-08. Old links land on the
  // landing's pricing section instead of a 404.
  async redirects() {
    return [
      { source: "/pricing", destination: "/#pricing", permanent: true },
      // /apps + /radar removed (owner, 2026-10-08). The apps that have a /host/<slug> page now (2026-11-15)
      // move there for good (301); every other /apps link still lands on the landing's app list (307).
      // Keep this slug list in step with HOST_APPS (lib/host-pages.ts) — e2e/host-pages.spec.ts checks it.
      { source: "/apps/:slug(listmonk|vaultwarden|paperless-ngx|open-webui|librechat|anythingllm|openclaw|hermes-agent|uptime-kuma|checkmate|kroki|password-pusher|headscale)", destination: "/host/:slug", statusCode: 301 },
      { source: "/apps", destination: "/#apps", permanent: false },
      { source: "/apps/:slug", destination: "/#apps", permanent: false },
      { source: "/radar", destination: "/", permanent: false },
      // The agent-computer landing has its own short address (owner, 2026-10-12).
      { source: "/preview/landing/agent-computer", destination: "/agent-computer", permanent: true },
      // Docs pages merged in the 2026-11 docs audit.
      { source: "/docs/capabilities", destination: "/docs", permanent: true },
      { source: "/docs/core-concepts/environments-and-skills", destination: "/docs/getting-started", permanent: true },
      // Docs v2 (2026-11-24): pages that moved. e2e/docs-theme.spec.ts checks each one.
      { source: "/docs/claude-apps", destination: "/docs/working-with-ai", permanent: true },
      { source: "/docs/core-concepts/billing", destination: "/docs/billing", permanent: true },
      // Blog posts merged or removed in the 2026-11-17 rewrite (e2e/blog.spec.ts checks each one).
      { source: "/blog/claude-code-on-a-server", destination: "/blog/claude-code-vps-tmux-vs-podway", statusCode: 301 },
      { source: "/blog/claude-scheduled-task-skipped-laptop-sleep", destination: "/blog/claude-code-scheduled-tasks-overnight", statusCode: 301 },
      { source: "/blog/run-claude-code-in-the-cloud", destination: "/blog/claude-code-cloud-sessions-vs-always-on-computer", statusCode: 301 },
      { source: "/blog/reach-your-coding-agent-from-your-phone", destination: "/blog/approve-claude-code-permissions-from-phone", statusCode: 301 },
    ];
  },
  // The "Made with Podway" badge script, loaded cross-site by public pod pages (gateway injection).
  // An hour fresh + a day stale-while-revalidate: cheap for visitors, a copy fix still lands same day.
  async headers() {
    return [
      {
        source: "/badge.js",
        headers: [
          { key: "Cache-Control", value: "public, max-age=3600, stale-while-revalidate=86400" },
          { key: "Cross-Origin-Resource-Policy", value: "cross-origin" },
        ],
      },
    ];
  },
  async rewrites() {
    return [
      {
        source: "/ingest/static/:path*",
        destination: "https://us-assets.i.posthog.com/static/:path*",
      },
      {
        source: "/ingest/array/:path*",
        destination: "https://us-assets.i.posthog.com/array/:path*",
      },
      {
        source: "/ingest/:path*",
        destination: "https://us.i.posthog.com/:path*",
      },
    ];
  },
  // Required by the /ingest proxy above: Next would otherwise 308 PostHog's
  // trailing-slash paths and the redirect loses the POST body. This is app-wide, so
  // it is here deliberately rather than as an unexplained flag — our own routes do
  // not depend on trailing-slash redirects.
  skipTrailingSlashRedirect: true,
};

const withMDX = createMDX();

export default withMDX(nextConfig);
