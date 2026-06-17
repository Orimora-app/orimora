/**
 * Gemeinsame Logik für XP-Level und Streak-Meilensteine.
 * Bewusst framework-frei (keine `$state`, kein DB) – wird sowohl von der
 * `XpBar`-Komponente (Browser) als auch vom `awardPoints`-Flow (Server)
 * importiert, damit UI-Anzeige und Notification-Trigger nicht auseinanderlaufen.
 */

/** XP-Schwellen, kumulativ. Level = Index + 1. */
export const LEVEL_THRESHOLDS = [0, 100, 250, 500, 1000, 2000, 4000, 7000, 10000, 15000, 20000];

/** Berechnet das Level für einen XP-Wert (1-basiert, erstes Level ist 1). */
export function xpToLevel(xp: number): number {
	for (let i = LEVEL_THRESHOLDS.length - 1; i >= 0; i--) {
		const threshold = LEVEL_THRESHOLDS[i];
		if (threshold !== undefined && xp >= threshold) return i + 1;
	}
	return 1;
}

/**
 * Meilensteine, bei denen eine Streak-Notification gefeuert wird.
 * Bewusst sparsam gehalten, um den Feed nicht zu fluten.
 */
export const STREAK_MILESTONES: readonly number[] = [3, 7, 14, 30, 60, 100, 180, 365];

/** `true`, sobald ein Streak-Tag einen Meilenstein neu erreicht. */
export function isStreakMilestone(days: number): boolean {
	return STREAK_MILESTONES.includes(days);
}
