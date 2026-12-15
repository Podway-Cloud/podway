-- Agentic behavior, wake schedule + unanswered questions (owner, 2026-12-03): { schedule, questions } as set in
-- the dashboard dialog (shape: packages/shared/src/wake-schedule.ts). NULL = never saved = the old behaviour
-- (the fixed 20→4 h back-off; questions follow relentless_wake / relentless_autopick). Nullable and additive:
-- old app code never reads it, in both editions.
ALTER TABLE "pods" ADD COLUMN IF NOT EXISTS "relentless_settings" jsonb;
