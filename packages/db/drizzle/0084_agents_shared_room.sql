-- Agents in a shared room (openspec agents-shared-room, 2026-11-06): the channel stops being a control system.
-- Additive columns + a quiet data move, both editions. No destructive change: old task/plan columns stay unused.
ALTER TABLE "chat_channels" ADD COLUMN IF NOT EXISTS "note" jsonb;
--> statement-breakpoint
ALTER TABLE "chat_channels" ADD COLUMN IF NOT EXISTS "daily_day" text;
--> statement-breakpoint
-- Seed the state-of-the-goal note from the summary, the pinned decisions and the open plan steps (a one-time hint).
UPDATE "chat_channels" c SET "note" = jsonb_strip_nulls(jsonb_build_object(
  'where', left(c."summary", 2000),
  'results', (SELECT left(string_agg(m."text", E'\n' ORDER BY m."created_at"), 2000) FROM "chat_messages" m
              WHERE m."channel_id" = c."id" AND coalesce((m."meta"->>'pinned')::boolean, false)),
  'working', (SELECT jsonb_build_object('plan', left(string_agg(t."title", E'\n' ORDER BY t."id"), 1000)) FROM "chat_tasks" t
              WHERE t."channel_id" = c."id" AND t."status" IN ('open', 'waiting', 'claimed', 'paused') AND t."kind" IN ('task', 'work', 'review', 'event')
              HAVING count(*) > 0)
)) WHERE c."kind" = 'topic' AND c."note" IS NULL;
--> statement-breakpoint
-- A gate inside a plan keeps its asker (the plan's coordinator) so the approval wakes it.
UPDATE "chat_tasks" g SET "holder" = p."holder" FROM "chat_tasks" p
  WHERE g."kind" = 'gate' AND g."parent_id" = p."id" AND g."holder" IS NULL AND g."status" IN ('open', 'waiting');
--> statement-breakpoint
-- Every waiting gate becomes a gate request card the owner keeps.
INSERT INTO "chat_messages" ("owner_id", "id", "channel_id", "from_member", "type", "text", "mentions", "meta", "created_at")
SELECT t."owner_id", 'sys-gate-' || t."id", t."channel_id", 'system', 'owner-ask', 'Gate: ' || t."title", '["owner"]'::jsonb,
       jsonb_build_object('done', false, 'gate', t."id"), now()
FROM "chat_tasks" t
WHERE t."kind" = 'gate' AND t."status" IN ('open', 'waiting')
  AND NOT EXISTS (SELECT 1 FROM "chat_messages" m WHERE m."owner_id" = t."owner_id" AND m."type" = 'owner-ask'
                  AND m."meta"->>'gate' = t."id"::text AND NOT coalesce((m."meta"->>'done')::boolean, false))
ON CONFLICT DO NOTHING;
--> statement-breakpoint
UPDATE "chat_tasks" SET "status" = 'open', "parent_id" = NULL WHERE "kind" = 'gate' AND "status" IN ('open', 'waiting');
--> statement-breakpoint
-- All other open work (tasks, plans, steps, events) is archived quietly.
UPDATE "chat_tasks" SET "status" = 'archived', "holder" = NULL, "lease_until" = NULL
  WHERE "kind" <> 'gate' AND "status" IN ('open', 'waiting', 'claimed', 'paused', 'failed');
--> statement-breakpoint
-- The system "needs you" cards of removed kinds close; gate cards stay.
UPDATE "chat_messages" SET "meta" = jsonb_set("meta", '{done}', 'true'::jsonb)
  WHERE "type" = 'owner-ask' AND "from_member" = 'system' AND NOT ("meta" ? 'gate') AND NOT coalesce(("meta"->>'done')::boolean, false);
--> statement-breakpoint
-- Claims go, except active locks on shared resources.
DELETE FROM "chat_resource_claims"
  WHERE "lease_until" < now()
     OR NOT ("key" LIKE 'deploy:%' OR "key" LIKE 'db:%' OR "key" LIKE 'pay:%' OR "key" LIKE 'send:%' OR "key" LIKE 'migrate:%');
--> statement-breakpoint
-- A budget or loop pause lifts: neither exists any more.
UPDATE "chat_channels" SET "status" = 'open', "pause_reason" = NULL
  WHERE "status" = 'paused' AND ("pause_reason" LIKE 'budget%' OR "pause_reason" LIKE 'loop%');
--> statement-breakpoint
INSERT INTO "chat_messages" ("owner_id", "id", "channel_id", "from_member", "type", "text", "mentions", "meta", "created_at")
SELECT c."owner_id", 'sys-room-' || c."id", c."id", 'system', 'system',
       'Moved to shared-room mode: no tasks or claims. Agents work as they do alone and share results, dead ends and the state-of-the-goal note here.',
       '[]'::jsonb, '{"plumbing": true}'::jsonb, now()
FROM "chat_channels" c WHERE c."kind" = 'topic' AND c."status" <> 'archived'
ON CONFLICT DO NOTHING;
