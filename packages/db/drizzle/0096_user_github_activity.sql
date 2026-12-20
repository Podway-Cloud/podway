-- Free-pod abuse (owner, 2026-12-20): the bot farm uses aged GitHub logins with no public activity. GitHub
-- /user public_repos and followers, stamped with github_created_at. Nullable and additive (old code never reads it).
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "github_public_repos" integer;
--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "github_followers" integer;
