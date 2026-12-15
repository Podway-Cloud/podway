-- First-touch referrer + landing path on the account (GTM, 2026-11-25: which channel a sign-up came from).
-- Additive and nullable: old code ignores them; set once at sign-in (WHERE first_touch_path IS NULL).
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "first_touch_referrer" text;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "first_touch_path" text;
