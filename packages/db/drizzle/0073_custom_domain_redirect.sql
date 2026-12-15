-- Bare domain + www on one pod (owner, 2026-10-18): the second name of a pair redirects (308) to the main
-- hostname. Additive + nullable: old code ignores it, every existing domain keeps serving its pod.
ALTER TABLE "custom_domains" ADD COLUMN IF NOT EXISTS "redirect_to" text;
