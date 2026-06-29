import { describe, it, expect } from 'vitest';
import {
	xpToLevel,
	isStreakMilestone,
	STREAK_MILESTONES,
	ROLLING_STREAK_INTERVAL_DAYS,
	LEVEL_THRESHOLDS,
} from './gamification-levels';

describe('xpToLevel', () => {
	it('maps XP to the cumulative level (1-based)', () => {
		expect(xpToLevel(0)).toBe(1);
		expect(xpToLevel(99)).toBe(1);
		expect(xpToLevel(100)).toBe(2);
		expect(xpToLevel(LEVEL_THRESHOLDS[LEVEL_THRESHOLDS.length - 1]!)).toBe(
			LEVEL_THRESHOLDS.length
		);
		expect(xpToLevel(9_999_999)).toBe(LEVEL_THRESHOLDS.length);
	});
});

describe('isStreakMilestone', () => {
	it('fires on every explicit early milestone', () => {
		for (const m of STREAK_MILESTONES) expect(isStreakMilestone(m)).toBe(true);
	});

	it('includes the streak-badge thresholds 7 / 30 / 90 (G-5 alignment)', () => {
		for (const badgeDay of [7, 30, 90]) expect(isStreakMilestone(badgeDay)).toBe(true);
	});

	it('does not fire on non-milestone days', () => {
		for (const d of [1, 2, 5, 50, 200, 364, 366]) expect(isStreakMilestone(d)).toBe(false);
	});

	it('fires on the rolling cadence beyond the last explicit milestone (S-1)', () => {
		const last = STREAK_MILESTONES[STREAK_MILESTONES.length - 1]!; // 365
		expect(isStreakMilestone(last + ROLLING_STREAK_INTERVAL_DAYS)).toBe(true); // 465
		expect(isStreakMilestone(last + 2 * ROLLING_STREAK_INTERVAL_DAYS)).toBe(true); // 565
		expect(isStreakMilestone(last + ROLLING_STREAK_INTERVAL_DAYS - 1)).toBe(false); // 464
		expect(isStreakMilestone(last + ROLLING_STREAK_INTERVAL_DAYS + 1)).toBe(false); // 466
	});

	it('a continuously-active user keeps getting milestones (no permanent silence past 365)', () => {
		// At least one milestone in every ROLLING window beyond the last explicit one.
		const last = STREAK_MILESTONES[STREAK_MILESTONES.length - 1]!;
		for (let start = last; start < last + 5 * ROLLING_STREAK_INTERVAL_DAYS; start += 1) {
			const window = Array.from({ length: ROLLING_STREAK_INTERVAL_DAYS }, (_, i) =>
				isStreakMilestone(start + i + 1)
			);
			expect(window.some(Boolean)).toBe(true);
		}
	});
});
