import { beforeAll, describe, expect, it } from 'vitest';
import { seedTestTeam, useTestTransaction } from '../../../../tests/helpers/db';
import { createApiRequestEvent } from '../../../../tests/helpers/mock-api-event';
import type { Capability } from '#lib/server/policies/capabilities.ts';
import type { User } from '#lib/server/db/schema/index.ts';
import { GET } from './+server';

/**
 * Coverage for `/api/v1/me`: the response carries identity plus the
 * capability set, and no longer the legacy `role` field or its Sunset
 * signalling (removed after the announced Sunset on 2026-11-15, ADR 0004).
 *
 * The tests bypass the API-key path on purpose (cookie-session shape):
 * we pre-populate `locals.user.capabilities` so the endpoint does not
 * touch the DB, isolating the route-level logic from the capability-
 * loader (which is covered by `services/capabilities.test.ts`).
 */
describe('GET /api/v1/me', () => {
	const { getDb } = useTestTransaction();
	let sysAdminUser: User;
	const memberId = '00000000-0000-4000-8000-000000000010';
	const regularEmail = 'regular@example.com';

	beforeAll(async () => {
		const seeded = await seedTestTeam('me-' + Date.now(), getDb());
		sysAdminUser = seeded.user;
	});

	function nonSysAdminUser(): User {
		return {
			...sysAdminUser,
			id: memberId,
			email: regularEmail,
			isSystemAdmin: false,
		};
	}

	it('should return the wildcard capability for a system admin', async () => {
		const event = createApiRequestEvent({
			db: getDb(),
			user: sysAdminUser,
			method: 'GET',
			path: '/api/v1/me',
		});

		const res = await GET(event);
		expect(res.status).toBe(200);

		const body = (await res.json()) as { data: { id: string; capabilities: string[] } };
		expect(body.data.id).toBe(sysAdminUser.id);
		expect(body.data.capabilities).toEqual(['*']);
	});

	it('should return the sorted capability set for a regular user', async () => {
		const caps = new Set<Capability>(['settings.team_edit', 'document.create']);
		const event = createApiRequestEvent({
			db: getDb(),
			user: nonSysAdminUser(),
			capabilities: caps,
			method: 'GET',
			path: '/api/v1/me',
		});

		const res = await GET(event);
		const body = (await res.json()) as { data: { id: string; capabilities: string[] } };

		expect(body.data.id).toBe(memberId);
		expect(body.data.capabilities).toEqual(['document.create', 'settings.team_edit']);
	});

	it('should not expose the removed role field or its Sunset headers', async () => {
		const event = createApiRequestEvent({
			db: getDb(),
			user: sysAdminUser,
			method: 'GET',
			path: '/api/v1/me',
		});

		const res = await GET(event);
		const body = (await res.json()) as { data: Record<string, unknown> };

		expect(Object.keys(body.data).sort()).toEqual([
			'capabilities',
			'email',
			'id',
			'name',
			'teamId',
		]);
		expect(res.headers.get('Sunset')).toBeNull();
		expect(res.headers.get('Link')).toBeNull();
	});
});
