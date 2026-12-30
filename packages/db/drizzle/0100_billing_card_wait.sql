-- "Tell me when cards work": who asked while Stripe limits our account, and for what. Nullable and additive.
ALTER TABLE "billing_accounts" ADD COLUMN IF NOT EXISTS "card_wait_at" timestamp;--> statement-breakpoint
ALTER TABLE "billing_accounts" ADD COLUMN IF NOT EXISTS "card_wait_for" text;
