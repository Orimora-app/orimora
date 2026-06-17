import { describe, it, expect } from 'vitest';
import { can, assertCan, toCapabilityUser, isSystemAdmin } from './index';
import type { CapabilityUser, ResourceContext } from './index';
import type { Capability } from './capabilities';

// ── Test factories ────────────────────────────────────────────────────────────

function makeUser(caps: Capability[], sysAdmin = false): CapabilityUser {
	return { isSystemAdmin: sysAdmin, capabilities: new Set(caps) };
}

const adminUser = makeUser([], true);
const editorUser = makeUser([
	'document.create',
	'collection.create',
	'tag.create',
	'tag.use',
	'template.create',
	'document.delete_any',
	'document.archive_any',
	'collection.delete_any',
	'collection.manage_permissions',
	'tag.manage',
	'tag.manage_permissions',
	'template.update_any',
	'template.delete_any',
	'member.invite',
	'comment.delete_any',
]);
const memberUser = makeUser([
	'document.create',
	'collection.create',
	'tag.create',
	'tag.use',
	'template.create',
]);
const viewerUser = makeUser([]);

// ── can() — basic capability checks ─────────────────────────────────────────

describe('can()', () => {
	it('returns false for null user', () => {
		expect(can(null, 'document.create')).toBe(false);
	});

	it('system admin bypasses all checks', () => {
		for (const cap of [
			'document.create',
			'settings.team_edit',
			'developer.webhook',
			'group.manage',
		] as Capability[]) {
			expect(can(adminUser, cap)).toBe(true);
		}
	});

	it('viewer has no capabilities', () => {
		expect(can(viewerUser, 'document.create')).toBe(false);
		expect(can(viewerUser, 'tag.use')).toBe(false);
	});

	it('member can create documents', () => {
		expect(can(memberUser, 'document.create')).toBe(true);
	});

	it('member cannot manage groups', () => {
		expect(can(memberUser, 'group.manage')).toBe(false);
	});

	it('editor can create and manage documents', () => {
		expect(can(editorUser, 'document.create')).toBe(true);
		expect(can(editorUser, 'document.delete_any')).toBe(true);
	});

	it('editor cannot edit team settings', () => {
		expect(can(editorUser, 'settings.team_edit')).toBe(false);
	});

	it('editor cannot manage developer tools', () => {
		expect(can(editorUser, 'developer.webhook')).toBe(false);
		expect(can(editorUser, 'developer.api_key')).toBe(false);
	});
});

// ── can() — with resource context ────────────────────────────────────────────

describe('can() with resource context', () => {
	it('system admin ignores resource context', () => {
		const resource: ResourceContext = { type: 'document', effectivePermission: 'read_only' };
		expect(can(adminUser, 'document.create', resource)).toBe(true);
	});

	it('allows write when effectivePermission is read_write', () => {
		const resource: ResourceContext = { type: 'document', effectivePermission: 'read_write' };
		expect(can(memberUser, 'document.create', resource)).toBe(true);
	});

	it('denies write when effectivePermission is read_only', () => {
		const resource: ResourceContext = { type: 'document', effectivePermission: 'read_only' };
		expect(can(memberUser, 'document.create', resource)).toBe(false);
	});

	it('requires admin level for collection delete', () => {
		const rw: ResourceContext = { type: 'collection', effectivePermission: 'read_write' };
		const adm: ResourceContext = { type: 'collection', effectivePermission: 'admin' };
		expect(can(editorUser, 'collection.delete_any', rw)).toBe(false);
		expect(can(editorUser, 'collection.delete_any', adm)).toBe(true);
	});

	it('owner bypasses resource-level check for most ops', () => {
		const resource: ResourceContext = {
			type: 'document',
			effectivePermission: 'read_only',
			isOwner: true,
		};
		expect(can(memberUser, 'document.create', resource)).toBe(true);
	});

	it('falls through to capability-only check for resource-level-FREE capabilities', () => {
		// `collection.create` is in RESOURCE_LEVEL_FREE — no resource-level
		// constraint, only the capability matters.
		const resource: ResourceContext = { type: 'collection', effectivePermission: null };
		expect(can(memberUser, 'collection.create', resource)).toBe(true);
		expect(can(viewerUser, 'collection.create', resource)).toBe(false);
	});

	// ── F-02-013 fail-closed regression ──────────────────────────────────────

	it('fails CLOSED when a resource-aware capability has no explicit permission (F-02-013)', () => {
		// Pre-fix: `document.create` with `effectivePermission: null` returned `true`
		// (silent permission grant). Post-fix: returns `false`.
		const resource: ResourceContext = { type: 'document', effectivePermission: null };
		expect(can(memberUser, 'document.create', resource)).toBe(false);
	});

	it('fails CLOSED for admin-level capability without explicit grant', () => {
		const resource: ResourceContext = { type: 'document', effectivePermission: null };
		expect(can(editorUser, 'document.delete_any', resource)).toBe(false);
	});

	it('fails CLOSED for tag-level capability without explicit grant', () => {
		const resource: ResourceContext = { type: 'tag', effectivePermission: null };
		expect(can(editorUser, 'tag.use', resource)).toBe(false);
	});

	it('still passes when explicit permission matches (no regression on happy path)', () => {
		const rw: ResourceContext = { type: 'document', effectivePermission: 'read_write' };
		expect(can(memberUser, 'document.create', rw)).toBe(true);
	});
});

// ── assertCan() ───────────────────────────────────────────────────────────────

describe('assertCan()', () => {
	it('does not throw when permitted', () => {
		expect(() => assertCan(memberUser, 'document.create')).not.toThrow();
	});

	it('throws when denied', () => {
		expect(() => assertCan(viewerUser, 'document.create')).toThrow(/Forbidden/);
	});

	it('throws for null user', () => {
		expect(() => assertCan(null, 'document.create')).toThrow(/Forbidden/);
	});
});

// ── Multi-group union ─────────────────────────────────────────────────────────

describe('multi-group capability union', () => {
	it('union of two groups grants capabilities from both', () => {
		const groupA: Capability[] = ['document.create'];
		const groupB: Capability[] = ['tag.create', 'member.invite'];
		// Union is the responsibility of loadUserCapabilities; here we test can() accepts it
		const combined = makeUser([...groupA, ...groupB]);
		expect(can(combined, 'document.create')).toBe(true);
		expect(can(combined, 'tag.create')).toBe(true);
		expect(can(combined, 'member.invite')).toBe(true);
		expect(can(combined, 'settings.team_edit')).toBe(false);
	});
});

// ── toCapabilityUser() ────────────────────────────────────────────────────────

describe('toCapabilityUser()', () => {
	it('maps SessionUser fields correctly', () => {
		const mockSession = {
			id: 'u1',
			email: 'a@b.com',
			name: 'Test',
			isSystemAdmin: false,
			teamId: 't1',
			role: 'member' as const,
			timezone: 'UTC',
			locale: 'en',
			createdAt: new Date(),
			lastActiveAt: null,
			suspendedAt: null,
			gamificationOptOut: false,
			notificationPreferences: null,
			avatarUrl: null,
			fontPreset: null,
			editorSettings: null,
			preferences: {},
			capabilities: new Set<Capability>(),
		};
		const caps = new Set<Capability>(['document.create']);
		const cu = toCapabilityUser(mockSession, caps);
		expect(cu.isSystemAdmin).toBe(false);
		expect(cu.capabilities).toBe(caps);
	});
});

// ── isSystemAdmin() helper ───────────────────────────────────────────────────

describe('isSystemAdmin()', () => {
	it('returns true for system admin', () => {
		expect(isSystemAdmin(adminUser)).toBe(true);
	});

	it('returns false for regular user', () => {
		expect(isSystemAdmin(memberUser)).toBe(false);
	});

	it('returns false for null', () => {
		expect(isSystemAdmin(null)).toBe(false);
	});
});
