-- Free-pod risk hold (owner, 2026-12-20): a free pod whose risk score reaches the threshold is not created; the
-- launch request waits here for an admin to approve (create it) or deny. A new table: additive, old code never reads it.
CREATE TABLE IF NOT EXISTS "free_pod_holds" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
	"environment_name" text NOT NULL,
	"config" jsonb NOT NULL,
	"ip_hash" text,
	"score" integer NOT NULL,
	"signals" jsonb NOT NULL,
	"status" text DEFAULT 'held' NOT NULL,
	"pod_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"decided_at" timestamp
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "free_pod_holds_user_idx" ON "free_pod_holds" ("user_id","status");
