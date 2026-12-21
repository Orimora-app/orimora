import { describe, it, expect } from 'vitest';
import { getResumeLastDocument } from './start-preferences';

describe('getResumeLastDocument', () => {
	it('should be off when the key is missing', () => {
		expect(getResumeLastDocument({})).toBe(false);
	});

	it('should be off for missing or malformed preferences', () => {
		expect(getResumeLastDocument(null)).toBe(false);
		expect(getResumeLastDocument(undefined)).toBe(false);
		expect(getResumeLastDocument([])).toBe(false);
		expect(getResumeLastDocument('yes')).toBe(false);
	});

	it('should be on only for an explicit true', () => {
		expect(getResumeLastDocument({ resumeLastDocument: true })).toBe(true);
		expect(getResumeLastDocument({ resumeLastDocument: 'true' })).toBe(false);
		expect(getResumeLastDocument({ resumeLastDocument: false })).toBe(false);
	});
});
