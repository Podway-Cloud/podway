-- App bundles (fast-ship-loop D3/D4, 2026-11-02): code updates without a new image. Additive only: a new
-- table and two nullable columns, so old app code keeps working during a rollout (both editions).
CREATE TABLE IF NOT EXISTS "app_bundles" (
  "id" text PRIMARY KEY NOT NULL,
  "version" text,
  "core_sha256" text NOT NULL,
  "parts" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "cli" jsonb,
  "from_sha" text,
  "to_sha" text,
  "summary" text,
  "notes" text,
  "requires_image_min" text,
  "size_bytes" bigint,
  "status" text DEFAULT 'superseded' NOT NULL,
  "built_at" timestamp,
  "recorded_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pods" ADD COLUMN IF NOT EXISTS "bundle_id" text;
--> statement-breakpoint
ALTER TABLE "pod_base_images" ADD COLUMN IF NOT EXISTS "bundle_id" text;
