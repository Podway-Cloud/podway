-- Automatic app updates (2026-11-15): once a week, at night, the gateway applies a SAFE app version with
-- snapshot + auto-rollback (app-auto-update.ts). On by default; the owner can switch it off per pod.
-- Additive and backward-compatible: old code never reads these columns.
ALTER TABLE "pods" ADD COLUMN IF NOT EXISTS "app_auto_update" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "pods" ADD COLUMN IF NOT EXISTS "app_update_checked_at" timestamp;
