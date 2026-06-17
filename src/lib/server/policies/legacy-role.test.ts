import { describe, expect, it } from 'vitest';
import type { Capability } from './capabilities';
import { computeLegacyRole } from './legacy-role';

function caps(...c: Capability[]): Set<Capability> {
	return new Set(c);
}

describe('computeLegacyRole', () => {
	it('system admin wins over everything else', () => {
		expect(
			computeLegacyRole({
				isSystemAdmin: true,
				capabilities: caps(),
			})
		).toBe('admin');
	});

	it('system admin flag is checked before any capability lookup', () => {
		expect(
			computeLegacyRole({
				isSystemAdmin: true,
				capabilities: caps('document.create'),
			})
		).toBe('admin');
	});

	it('settings.team_edit maps non-system-admin user to admin', () => {
		expect(
			computeLegacyRole({
				isSystemAdmin: false,
				capabilities: caps('settings.team_edit', 'document.create'),
			})
		).toBe('admin');
	});

	it('document.create without team_edit maps to member', () => {
		expect(
			computeLegacyRole({
				isSystemAdmin: false,
				capabilities: caps('document.create', 'tag.use'),
			})
		).toBe('member');
	});

	it('empty capability set without sysadmin flag maps to viewer', () => {
		expect(
			computeLegacyRole({
				isSystemAdmin: false,
				capabilities: caps(),
			})
		).toBe('viewer');
	});

	it('read-only caps (tag.use only) without document.create maps to viewer', () => {
		expect(
			computeLegacyRole({
				isSystemAdmin: false,
				capabilities: caps('tag.use'),
			})
		).toBe('viewer');
	});

	it('settings.audit alone is NOT enough for admin (only team_edit is)', () => {
		expect(
			computeLegacyRole({
				isSystemAdmin: false,
				capabilities: caps('settings.audit', 'document.create'),
			})
		).toBe('member');
	});
});
