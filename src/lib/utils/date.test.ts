import { describe, it, expect } from 'vitest';
import { classifyRelativeUpdate } from './date';

const MIN = 60_000;
const HOUR = 3_600_000;
const NOW = 1_700_000_000_000; // fixed reference instant

describe('date — classifyRelativeUpdate', () => {
	it('reports just_now under one minute', () => {
		expect(classifyRelativeUpdate(NOW, NOW)).toEqual({ kind: 'just_now' });
		expect(classifyRelativeUpdate(NOW, NOW - 59 * 1000)).toEqual({ kind: 'just_now' });
	});

	it('reports whole minutes from 1 to 59', () => {
		expect(classifyRelativeUpdate(NOW, NOW - 1 * MIN)).toEqual({ kind: 'minutes', count: 1 });
		expect(classifyRelativeUpdate(NOW, NOW - 59 * MIN)).toEqual({ kind: 'minutes', count: 59 });
	});

	it('reports whole hours from 1 to 23', () => {
		expect(classifyRelativeUpdate(NOW, NOW - 1 * HOUR)).toEqual({ kind: 'hours', count: 1 });
		expect(classifyRelativeUpdate(NOW, NOW - 23 * HOUR)).toEqual({ kind: 'hours', count: 23 });
	});

	it('falls back to an absolute date at 24 hours and beyond', () => {
		expect(classifyRelativeUpdate(NOW, NOW - 24 * HOUR)).toEqual({ kind: 'date' });
		expect(classifyRelativeUpdate(NOW, NOW - 5 * 24 * HOUR)).toEqual({ kind: 'date' });
	});

	it('rounds down at bucket boundaries (90s → 1 minute, 90min → 1 hour)', () => {
		expect(classifyRelativeUpdate(NOW, NOW - 90 * 1000)).toEqual({ kind: 'minutes', count: 1 });
		expect(classifyRelativeUpdate(NOW, NOW - 90 * MIN)).toEqual({ kind: 'hours', count: 1 });
	});

	it('treats a future-ish timestamp (clock skew) as just_now', () => {
		expect(classifyRelativeUpdate(NOW, NOW + 5_000)).toEqual({ kind: 'just_now' });
	});
});
