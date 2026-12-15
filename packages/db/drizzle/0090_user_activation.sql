-- Activation funnel (2026-12): the owner's first dashboard visit 20 h+ after sign-up, and the one
-- "your pod is waiting" reminder email (at most once per user: the claim sets it before sending).
-- Additive and nullable: old code ignores them.
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "day2_visit_at" timestamp;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "stall_reminder_at" timestamp;
