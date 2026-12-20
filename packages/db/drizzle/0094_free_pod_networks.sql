-- One free pod per network (owner, 2026-12-20): a peppered sha256 of the network a no-card account's free
-- pod was created from (never the raw IP). A new, additive table: old app code never reads it, in both
-- editions (self-host never writes it).
CREATE TABLE IF NOT EXISTS "free_pod_networks" (
	"id" serial PRIMARY KEY NOT NULL,
	"ip_hash" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "free_pod_networks_ip_idx" ON "free_pod_networks" USING btree ("ip_hash","created_at");
