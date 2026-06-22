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
 * Milestones at which a streak notification is fired.
 * Deliberately kept sparse to avoid flooding the feed.
 */
export const STREAK_MILESTONES: readonly number[] = [3, 7, 14, 30, 60, 100, 180, 365];

/** `true` as soon as a streak day newly reaches a milestone. */
export function isStreakMilestone(days: number): boolean {
	return STREAK_MILESTONES.includes(days);
}
