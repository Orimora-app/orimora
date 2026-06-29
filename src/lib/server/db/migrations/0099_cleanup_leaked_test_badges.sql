-- Remove leaked "Expiry Test" badges from the global badges table.
--
-- The gamification expiry integration test (expiry.test.ts) inserts a GLOBAL
-- badge with id `expiry_test_badge_<timestamp>`. It now runs inside a
-- rolled-back transaction, but historical runs against non-rolled-back / dev /
-- prod databases left these rows behind — and because badges have no team_id
-- they pollute every team's achievements grid ("8 von 107 Badges").
--
-- This deletes ONLY the exact test-id signature (no real/DEFAULT/admin badge
-- matches `expiry_test_badge_%`), plus the user_badges + bonus point_events that
-- reference them. Fully idempotent — a DELETE with no match is a no-op, so it is
-- safe on already-clean installations (incl. the local DB cleaned by hand).
DELETE FROM "user_badges" WHERE "badge_id" LIKE 'expiry_test_badge_%';
DELETE FROM "point_events" WHERE "action" LIKE 'badge_earned_expiry_test_badge_%';
DELETE FROM "badges" WHERE "id" LIKE 'expiry_test_badge_%';
