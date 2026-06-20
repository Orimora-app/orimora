/**
 * Formats a date as a human-readable relative time string.
 * Intentionally kept simple — no i18n, used for "just now / 5m ago / 3d ago" labels.
 */
export function formatRelativeTime(date: Date | string): string {
	const d = typeof date === 'string' ? new Date(date) : date;
	const diffMs = Date.now() - d.getTime();
	const diffSec = Math.floor(diffMs / 1000);
	if (diffSec < 60) return 'just now';
	const diffMin = Math.floor(diffSec / 60);
	if (diffMin < 60) return `${diffMin}m ago`;
	const diffHr = Math.floor(diffMin / 60);
	if (diffHr < 24) return `${diffHr}h ago`;
	const diffDay = Math.floor(diffHr / 24);
	if (diffDay < 30) return `${diffDay}d ago`;
	return d.toLocaleDateString();
}

/**
 * Classification of an "updated" timestamp into coarse buckets, for i18n-aware
 * relative labels. Pure and time-injectable (pass `nowMs`) so it is unit-testable;
 * the caller maps the result to localized messages. Buckets: <1min → just_now,
 * <60min → minutes, <24h → hours, otherwise an absolute date.
 */
export type RelativeUpdate =
	| { kind: 'just_now' }
	| { kind: 'minutes'; count: number }
	| { kind: 'hours'; count: number }
	| { kind: 'date' };

export function classifyRelativeUpdate(nowMs: number, thenMs: number): RelativeUpdate {
	const diffMs = nowMs - thenMs;
	const diffMin = Math.floor(diffMs / 60_000);
	const diffHours = Math.floor(diffMs / 3_600_000);
	if (diffMin < 1) return { kind: 'just_now' };
	if (diffMin < 60) return { kind: 'minutes', count: diffMin };
	if (diffHours < 24) return { kind: 'hours', count: diffHours };
	return { kind: 'date' };
}
