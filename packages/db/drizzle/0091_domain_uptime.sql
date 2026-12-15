-- Custom-domain uptime (2026-12-03): the owner's check path + expected status, and the gateway watch's own state
-- (last check, failure run, open incident, 24 h history). Nullable; old code never reads them. Cloud only in use
-- (self-host has no custom domains).
ALTER TABLE "custom_domains" ADD COLUMN IF NOT EXISTS "uptime_path" text;--> statement-breakpoint
ALTER TABLE "custom_domains" ADD COLUMN IF NOT EXISTS "uptime_expect_status" integer;--> statement-breakpoint
ALTER TABLE "custom_domains" ADD COLUMN IF NOT EXISTS "uptime" jsonb;
