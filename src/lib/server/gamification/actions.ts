/**
 * Single source of truth for gamification action identifiers (the `action`
 * column of `point_events`).
 *
 * Producers (route handlers, hooks), point rules (`DEFAULT_POINT_RULES`) and
 * count-based badge conditions (`DEFAULT_BADGES.conditionEvent`) all reference
 * these constants — so a typo or a forgotten producer becomes a compile error,
 * and the blocking `lint:gamification-actions` gate
 * (`scripts/check-gamification-actions.mjs`) prevents dead rules/badges that no
 * producer ever fires (audit/2026-06-29-gamification-events-notifications-audit.md,
 * G-1). Mirrors the established `AUDIT_ACTIONS` registry pattern
 * (`services/audit-actions.ts`).
 *
 * Admin manual awards use a separate free-form `admin_award:<reason>` namespace
 * (see `adminAwardPoints`) and are intentionally NOT part of this registry.
 */
export const GAMIFICATION_ACTIONS = {
	/** Fired once per day on app navigation — the primary streak driver. */
	DAILY_ACTIVE: 'daily_active',
	DOCUMENT_CREATED: 'document_created',
	DOCUMENT_UPDATED: 'document_updated',
	/** Editing a document created by someone else (team collaboration). */
	DOCUMENT_UPDATED_OTHER: 'document_updated_other',
	DOCUMENT_PUBLISHED: 'document_published',
	DOCUMENT_UNPUBLISHED: 'document_unpublished',
	DOCUMENT_ARCHIVED: 'document_archived',
	DOCUMENT_DUPLICATED: 'document_duplicated',
	DOCUMENT_IMPORTED: 'document_imported',
	DOCUMENT_TAGGED: 'document_tagged',
	DOCUMENT_STARRED: 'document_starred',
	COMMENT_CREATED: 'comment_created',
	/** Editing a document older than the maintenance window (knowledge upkeep). */
	KNOWLEDGE_MAINTAINED: 'knowledge_maintained',
	REQUIRED_DOCUMENT_COMPLETED: 'required_document_completed',
} as const;

export type GamificationAction = (typeof GAMIFICATION_ACTIONS)[keyof typeof GAMIFICATION_ACTIONS];

/** Every defined action value — for the registry/gate cross-check. */
export const ALL_GAMIFICATION_ACTIONS: readonly GamificationAction[] =
	Object.values(GAMIFICATION_ACTIONS);
