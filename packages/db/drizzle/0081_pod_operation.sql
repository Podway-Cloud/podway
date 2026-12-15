-- honest-pod-progress (2026-11-04): the open/last pod operation (update, resize, quick update) as an
-- ordered step log. Additive + nullable, so old app code keeps working during a rollout (both editions).
ALTER TABLE "pods" ADD COLUMN IF NOT EXISTS "operation" jsonb;
