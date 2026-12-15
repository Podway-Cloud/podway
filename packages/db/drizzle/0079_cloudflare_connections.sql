-- Cloudflare "stay connected" (2026-11-03): the owner's Cloudflare OAuth tokens, ENCRYPTED (AES-256-GCM
-- under PODWAY_CRED_KEY, like github_connections), reused to add, update and remove the records of their
-- custom domains. Additive only: a new table, so old app code keeps working during a rollout.
CREATE TABLE IF NOT EXISTS "cloudflare_connections" (
  "user_id" text PRIMARY KEY NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "access_enc" text NOT NULL,
  "refresh_enc" text,
  "access_expires_at" timestamp,
  "connected_at" timestamp DEFAULT now() NOT NULL
);
