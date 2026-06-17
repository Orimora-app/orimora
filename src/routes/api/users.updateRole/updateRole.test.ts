import { describe, expect, it } from 'vitest';
import { eq, and } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';
import { createApiRequestEvent } from '../../../tests/helpers/mock-api-event';
import type { Capability } from '$lib/server/policies/capabilities';
import {
	groups as groupsTable,
	groupCapabilities,
	groupMemberships,
	users,
	type User,
} from '$lib/server/db/schema';
import { addGroupMember } from '$lib/server/services/groups';
import { POST } from './+server';

/**
 * F-03-018 — deprecated `/api/users.updateRole` regression coverage.
 *
 * The route is preserved as a forwarder so external automation
 * (n8n, MCP scripts, Bash recipes) keeps working through the Sunset
 * window. Tests pin:
 *  - Forwarder semantics: legacy `role` enum → system-group pivot
 *  - Deprecation headers (Sunset, Link, Deprecation) on every response
 *  - Error-mapping (cap-denied / self-demote / last-admin) keeps the
 *    legacy 4xx surface
 *
 * Service-level invariants (last-admin guard etc.) live in
 * `groups.test.ts > updateUserSystemGroup`.
 */
describe('POST /api/users.updateRole — deprecated forwarder (F-03-018)', () => {
	const { getDb } = useTestTransaction();

	async function provision() {
		const db = getDb();
		const seed = await seedTestTeam(
			`uur-route-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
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
					email: `t-${Date.now()}@example.com`,
					name: 'T',
					teamId: seed.team.id,
				})
				.returning(),
			'route:t'
		);
		await addGroupMember(db, byName.Members, target.id);
		await addGroupMember(db, byName.Admins, seed.user.id);

		return { db, seed, sysGroups: byName, target };
	}

	// A real admin granting the admin role holds group.manage (F2).
	function adminCaps(): Set<Capability> {
		return new Set<Capability>(['member.manage_groups', 'settings.team_edit', 'group.manage']);
	}

	it('forwards role=admin → pivots to Admins system group', async () => {
		const { db, seed, sysGroups, target } = await provision();
		const event = createApiRequestEvent({
			db,
			user: { ...seed.user, isSystemAdmin: false } as User,
			capabilities: adminCaps(),
			method: 'POST',
			path: '/api/users.updateRole',
			body: { userId: target.id, role: 'admin' },
		});

		const res = await POST(event);
		expect(res.status).toBe(200);

		const memberships = await db
			.select({ groupId: groupMemberships.groupId })
			.from(groupMemberships)
			.innerJoin(groupsTable, eq(groupMemberships.groupId, groupsTable.id))
			.where(and(eq(groupMemberships.userId, target.id), eq(groupsTable.isSystem, true)));
		expect(memberships.length).toBe(1);
		expect(memberships[0]?.groupId).toBe(sysGroups.Admins);
	});

	it('forwards role=viewer → pivots to Viewers system group', async () => {
		const { db, seed, sysGroups, target } = await provision();
		const event = createApiRequestEvent({
			db,
			user: { ...seed.user, isSystemAdmin: false } as User,
			capabilities: adminCaps(),
			method: 'POST',
			path: '/api/users.updateRole',
			body: { userId: target.id, role: 'viewer' },
		});

		const res = await POST(event);
		expect(res.status).toBe(200);

		const memberships = await db
			.select({ groupId: groupMemberships.groupId })
			.from(groupMemberships)
			.innerJoin(groupsTable, eq(groupMemberships.groupId, groupsTable.id))
			.where(and(eq(groupMemberships.userId, target.id), eq(groupsTable.isSystem, true)));
		expect(memberships[0]?.groupId).toBe(sysGroups.Viewers);
	});

	it('every response carries Sunset + Link + Deprecation headers (RFC 8594 / 8288)', async () => {
		const { db, seed, target } = await provision();
		const event = createApiRequestEvent({
			db,
			user: { ...seed.user, isSystemAdmin: false } as User,
			capabilities: adminCaps(),
			method: 'POST',
			path: '/api/users.updateRole',
			body: { userId: target.id, role: 'admin' },
		});

		const res = await POST(event);
		expect(res.headers.get('Sunset')).toMatch(/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4}/);
		expect(res.headers.get('Link')).toContain('rel="deprecation"');
		expect(res.headers.get('Deprecation')).toBe('true');

		const sunsetDate = new Date(res.headers.get('Sunset')!);
		expect(Number.isNaN(sunsetDate.getTime())).toBe(false);
		expect(sunsetDate.getTime()).toBeGreaterThan(Date.now());
	});

	it('error responses also carry the deprecation headers', async () => {
		const { db, seed, target } = await provision();
		const event = createApiRequestEvent({
			db,
			user: { ...seed.user, isSystemAdmin: false } as User,
			capabilities: new Set<Capability>(),
			method: 'POST',
			path: '/api/users.updateRole',
			body: { userId: target.id, role: 'admin' },
		});

		const res = await POST(event);
		expect(res.status).toBe(403);
		expect(res.headers.get('Sunset')).not.toBeNull();
		expect(res.headers.get('Link')).toContain('rel="deprecation"');
	});

	it('blocks self-demote with 422', async () => {
		const { db, seed } = await provision();
		const event = createApiRequestEvent({
			db,
			user: { ...seed.user, isSystemAdmin: false } as User,
			capabilities: adminCaps(),
			method: 'POST',
			path: '/api/users.updateRole',
			body: { userId: seed.user.id, role: 'viewer' },
		});

		const res = await POST(event);
		expect(res.status).toBe(422);
		const body = (await res.json()) as { ok: false; error: string };
		expect(body.error.toLowerCase()).toContain('demote');
	});

	it('400 for invalid role enum', async () => {
		const { db, seed, target } = await provision();
		const event = createApiRequestEvent({
			db,
			user: { ...seed.user, isSystemAdmin: false } as User,
			capabilities: adminCaps(),
			method: 'POST',
			path: '/api/users.updateRole',
			body: { userId: target.id, role: 'super-admin' },
		});

		const res = await POST(event);
		expect(res.status).toBe(400);
	});
});
