-- Night update runs once a night, durably (2026-11-16): the "ran tonight" mark lived in gateway memory, so a
-- deploy inside an owner's 03:00-05:00 window re-ran the pass and re-sent the summary email. One nullable
-- column (the owner's local YYYY-MM-DD); old code never reads it. Cloud only in use; self-host never sets it.
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "night_update_ran_on" text;
