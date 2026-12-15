-- "Made with Podway" badge (owner, 2026-10-28): the gateway adds a small badge to a public pod's HTML
-- pages. NULL = default by plan (free pod → on, paid pod → off); true/false = the owner's choice.
-- Nullable, no default: additive and safe for old app code during a rollout (both editions).
ALTER TABLE "pods" ADD COLUMN IF NOT EXISTS "badge" boolean;
