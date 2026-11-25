import { describe, it, expect } from 'vitest';
import { seedTestTeam, useTestTransaction } from '../../../../tests/helpers/db';
import { GET, POST } from './+server';

/** Builds a stub RequestEvent for the SCIM route handlers. */
function event(opts: { db: unknown; teamId?: string; url?: string; body?: unknown }) {
	return {
		locals: { db: opts.db, scimToken: opts.teamId ? { id: 'tok', teamId: opts.teamId } : null },
		url: new URL(opts.url ?? 'http://localhost/scim/v2/Users'),
		request: new Request('http://localhost/scim/v2/Users', {
			method: opts.body ? 'POST' : 'GET',
			...(opts.body
				? {
						body: JSON.stringify(opts.body),
						headers: { 'content-type': 'application/json' },
					}
				: {}),
		}),
		params: {},
		getClientAddress: () => '127.0.0.1',
	} as never;
}

describe('SCIM /Users route (E2.3 stage b)', () => {
	const { getDb } = useTestTransaction();

	it('returns 401 without a SCIM token', async () => {
		const res = await GET(event({ db: getDb() }));
		expect(res.status).toBe(401);
		expect(res.headers.get('Content-Type')).toContain('application/scim+json');
	});

	it('creates a user (201) and lists it (200 ListResponse)', async () => {
		const db = getDb();
		const { team } = await seedTestTeam('scim-route', db);

		const created = await POST(
			event({ db, teamId: team.id, body: { userName: 'route@x.com', externalId: 'r1' } })
		);
		expect(created.status).toBe(201);
		const body = await created.json();
		expect(body.userName).toBe('route@x.com');
		expect(body.id).toBeTruthy();
		expect(created.headers.get('Location')).toContain(`/Users/${body.id}`);

		// Idempotent re-create → 200, same id.
		const again = await POST(
			event({ db, teamId: team.id, body: { userName: 'route@x.com', externalId: 'r1' } })
		);
		expect(again.status).toBe(200);
		expect((await again.json()).id).toBe(body.id);

		const list = await GET(
			event({
				db,
				teamId: team.id,
				url: 'http://localhost/scim/v2/Users?filter=userName eq "route@x.com"',
			})
		);
		expect(list.status).toBe(200);
		const listBody = await list.json();
		expect(listBody.schemas).toContain('urn:ietf:params:scim:api:messages:2.0:ListResponse');
		expect(listBody.totalResults).toBe(1);
		expect(listBody.Resources[0].userName).toBe('route@x.com');
	});

	it('returns 400 for an invalid filter', async () => {
		const db = getDb();
		const { team } = await seedTestTeam('scim-route-bad', db);
		const res = await GET(
			event({ db, teamId: team.id, url: 'http://localhost/scim/v2/Users?filter=bogus' })
		);
		expect(res.status).toBe(400);
		expect((await res.json()).scimType).toBe('invalidFilter');
	});

	it('A3-M-11: provisioning writes an audit event with actor=null + scimTokenId', async () => {
		const db = getDb();
		const { eq, and } = await import('drizzle-orm');
		const { auditEvents } = await import('#lib/server/db/schema/index.ts');
		const { team } = await seedTestTeam('scim-audit', db);

		const created = await POST(
			event({ db, teamId: team.id, body: { userName: 'audited@x.com', externalId: 'a1' } })
		);
		expect(created.status).toBe(201);

		const [row] = await db
			.select()
			.from(auditEvents)
			.where(
				and(eq(auditEvents.teamId, team.id), eq(auditEvents.action, 'scim.user.provision'))
			);

		expect(row).toBeDefined();
		// Machine actor: no human user, token id captured in metadata.
		expect(row!.actorId).toBeNull();
		expect((row!.metadata as Record<string, unknown>).scimTokenId).toBe('tok');
		expect(row!.resourceType).toBe('user');
	});
});
