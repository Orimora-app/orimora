import { describe, it, expect } from 'vitest';
import { changeVerifies, responsibleUserIdOf } from './document-maintenance';

describe('changeVerifies (E1)', () => {
	const base = { textChanged: true, responsibleUserId: 'owner', sessionAuthorUserIds: ['owner'] };

	it('should verify a text change the responsible person made in a session', () => {
		expect(changeVerifies(base)).toBe(true);
		expect(changeVerifies({ ...base, sessionAuthorUserIds: ['other', 'owner'] })).toBe(true);
	});

	it('should not verify without a change of the text', () => {
		expect(changeVerifies({ ...base, textChanged: false })).toBe(false);
	});

	it('should not verify a change by others only', () => {
		expect(changeVerifies({ ...base, sessionAuthorUserIds: ['other'] })).toBe(false);
	});

	it('should not verify a change without session authors, as every API writer passes it', () => {
		expect(changeVerifies({ ...base, sessionAuthorUserIds: [] })).toBe(false);
	});

	it('should not verify a document nobody is responsible for', () => {
		expect(changeVerifies({ ...base, responsibleUserId: null })).toBe(false);
	});
});

describe('responsibleUserIdOf', () => {
	it('should name the creator, and nobody once that account is gone', () => {
		expect(responsibleUserIdOf({ createdById: 'u1' })).toBe('u1');
		expect(responsibleUserIdOf({ createdById: null })).toBeNull();
	});
});
