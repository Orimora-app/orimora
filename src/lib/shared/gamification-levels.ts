/**
 * Shared logic for XP levels and streak milestones.
 * Deliberately framework-free (no `$state`, no DB) – imported by both the
 * `XpBar` component (browser) and the `awardPoints` flow (server), so that
 * the UI display and the notification triggers don't drift apart.
 */

/** XP thresholds, cumulative. Level = index + 1. */
export const LEVEL_THRESHOLDS = [0, 100, 250, 500, 1000, 2000, 4000, 7000, 10000, 15000, 20000];

/** Computes the level for an XP value (1-based, first level is 1). */
export function xpToLevel(xp: number): number {
	for (let i = LEVEL_THRESHOLDS.length - 1; i >= 0; i--) {
		const threshold = LEVEL_THRESHOLDS[i];
		if (threshold !== undefined && xp >= threshold) return i + 1;
	}
	return 1;
}

/**
 * Explicit early milestones at which a streak notification is fired. Sparse to
 * avoid flooding the feed, but every streak BADGE threshold (7 / 30 / 90) is
 * included so earning a streak badge always coincides with a milestone
 * notification (G-5 — the two lists no longer drift).
 */
export const STREAK_MILESTONES: readonly number[] = [3, 7, 14, 30, 60, 90, 100, 180, 365];

/**
 * Past the last explicit milestone, a streak is celebrated on this rolling
 * cadence (S-1): a continuously-active user keeps getting recognition instead of
 * going silent forever once their streak exceeds the last fixed milestone (365).
 */
export const ROLLING_STREAK_INTERVAL_DAYS = 100;

/**
 * `true` as soon as a streak day newly reaches a milestone — either an explicit
 * early milestone or, beyond the last one, every {@link ROLLING_STREAK_INTERVAL_DAYS}.
 */
export function isStreakMilestone(days: number): boolean {
	if (STREAK_MILESTONES.includes(days)) return true;
	const last = STREAK_MILESTONES[STREAK_MILESTONES.length - 1] ?? 0;
	return days > last && (days - last) % ROLLING_STREAK_INTERVAL_DAYS === 0;
}
