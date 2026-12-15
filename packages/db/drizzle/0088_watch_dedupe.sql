-- App watch + custom-domain cert watch remember what they already sent, durably (2026-11-16): the state lived in
-- gateway memory, so each deploy during a long app outage restarted the app again and re-sent "down", a full disk
-- re-warned, and a broken domain certificate re-sent its HTTPS-problem email. Nullable columns; old code never
-- reads them. Cloud only in use (the gateway runs these watches); self-host never sets them.
ALTER TABLE "pods" ADD COLUMN IF NOT EXISTS "app_down_since" timestamp;--> statement-breakpoint
ALTER TABLE "pods" ADD COLUMN IF NOT EXISTS "app_disk_warned_at" timestamp;--> statement-breakpoint
ALTER TABLE "custom_domains" ADD COLUMN IF NOT EXISTS "cert_warned_at" timestamp;
