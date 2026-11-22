import { describe, expect, it } from 'vitest';
import { systemGroupToLegacyRole } from './legacy-role';

describe('systemGroupToLegacyRole', () => {
	it('should project the system groups onto the three legacy roles', () => {
		expect(systemGroupToLegacyRole('Admins')).toBe('admin');
		expect(systemGroupToLegacyRole('Members')).toBe('member');
		expect(systemGroupToLegacyRole('Editors')).toBe('member');
		expect(systemGroupToLegacyRole('Viewers')).toBe('viewer');
	});

	it('should return null without a system group', () => {
		expect(systemGroupToLegacyRole(null)).toBeNull();
	});
});
