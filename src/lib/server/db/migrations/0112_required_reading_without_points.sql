-- Decision E7 (audit/2026-12-24-pflegezyklus-kaizen-design.md): confirming
-- required reading earns no points any more, and one hidden badge replaces the
-- two visible ones.
--
-- 1. A badge can be hidden until it is earned.
ALTER TABLE "badges" ADD COLUMN "hidden" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- 2. The two former badges stay for those who hold them, but nobody earns
--    them any more ('manual' is never evaluated) and they leave the overview.
UPDATE "badges" SET "condition_type" = 'manual', "hidden" = true
WHERE "id" IN ('compliant_reader', 'fully_compliant');
--> statement-breakpoint
-- 3. The point rule goes. The action is still recorded, with 0 points. Points
--    already earned stay: nothing is taken back.
DELETE FROM "point_rules" WHERE "action" = 'required_document_completed';
