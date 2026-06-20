import { describe, it, expect } from 'vitest';
import {
	VIEW_MODE_STORAGE_PREFIX,
	parseStoredViewMode,
	resolveInitialViewMode,
	serializeViewMode,
} from './viewMode';

describe('viewMode — parseStoredViewMode', () => {
	it('maps "read" to read mode (true)', () => {
		expect(parseStoredViewMode('read')).toBe(true);
	});

	it('maps "edit" to edit mode (false)', () => {
		expect(parseStoredViewMode('edit')).toBe(false);
	});

	it('returns null for a missing value', () => {
		expect(parseStoredViewMode(null)).toBeNull();
	});

	it('returns null for an unrecognized or empty value', () => {
		expect(parseStoredViewMode('garbage')).toBeNull();
		expect(parseStoredViewMode('')).toBeNull();
	});
});

describe('viewMode — serializeViewMode', () => {
	it('serializes read mode to "read"', () => {
		expect(serializeViewMode(true)).toBe('read');
	});

	it('serializes edit mode to "edit"', () => {
		expect(serializeViewMode(false)).toBe('edit');
	});

	it('round-trips through parseStoredViewMode', () => {
		expect(parseStoredViewMode(serializeViewMode(true))).toBe(true);
		expect(parseStoredViewMode(serializeViewMode(false))).toBe(false);
	});
});

describe('viewMode — resolveInitialViewMode', () => {
	it('prefers a stored read choice over a draft default', () => {
		expect(resolveInitialViewMode(true, false)).toBe(true);
	});

	it('prefers a stored edit choice over a published default', () => {
		expect(resolveInitialViewMode(false, true)).toBe(false);
	});

	it('falls back to read mode for published documents when nothing is stored', () => {
		expect(resolveInitialViewMode(null, true)).toBe(true);
	});

	it('falls back to edit mode for drafts when nothing is stored', () => {
		expect(resolveInitialViewMode(null, false)).toBe(false);
	});
});

describe('viewMode — storage key', () => {
	it('namespaces the localStorage key by document id', () => {
		expect(VIEW_MODE_STORAGE_PREFIX + 'abc').toBe('orimora:doc-viewmode:abc');
	});
});
