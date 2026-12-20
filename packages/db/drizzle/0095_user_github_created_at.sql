-- Free-pod abuse (owner, 2026-12-20): when the account's GitHub login was created, stamped at GitHub sign-up.
-- Nullable and additive: old app code never reads it, and self-host leaves it null.
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "github_created_at" timestamp;
