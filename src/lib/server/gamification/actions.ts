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

/**
 * Actions that are recorded but never earn points, whatever a point rule says
 * (decision E7 of `audit/2026-12-24-pflegezyklus-kaizen-design.md`): points
 * for confirming required reading reward the click, not the reading. The event
 * is still written with 0 points, so a count badge can build on it.
 */
export const COUNT_ONLY_ACTIONS: ReadonlySet<GamificationAction> = new Set([
	GAMIFICATION_ACTIONS.REQUIRED_DOCUMENT_COMPLETED,
]);

/** Whether `action` (any string, e.g. from the admin form) is count-only. */
export function isCountOnlyAction(action: string): boolean {
	return (COUNT_ONLY_ACTIONS as ReadonlySet<string>).has(action);
}

/**
 * A document untouched for longer than this counts as "maintained" when edited
 * again — drives the `KNOWLEDGE_MAINTAINED` action (reviving stale knowledge).
 * The document-update producer derives one of UPDATED / UPDATED_OTHER /
 * KNOWLEDGE_MAINTAINED per edit (mutually exclusive — no point stacking).
 */
export const KNOWLEDGE_MAINTENANCE_WINDOW_DAYS = 14;

/**
 * Picks the single gamification action for a document edit — mutually exclusive,
 * so one edit never stacks points across multiple actions:
 *   - editing someone else's document → `DOCUMENT_UPDATED_OTHER` (collaboration)
 *   - changing the text of your own document untouched beyond the maintenance
 *     window → `KNOWLEDGE_MAINTAINED` (reviving stale knowledge)
 *   - otherwise → `DOCUMENT_UPDATED`
 *
 * `textChanged` is whether the plain text differs beyond whitespace (decision
 * E6 of `audit/2026-12-24-pflegezyklus-kaizen-design.md`): an inserted space or
 * a change of formatting in an old document is an edit, not maintenance.
 *
 * `lastUpdatedAt` is the document's pre-edit `updatedAt`. `now` is injectable for
 * deterministic tests.
 */
export function resolveDocumentUpdateAction(params: {
	actorId: string;
	ownerId: string | null;
	lastUpdatedAt: Date;
	textChanged: boolean;
	now?: number;
}): GamificationAction {
	const { actorId, ownerId, lastUpdatedAt } = params;
	if (ownerId !== actorId) return GAMIFICATION_ACTIONS.DOCUMENT_UPDATED_OTHER;
	const now = params.now ?? Date.now();
	const staleMs = KNOWLEDGE_MAINTENANCE_WINDOW_DAYS * 24 * 60 * 60 * 1000;
	if (params.textChanged && now - lastUpdatedAt.getTime() > staleMs) {
		return GAMIFICATION_ACTIONS.KNOWLEDGE_MAINTAINED;
	}
	return GAMIFICATION_ACTIONS.DOCUMENT_UPDATED;
}
