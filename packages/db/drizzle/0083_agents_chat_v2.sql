-- Agents chat v2 (openspec agents-chat-v2, 2026-11-04): topic channels, digests, tasks with claims, plans.
-- Additive only: new nullable/defaulted columns + new tables, so old app code keeps working during a rollout
-- (both editions). The kind rename and the archive of v1 pod channels are data UPDATEs.
ALTER TABLE "chat_channels" ADD COLUMN IF NOT EXISTS "lead" text;
--> statement-breakpoint
ALTER TABLE "chat_channels" ADD COLUMN IF NOT EXISTS "charter" jsonb;
--> statement-breakpoint
ALTER TABLE "chat_channels" ADD COLUMN IF NOT EXISTS "charter_approved_at" timestamp;
--> statement-breakpoint
ALTER TABLE "chat_channels" ADD COLUMN IF NOT EXISTS "summary_at" timestamp;
--> statement-breakpoint
ALTER TABLE "chat_channels" ADD COLUMN IF NOT EXISTS "summary_by" text;
--> statement-breakpoint
ALTER TABLE "chat_channels" ADD COLUMN IF NOT EXISTS "posts_since_summary" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "chat_channels" ADD COLUMN IF NOT EXISTS "budget_day" text;
--> statement-breakpoint
ALTER TABLE "chat_channels" ADD COLUMN IF NOT EXISTS "clock_tick" text;
--> statement-breakpoint
ALTER TABLE "chat_channels" ADD COLUMN IF NOT EXISTS "weekly_at" timestamp;
--> statement-breakpoint
ALTER TABLE "chat_members" ADD COLUMN IF NOT EXISTS "delivery" text DEFAULT 'digest' NOT NULL;
--> statement-breakpoint
ALTER TABLE "pods" ADD COLUMN IF NOT EXISTS "chat_lead" text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "chat_reads" (
  "owner_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "channel_id" text NOT NULL REFERENCES "chat_channels"("id") ON DELETE CASCADE,
  "member" text NOT NULL,
  "last_read_at" timestamp DEFAULT now() NOT NULL,
  PRIMARY KEY ("channel_id","member")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "chat_tasks" (
  "id" serial PRIMARY KEY NOT NULL,
  "owner_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "channel_id" text NOT NULL REFERENCES "chat_channels"("id") ON DELETE CASCADE,
  "parent_id" integer,
  "kind" text DEFAULT 'task' NOT NULL,
  "step_key" text,
  "title" text NOT NULL,
  "agent" text,
  "needs" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "resources" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "status" text DEFAULT 'open' NOT NULL,
  "holder" text,
  "epoch" integer DEFAULT 0 NOT NULL,
  "lease_until" timestamp,
  "result" text,
  "rejects" integer DEFAULT 0 NOT NULL,
  "routed_to" text,
  "routed_at" timestamp,
  "dedupe_key" text,
  "event_count" integer DEFAULT 1 NOT NULL,
  "urgent" boolean DEFAULT false NOT NULL,
  "due_at" timestamp,
  "created_by" text NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chat_tasks_channel_idx" ON "chat_tasks" ("owner_id","channel_id","status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chat_tasks_parent_idx" ON "chat_tasks" ("parent_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "chat_resource_claims" (
  "owner_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "key" text NOT NULL,
  "task_id" integer NOT NULL,
  "epoch" integer NOT NULL,
  "lease_until" timestamp NOT NULL,
  PRIMARY KEY ("owner_id","key")
);
--> statement-breakpoint
UPDATE "chat_channels" SET "kind" = 'topic' WHERE "kind" = 'task';
--> statement-breakpoint
UPDATE "chat_channels" SET "status" = 'archived', "archived_at" = now() WHERE "kind" = 'pod' AND "status" <> 'archived';
