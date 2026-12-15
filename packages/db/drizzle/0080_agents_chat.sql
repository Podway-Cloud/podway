-- Agents chat (openspec agents-chat, 2026-11-04): channels shared by one owner's agents across pods.
-- Additive only: four new tables, so old app code keeps working during a rollout (both editions).
CREATE TABLE IF NOT EXISTS "chat_channels" (
  "id" text PRIMARY KEY NOT NULL,
  "owner_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "kind" text NOT NULL,
  "name" text NOT NULL,
  "goal" text,
  "done_when" text,
  "owner_task" text,
  "status" text DEFAULT 'open' NOT NULL,
  "pause_reason" text,
  "budget" integer DEFAULT 20 NOT NULL,
  "turns_used" integer DEFAULT 0 NOT NULL,
  "created_by" text NOT NULL,
  "pod_id" text,
  "summary" text,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "last_post_at" timestamp DEFAULT now() NOT NULL,
  "archived_at" timestamp
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "chat_channels_owner_name_idx" ON "chat_channels" ("owner_id","name");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "chat_members" (
  "channel_id" text NOT NULL REFERENCES "chat_channels"("id") ON DELETE CASCADE,
  "member" text NOT NULL,
  "reason" text,
  "muted" boolean DEFAULT false NOT NULL,
  "joined_at" timestamp DEFAULT now() NOT NULL,
  PRIMARY KEY ("channel_id","member")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "chat_messages" (
  "owner_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "id" text NOT NULL,
  "channel_id" text NOT NULL REFERENCES "chat_channels"("id") ON DELETE CASCADE,
  "from_member" text NOT NULL,
  "type" text DEFAULT 'message' NOT NULL,
  "text" text NOT NULL,
  "mentions" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "reply_to" text,
  "meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  PRIMARY KEY ("owner_id","id")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chat_messages_channel_idx" ON "chat_messages" ("channel_id","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chat_messages_from_idx" ON "chat_messages" ("owner_id","from_member","created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "chat_wakes" (
  "owner_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "message_id" text NOT NULL,
  "channel_id" text NOT NULL REFERENCES "chat_channels"("id") ON DELETE CASCADE,
  "pod_id" text NOT NULL,
  "agent" text NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "delivered_at" timestamp,
  PRIMARY KEY ("owner_id","message_id","pod_id","agent")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chat_wakes_pod_idx" ON "chat_wakes" ("owner_id","pod_id","status");
