import { describe, it, expect } from 'vitest';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { groups } from '#lib/server/db/schema/index.ts';
import { POST as usersPost } from './Users/+server';
import { GET as userGet, PATCH as userPatch, DELETE as userDelete } from './Users/[id]/+server';
import { POST as groupsPost } from './Groups/+server';
import { PATCH as groupPatch } from './Groups/[id]/+server';
import { GET as spConfig } from './ServiceProviderConfig/+server';

interface EvtOpts {
	db: unknown;
	teamId?: string;
	id?: string;
	url?: string;
	method?: string;
	body?: unknown;
	headers?: Record<string, string>;
}

function event(opts: EvtOpts) {
	const method = opts.method ?? (opts.body ? 'POST' : 'GET');
	return {
		locals: { db: opts.db, scimToken: opts.teamId ? { id: 'tok', teamId: opts.teamId } : null },
		url: new URL(opts.url ?? 'http://localhost/scim/v2/'),
		request: new Request('http://localhost/scim/v2/', {
			method,
			headers: { 'content-type': 'application/json', ...opts.headers },
			...(opts.body ? { body: JSON.stringify(opts.body) } : {}),
		}),
		params: { id: opts.id ?? '' },
		getClientAddress: () => '203.0.113.7',
	} as never;
}

describe('SCIM conformance (E2.3 stage d)', () => {
	const { getDb } = useTestTransaction();

	it('accepts an Entra-shaped user create and deactivation PATCH', async () => {
		const db = getDb();
		const { team } = await seedTestTeam('scim-conf', db);

		// Microsoft Entra sends name.{given,family}, emails[], externalId, active.
		const create = await usersPost(
			event({
				db,
				teamId: team.id,
				body: {
					schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
					userName: 'alice@corp.com',
					externalId: 'entra-123',
					name: { givenName: 'Alice', familyName: 'Smith' },
					emails: [{ value: 'alice@corp.com', primary: true }],
					active: true,
				},
			})
		);
		expect(create.status).toBe(201);
		const user = await create.json();
		expect(user.userName).toBe('alice@corp.com');
		expect(user.displayName).toBe('Alice Smith');
		expect(user.active).toBe(true);

		// Entra deactivation: PATCH Operations replace active=false.
		const patched = await userPatch(
			event({
				db,
				teamId: team.id,
				id: user.id,
				method: 'PATCH',
				body: {
					schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
					Operations: [{ op: 'Replace', path: 'active', value: false }],
				},
			})
		);
		expect(patched.status).toBe(200);
		expect((await patched.json()).active).toBe(false);
	});

	it('honours If-Match (412 on stale version)', async () => {
		const db = getDb();
		const { team } = await seedTestTeam('scim-ifmatch', db);
		const created = await usersPost(
			event({ db, teamId: team.id, body: { userName: 'bob@x.com' } })
		);
		const user = await created.json();

		const stale = await userDelete(
			event({
				db,
				teamId: team.id,
				id: user.id,
				method: 'DELETE',
				headers: { 'If-Match': 'W/"1"' },
			})
		);
		expect(stale.status).toBe(412);

		// The real version succeeds.
		const fresh = await userGet(event({ db, teamId: team.id, id: user.id }));
		const etag = fresh.headers.get('ETag')!;
		const ok = await userDelete(
			event({
				db,
				teamId: team.id,
				id: user.id,
				method: 'DELETE',
				headers: { 'If-Match': etag },
			})
		);
		expect(ok.status).toBe(204);
	});

	it('provisions a group and syncs members via PATCH', async () => {
		const db = getDb();
		const { team } = await seedTestTeam('scim-grp', db);
		const u = await usersPost(event({ db, teamId: team.id, body: { userName: 'm@x.com' } }));
		const userId = (await u.json()).id;

		const g = await groupsPost(
			event({ db, teamId: team.id, body: { displayName: 'Squad', externalId: 'grp-1' } })
		);
		expect(g.status).toBe(201);
		const groupId = (await g.json()).id;

		const patched = await groupPatch(
			event({
				db,
				teamId: team.id,
				id: groupId,
				method: 'PATCH',
				body: { Operations: [{ op: 'add', path: 'members', value: [{ value: userId }] }] },
			})
		);
		expect(patched.status).toBe(200);
		expect((await patched.json()).members).toHaveLength(1);
	});

	it('refuses PATCH on a system group with 403', async () => {
		const db = getDb();
		const { team } = await seedTestTeam('scim-sys', db);
		const [sys] = await db
			.insert(groups)
			.values({ teamId: team.id, name: 'Admins', isSystem: true })
			.returning({ id: groups.id });
		const res = await groupPatch(
			event({
				db,
				teamId: team.id,
				id: sys!.id,
				method: 'PATCH',
				body: { Operations: [{ op: 'replace', path: 'displayName', value: 'X' }] },
			})
		);
		expect(res.status).toBe(403);
	});

	it('discovery requires the token', async () => {
		const db = getDb();
		const { team } = await seedTestTeam('scim-disc', db);
		expect((await spConfig(event({ db }))).status).toBe(401);
		const ok = await spConfig(event({ db, teamId: team.id }));
		expect(ok.status).toBe(200);
		expect((await ok.json()).patch.supported).toBe(true);
	});
});
