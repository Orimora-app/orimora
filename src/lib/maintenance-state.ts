/**
 * Maintenance state of a document (design
 * `audit/2026-12-24-pflegezyklus-kaizen-design.md`, "Stufe 1").
 *
 * Pure and isomorphic: the server computes scores and lists with it, the
 * interface explains a state with it. Nothing here reads the database.
 *
 * A document is `current` until its horizon has passed since `verifiedAt`,
 * then `overdue` while its value falls from 100 to 0 over one more horizon,
 * then `stale`. There is no manual status field.
 */

export const MAINTENANCE_HORIZON_DEFAULT_DAYS = 180;
/** Below this, confirming turns into clicking through. */
export const MAINTENANCE_HORIZON_MIN_DAYS = 30;
/** Above this, the state says nothing any more. */
export const MAINTENANCE_HORIZON_MAX_DAYS = 730;

export const MAINTENANCE_VALUE_MAX = 100;

const MS_PER_DAY = 86_400_000;
/** The value reaches 0 at this multiple of the horizon. */
const STALE_AT_HORIZONS = 2;

export type MaintenanceState = 'current' | 'overdue' | 'stale' | 'unrated';

export interface MaintenanceRating {
	state: MaintenanceState;
	/** 0 to 100; `null` for a document that is not rated. */
	value: number | null;
	/** Whole days since `verifiedAt`; `null` for a document that is not rated. */
	ageDays: number | null;
	/** The horizon the rating used; `null` for a document that is not rated. */
	horizonDays: number | null;
}

const UNRATED: MaintenanceRating = {
	state: 'unrated',
	value: null,
	ageDays: null,
	horizonDays: null,
};

/**
 * The horizon that applies to a document: its own review interval, else the
 * collection's, else the team's. Intervals that are not positive are ignored.
 */
export function resolveHorizonDays(sources: {
	documentIntervalDays?: number | null;
	collectionIntervalDays?: number | null;
	teamHorizonDays: number;
}): number {
	const candidates = [sources.documentIntervalDays, sources.collectionIntervalDays];
	for (const days of candidates) {
		if (typeof days === 'number' && Number.isFinite(days) && days > 0) return days;
	}
	return sources.teamHorizonDays;
}

/** Whether `days` is a horizon a team may set. */
export function isAllowedTeamHorizon(days: number): boolean {
	return (
		Number.isInteger(days) &&
		days >= MAINTENANCE_HORIZON_MIN_DAYS &&
		days <= MAINTENANCE_HORIZON_MAX_DAYS
	);
}

/**
 * Rates one document. `exempt` covers every reason a document is not rated
 * (archived, in the trash, in an exempt collection): the caller decides that,
 * this function only turns time into a state.
 *
 * Exactly one horizon old is still `current`; exactly two is `overdue` with
 * value 0. A `verifiedAt` in the future (clock skew) counts as just verified.
 */
export function rateMaintenance(input: {
	verifiedAt: Date;
	horizonDays: number;
	now: Date;
	exempt?: boolean;
}): MaintenanceRating {
	const { verifiedAt, horizonDays, now } = input;
	if (input.exempt === true) return UNRATED;
	if (!Number.isFinite(horizonDays) || horizonDays <= 0) return UNRATED;

	const horizonMs = horizonDays * MS_PER_DAY;
	const ageMs = Math.max(0, now.getTime() - verifiedAt.getTime());
	const ageDays = Math.floor(ageMs / MS_PER_DAY);

	if (ageMs <= horizonMs) {
		return { state: 'current', value: MAINTENANCE_VALUE_MAX, ageDays, horizonDays };
	}
	const staleMs = horizonMs * STALE_AT_HORIZONS;
	if (ageMs > staleMs) return { state: 'stale', value: 0, ageDays, horizonDays };

	const remaining = (staleMs - ageMs) / (staleMs - horizonMs);
	return {
		state: 'overdue',
		value: Math.round(remaining * MAINTENANCE_VALUE_MAX),
		ageDays,
		horizonDays,
	};
}

/**
 * The mean value of the rated documents, rounded; `null` when none is rated.
 * Used for a person, a collection and a team alike.
 */
export function meanMaintenanceValue(values: ReadonlyArray<number | null>): number | null {
	const rated = values.filter((value): value is number => value !== null);
	if (rated.length === 0) return null;
	return Math.round(rated.reduce((sum, value) => sum + value, 0) / rated.length);
}

/**
 * Body text as it counts for "did the content change": runs of whitespace
 * become one space, the ends are trimmed. Formatting never reaches the plain
 * text, so a change of formatting alone leaves this unchanged.
 */
export function normalizeBodyText(text: string | null | undefined): string {
	return (text ?? '').replace(/\s+/gu, ' ').trim();
}

/** Whether two bodies differ in content, not only in whitespace. */
export function bodyTextChanged(
	before: string | null | undefined,
	after: string | null | undefined
): boolean {
	return normalizeBodyText(before) !== normalizeBodyText(after);
}
