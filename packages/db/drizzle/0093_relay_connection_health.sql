-- Relay health reports (relay 0.2.8+, 2026-12-06): the latest { version, rssMb, uptimeSec, restarts,
-- lastExitReason, at } a connected relay sent, for the owner's and admin's relay views ("memory high",
-- "outdated"). Nullable and additive: NULL = no report (a relay older than 0.2.8); old app code never
-- reads it, in both editions.
ALTER TABLE "relay_connections" ADD COLUMN IF NOT EXISTS "health" jsonb;
