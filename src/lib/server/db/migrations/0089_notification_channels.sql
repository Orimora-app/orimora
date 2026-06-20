-- N-1..N-5: per-type × per-channel notification preferences.
-- Adds the sparse `channels` JSONB (single source of truth; resolved against
-- DEFAULT_NOTIFICATION_MATRIX in services/notification-defaults.ts). The legacy
-- in_app/email/web_push/muted_types columns are kept for now and dropped in a
-- later migration (phase 4) once the code reads only `channels`.
ALTER TABLE "notification_preferences" ADD COLUMN "channels" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
-- Backfill + one-time privacy reset (decision 2): EMAIL and WEB-PUSH are forced
-- OFF for every existing user (default matrix already has them off → no override
-- stored). IN-APP is preserved: a type gets an explicit {"inApp": false} override
-- only where the user had in-app globally off OR had muted that type. Everything
-- else stays at the default (in-app on) and needs no stored override (sparse).
UPDATE "notification_preferences" SET "channels" = COALESCE((
	SELECT jsonb_object_agg(t.type, jsonb_build_object('inApp', false))
	FROM unnest(ARRAY[
		'document_updated','document_published','document_mentioned','collection_updated',
		'invite_accepted','member_joined','required_document_assigned','comment_new',
		'comment_reply','badge_earned','level_up','streak_milestone'
	]) AS t(type)
	WHERE ("in_app" = false) OR ("muted_types" ? t.type)
), '{}'::jsonb);
