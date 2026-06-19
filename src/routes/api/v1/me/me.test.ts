import { beforeAll, describe, expect, it } from 'vitest';
import { seedTestTeam, useTestTransaction } from '../../../../tests/helpers/db';
import { createApiRequestEvent } from '../../../../tests/helpers/mock-api-event';
import type { Capability } from '$lib/server/policies/capabilities';
import type { User } from '$lib/server/db/schema';
import { GET } from './+server';

/**
 * Coverage for ADR 0004 Phase 1.2: the deprecated `role` field is now
 * computed from capabilities (no longer a passthrough of `users.role`),
 * and the response carries Sunset + Link headers signalling the v0.2.0
 * removal of the field.
 *
 * The tests bypass the API-key path on purpose (cookie-session shape):
 * we pre-populate `locals.user.capabilities` so the endpoint does not
 * touch the DB, isolating the route-level logic from the capability-
 * loader (which is covered by `services/capabilities.test.ts`).
 */
describe('GET /api/v1/me — ADR 0004 Phase 1.2', () => {
	const { getDb } = useTestTransaction();
	let sysAdminUser: User;
	const memberId = '00000000-0000-4000-8000-000000000010';
	const regularEmail = 'regular@example.com';

	beforeAll(async () => {
		const seeded = await seedTestTeam('me-' + Date.now(), getDb());
		sysAdminUser = seeded.user;
	});

	function nonSysAdminUser(overrides: Partial<User> = {}): User {
		return {
			...sysAdminUser,
			id: memberId,
			email: regularEmail,
			isSystemAdmin: false,
			// `users.role` after Phase 1.1 may be 'admin' from legacy data even
			// though the user has no admin capabilities; the test verifies the
			// computed role IGNORES this column.
			role: 'admin',
			...overrides,
		};
	}

	it('system admin: role=admin, capabilities=["*"], Sunset header present', async () => {
		const event = createApiRequestEvent({
			db: getDb(),
			user: sysAdminUser,
			method: 'GET',
			path: '/api/v1/me',
		});

		const res = await GET(event);
		expect(res.status).toBe(200);

		const body = (await res.json()) as {
			data: {
				id: string;
				role: string;
				capabilities: string[];
			};
		};
		expect(body.data.id).toBe(sysAdminUser.id);
		expect(body.data.role).toBe('admin');
		expect(body.data.capabilities).toEqual(['*']);

		expect(res.headers.get('Sunset')).toMatch(/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4}/);
		expect(res.headers.get('Link')).toContain('rel="deprecation"');
	});

	it('non-sysadmin WITH settings.team_edit: role="admin" (computed, not from users.role)', async () => {
		const caps = new Set<Capability>(['settings.team_edit', 'document.create']);
		const event = createApiRequestEvent({
			db: getDb(),
			user: nonSysAdminUser({ role: 'viewer' }),
			capabilities: caps,
			method: 'GET',
			path: '/api/v1/me',
		});

		const res = await GET(event);
		const body = (await res.json()) as { data: { role: string; capabilities: string[] } };

		expect(body.data.role).toBe('admin');
		expect(body.data.capabilities).toEqual(['document.create', 'settings.team_edit']);
	});

	it('non-sysadmin WITH document.create only: role="member"', async () => {
		const caps = new Set<Capability>(['document.create', 'tag.use']);
		const event = createApiRequestEvent({
			db: getDb(),
			user: nonSysAdminUser({ role: 'admin' }),
			capabilities: caps,
			method: 'GET',
			path: '/api/v1/me',
		});

		const res = await GET(event);
		const body = (await res.json()) as { data: { role: string } };

		expect(body.data.role).toBe('member');
	});

	it('non-sysadmin WITH empty capability set: role="viewer" (ignores users.role=admin)', async () => {
		const event = createApiRequestEvent({
			db: getDb(),
			user: nonSysAdminUser({ role: 'admin' }),
			capabilities: new Set<Capability>(),
			method: 'GET',
			path: '/api/v1/me',
		});

		const res = await GET(event);
		const body = (await res.json()) as { data: { role: string } };

		expect(body.data.role).toBe('viewer');
	});

	it('Sunset header is a valid IMF-fixdate in the future', async () => {
		const event = createApiRequestEvent({
			db: getDb(),
			user: sysAdminUser,
			method: 'GET',
			path: '/api/v1/me',
		});

		const res = await GET(event);
		const sunset = res.headers.get('Sunset');
		expect(sunset).not.toBeNull();
		const parsed = new Date(sunset!);
		expect(Number.isNaN(parsed.getTime())).toBe(false);
		expect(parsed.getTime()).toBeGreaterThan(Date.now());
	});

	it('Link header references the deprecation/migration guide', async () => {
		const event = createApiRequestEvent({
			db: getDb(),
			user: sysAdminUser,
			method: 'GET',
			path: '/api/v1/me',
		});

		const res = await GET(event);
		const link = res.headers.get('Link');
		// Matches the shipped ROLE_FIELD_DEPRECATION_DOC_URL in the route — the
		// public docs guide, not the internal ADR file path (test was stale).
		expect(link).toContain('docs.orimora.com/guides/api-overview');
		expect(link).toContain('rel="deprecation"');
		expect(link).toContain('type="text/html"');
	});
});
