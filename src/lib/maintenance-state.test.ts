import { describe, it, expect } from 'vitest';
import {
	MAINTENANCE_HORIZON_MAX_DAYS,
	MAINTENANCE_HORIZON_MIN_DAYS,
	bodyTextChanged,
	isAllowedTeamHorizon,
	meanMaintenanceValue,
	normalizeBodyText,
	rateMaintenance,
	resolveHorizonDays,
} from './maintenance-state';

const DAY = 86_400_000;
const NOW = new Date('2027-01-01T12:00:00Z');
const daysAgo = (days: number, extraMs = 0) => new Date(NOW.getTime() - days * DAY - extraMs);
const rate = (verifiedAt: Date, horizonDays = 90, exempt = false) =>
	rateMaintenance({ verifiedAt, horizonDays, now: NOW, exempt });

describe('rateMaintenance', () => {
	it('should rate a just verified document as current with the full value', () => {
		expect(rate(NOW)).toEqual({ state: 'current', value: 100, ageDays: 0, horizonDays: 90 });
	});

	it('should still rate a document exactly one horizon old as current', () => {
		expect(rate(daysAgo(90))).toMatchObject({ state: 'current', value: 100, ageDays: 90 });
	});

	it('should rate a document just past the horizon as overdue', () => {
		expect(rate(daysAgo(90, 1))).toMatchObject({ state: 'overdue', value: 100 });
	});

	it('should let the value fall linearly between one and two horizons', () => {
		expect(rate(daysAgo(135))).toMatchObject({ state: 'overdue', value: 50 });
		expect(rate(daysAgo(108))).toMatchObject({ state: 'overdue', value: 80 });
	});

	it('should rate a document exactly two horizons old as overdue with value 0', () => {
		expect(rate(daysAgo(180))).toMatchObject({ state: 'overdue', value: 0, ageDays: 180 });
	});

	it('should rate a document past two horizons as stale', () => {
		expect(rate(daysAgo(180, 1))).toMatchObject({ state: 'stale', value: 0 });
		expect(rate(daysAgo(1000))).toMatchObject({ state: 'stale', value: 0, ageDays: 1000 });
	});

	it('should not rate an exempt document', () => {
		expect(rate(daysAgo(1000), 90, true)).toEqual({
			state: 'unrated',
			value: null,
			ageDays: null,
			horizonDays: null,
		});
	});

	it('should count a verification in the future as just verified', () => {
		expect(rate(new Date(NOW.getTime() + DAY))).toMatchObject({ state: 'current', ageDays: 0 });
	});

	it('should not rate with a horizon that is zero, negative or not a number', () => {
		for (const horizon of [0, -5, Number.NaN]) {
			expect(rate(daysAgo(10), horizon).state).toBe('unrated');
		}
	});
});

describe('resolveHorizonDays', () => {
	it('should prefer the document over the collection over the team', () => {
		const all = { documentIntervalDays: 30, collectionIntervalDays: 60, teamHorizonDays: 180 };
		expect(resolveHorizonDays(all)).toBe(30);
		expect(resolveHorizonDays({ ...all, documentIntervalDays: null })).toBe(60);
		expect(resolveHorizonDays({ teamHorizonDays: 180 })).toBe(180);
	});

	it('should ignore intervals that are not positive', () => {
		expect(
			resolveHorizonDays({
				documentIntervalDays: 0,
				collectionIntervalDays: -1,
				teamHorizonDays: 180,
			})
		).toBe(180);
	});
});

describe('isAllowedTeamHorizon', () => {
	it('should accept the limits and refuse what lies outside or is not whole', () => {
		expect(isAllowedTeamHorizon(MAINTENANCE_HORIZON_MIN_DAYS)).toBe(true);
		expect(isAllowedTeamHorizon(MAINTENANCE_HORIZON_MAX_DAYS)).toBe(true);
		expect(isAllowedTeamHorizon(MAINTENANCE_HORIZON_MIN_DAYS - 1)).toBe(false);
		expect(isAllowedTeamHorizon(MAINTENANCE_HORIZON_MAX_DAYS + 1)).toBe(false);
		expect(isAllowedTeamHorizon(90.5)).toBe(false);
	});
});

describe('meanMaintenanceValue', () => {
	it('should average the rated documents and leave out the unrated', () => {
		expect(meanMaintenanceValue([100, 50, null, 0])).toBe(50);
	});

	it('should have no value when nothing is rated', () => {
		expect(meanMaintenanceValue([])).toBeNull();
		expect(meanMaintenanceValue([null, null])).toBeNull();
	});
});

describe('bodyTextChanged', () => {
	it('should not count whitespace as a change', () => {
		expect(bodyTextChanged('a  b\n\nc ', ' a b c')).toBe(false);
		expect(bodyTextChanged('', null)).toBe(false);
		expect(bodyTextChanged(undefined, '   ')).toBe(false);
	});

	it('should count a single changed character', () => {
		expect(bodyTextChanged('Due on 12 March', 'Due on 13 March')).toBe(true);
	});

	it('should collapse every kind of whitespace', () => {
		expect(normalizeBodyText('a\u00a0b\tc\r\nd')).toBe('a b c d');
	});
});
