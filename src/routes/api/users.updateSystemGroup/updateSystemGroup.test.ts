import { describe, expect, it } from 'vitest';
import { eq, and } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';
import { createApiRequestEvent } from '../../../tests/helpers/mock-api-event';
import type { Capability } from '#lib/server/policies/capabilities.ts';
import {
	groups as groupsTable,
	groupCapabilities,
	groupMemberships,
	users,
	type User,
} from '#lib/server/db/schema/index.ts';
import { addGroupMember } from '#lib/server/services/groups.ts';
import { POST } from './+server';

/**
 * Route-level tests for `/api/users.updateSystemGroup` (F-03-018).
 *
 * Service-level invariants (last-admin guard, transactional pivot,
 * custom-group preservation) live in `groups.test.ts`. These tests
 * focus on the HTTP-edge: auth gating, request-body validation,
 * self-modification guard, error-code mapping.
 *
 * The fixture provisions the 4 system groups + `settings.team_edit`
 * cap on Admins so the route hits the same world the production
 * `bootstrapSystemGroups` invariant guarantees.
 */
describe('POST /api/users.updateSystemGroup — F-03-018', () => {
	const { getDb } = useTestTransaction();

	async function provision() {
		const db = getDb();
		const seed = await seedTestTeam(
			`uusg-route-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
			db
		);

		const sysGroups = await db
			.insert(groupsTable)
			.values([
				{ teamId: seed.team.id, name: 'Admins', isSystem: true },
				{ teamId: seed.team.id, name: 'Editors', isSystem: true },
				{ teamId: seed.team.id, name: 'Members', isSystem: true },
				{ teamId: seed.team.id, name: 'Viewers', isSystem: true },
			])
			.returning();
		const byName = Object.fromEntries(sysGroups.map((g) => [g.name, g.id])) as Record<
			'Admins' | 'Editors' | 'Members' | 'Viewers',
			string
		>;
		await db
			.insert(groupCapabilities)
			.values({ groupId: byName.Admins, capability: 'settings.team_edit' });

		const target = takeFirst(
			await db
				.insert(users)
				.values({
					email: `target-${Date.now()}@example.com`,
					name: 'Target',
					teamId: seed.team.id,
				})
				.returning(),
			'route:target'
		);
		await addGroupMember(db, byName.Members, target.id);

		return { db, seed, sysGroups: byName, target };
	}

	// A real admin grants Admins → must hold group.manage (F2).
	function adminCaps(): Set<Capability> {
		return new Set<Capability>(['member.manage_groups', 'settings.team_edit', 'group.manage']);
	}

	it('cap-gated: returns 403 when caller lacks member.manage_groups', async () => {
		const { db, seed, target } = await provision();
		const event = createApiRequestEvent({
			db,
			user: { ...seed.user, isSystemAdmin: false } as User,
			capabilities: new Set<Capability>(),
			method: 'POST',
			path: '/api/users.updateSystemGroup',
			body: { userId: target.id, systemGroup: 'Admins' },
		});

		const res = await POST(event);
		expect(res.status).toBe(403);
		const body = (await res.json()) as { ok: false; error: string };
		expect(body.ok).toBe(false);
	});

	it('F2: member.manage_groups WITHOUT group.manage cannot grant Admins (escalation block)', async () => {
		const { db, seed, target } = await provision();
		const event = createApiRequestEvent({
			db,
			user: { ...seed.user, isSystemAdmin: false } as User,
			// Editor-like: manage_groups but not group.manage → may not grant Admins.
			capabilities: new Set<Capability>(['member.manage_groups']),
			method: 'POST',
			path: '/api/users.updateSystemGroup',
			body: { userId: target.id, systemGroup: 'Admins' },
		});
		const res = await POST(event);
		expect(res.status).toBe(403);
		const body = (await res.json()) as { ok: false; error: string };
		expect(body.error.toLowerCase()).toContain('administrator');
	});

	it('member.manage_groups (no group.manage) CAN still assign a non-admin group', async () => {
		const { db, seed, target } = await provision();
		const event = createApiRequestEvent({
			db,
			user: { ...seed.user, isSystemAdmin: false } as User,
			capabilities: new Set<Capability>(['member.manage_groups']),
			method: 'POST',
			path: '/api/users.updateSystemGroup',
			body: { userId: target.id, systemGroup: 'Editors' },
		});
		const res = await POST(event);
		expect(res.status).toBe(200);
	});

	it('400 on invalid body (unknown systemGroup name)', async () => {
		const { db, seed, target } = await provision();
		const event = createApiRequestEvent({
			db,
			user: { ...seed.user, isSystemAdmin: false } as User,
			capabilities: adminCaps(),
			method: 'POST',
			path: '/api/users.updateSystemGroup',
			body: { userId: target.id, systemGroup: 'FooBar' },
		});

		const res = await POST(event);
		expect(res.status).toBe(400);
	});

	it('422 self-protection: caller cannot move themselves OUT of Admins', async () => {
		const { db, seed, sysGroups } = await provision();
		// Caller is also in Admins — needs to be a real admin to even
		// hit the self-check (cap-check guards it first).
		await addGroupMember(db, sysGroups.Admins, seed.user.id);

		const event = createApiRequestEvent({
			db,
			user: { ...seed.user, isSystemAdmin: false } as User,
			capabilities: adminCaps(),
			method: 'POST',
			path: '/api/users.updateSystemGroup',
			body: { userId: seed.user.id, systemGroup: 'Members' },
		});

		const res = await POST(event);
		expect(res.status).toBe(422);
		const body = (await res.json()) as { ok: false; error: string };
		expect(body.error.toLowerCase()).toContain('admins');
	});

	it('200 happy-path: promotes Members → Admins and returns new state', async () => {
		const { db, seed, sysGroups, target } = await provision();
		// Caller in Admins so last-admin guard does not fire when target
		// later gets demoted in other tests.
		await addGroupMember(db, sysGroups.Admins, seed.user.id);

		const event = createApiRequestEvent({
			db,
			user: { ...seed.user, isSystemAdmin: false } as User,
			capabilities: adminCaps(),
			method: 'POST',
			path: '/api/users.updateSystemGroup',
			body: { userId: target.id, systemGroup: 'Admins' },
		});

		const res = await POST(event);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			ok: true;
			data: { id: string; teamId: string; systemGroup: string };
		};
		expect(body.data.systemGroup).toBe('Admins');

		const memberships = await db
			.select({ groupId: groupMemberships.groupId })
			.from(groupMemberships)
			.innerJoin(groupsTable, eq(groupMemberships.groupId, groupsTable.id))
			.where(and(eq(groupMemberships.userId, target.id), eq(groupsTable.isSystem, true)));
		expect(memberships.length).toBe(1);
		expect(memberships[0]?.groupId).toBe(sysGroups.Admins);
	});

	it('404 when target user belongs to a different team (cross-team isolation)', async () => {
		const { db, seed } = await provision();
		const other = await provision();

		await addGroupMember(db, (await provisionGroups(seed)).Admins, seed.user.id);

		const event = createApiRequestEvent({
			db,
			user: { ...seed.user, isSystemAdmin: false } as User,
			capabilities: adminCaps(),
			method: 'POST',
			path: '/api/users.updateSystemGroup',
			body: { userId: other.target.id, systemGroup: 'Admins' },
		});

		const res = await POST(event);
		expect(res.status).toBe(404);
	});

	// Idempotent helper used only by the cross-team test above so the
	// arrangement reads top-down. Provisioning system groups twice is
	// safe in test setup because each `provision()` returns its own
	// fresh team.
	async function provisionGroups(seed: { user: User; team: { id: string } }) {
		const db = getDb();
		const sysGroups = await db
			.select({ id: groupsTable.id, name: groupsTable.name })
			.from(groupsTable)
			.where(and(eq(groupsTable.teamId, seed.team.id), eq(groupsTable.isSystem, true)));
		return Object.fromEntries(sysGroups.map((g) => [g.name, g.id])) as Record<
			'Admins' | 'Editors' | 'Members' | 'Viewers',
			string
		>;
	}
});
