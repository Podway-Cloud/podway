-- suspend-archive step 1: when Podway removed a long-suspended pod's machine (its home volume is kept). A resume then
-- rebuilds the machine. Nullable and additive (old code never reads it); null = the pod has its machine.
ALTER TABLE "pods" ADD COLUMN IF NOT EXISTS "machine_dropped_at" timestamp;
