-- Bulk update honesty (2026-11-12): a pod the owner's "Update idle pods" skipped as busy updates as soon as
-- it is idle. One nullable column, cloud only in use; self-host never sets it. Backward-compatible.
ALTER TABLE "pods" ADD COLUMN IF NOT EXISTS "update_when_idle_since" timestamp;
