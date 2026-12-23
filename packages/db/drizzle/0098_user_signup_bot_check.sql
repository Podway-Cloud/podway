-- Turnstile as a signal (owner, 2026-12-23): the sign-in bot check's outcome (passed / failed / missing / unknown)
-- at sign-up, read by the free-pod risk score. Nullable and additive (old code never reads it); null = not checked.
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "signup_bot_check" text;
