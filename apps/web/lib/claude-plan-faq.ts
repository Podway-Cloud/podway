/**
 * The one answer to "Do I need a Claude plan?", shown word for word on the home page, every /host/* page,
 * /business and /agent-computer (QA review F13, 2026-11-23). Facts: an app pod has no Connect step and runs
 * with Claude "Not connected · Optional" (openspec/specs/dashboard "An app pod opens on its running app;
 * Claude is optional"); the host pages' AI admin line is "Optional: connect your own Claude Pro/Max or Codex
 * plan"; a "start from scratch" pod keeps the Claude Connect step.
 */
export const CLAUDE_PLAN_FAQ = {
  q: "Do I need a Claude plan?",
  a: "Not for an app: it runs without one. Connect your own Claude Pro or Max plan, or a ChatGPT plan for Codex, and you also get an AI admin that handles big upgrades and helps fix problems. A Claude Code pod (one you start from scratch) needs a Claude plan, such as Pro or Max. Podway adds no markup.",
} as const;
