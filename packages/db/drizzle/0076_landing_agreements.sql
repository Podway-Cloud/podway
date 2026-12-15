CREATE TABLE IF NOT EXISTS "landing_agreements" (
	"id" text PRIMARY KEY NOT NULL,
	"visitor_id" text NOT NULL,
	"ref" text,
	"source" text NOT NULL,
	"prompt" text NOT NULL,
	"agreement" jsonb,
	"model" text,
	"fallback" boolean DEFAULT false NOT NULL,
	"ms" integer,
	"cost_usd" double precision,
	"error" text,
	"user_id" text,
	"pod_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "landing_agreements_source_check" CHECK ("landing_agreements"."source" in ('preset', 'ai'))
);
--> statement-breakpoint
ALTER TABLE "landing_agreements" ADD CONSTRAINT "landing_agreements_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "landing_agreements_visitor_idx" ON "landing_agreements" USING btree ("visitor_id","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "landing_agreements_created_idx" ON "landing_agreements" USING btree ("created_at");
