-- First-touch UTM tags on the account (GTM, 2026-10-24: see the next step per campaign). Additive and
-- nullable: old code ignores it; set once at sign-in (WHERE first_touch_utm IS NULL).
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "first_touch_utm" text;
