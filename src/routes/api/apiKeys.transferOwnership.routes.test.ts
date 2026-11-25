/**
 * E7 ownership-transfer endpoints — route-level deny matrix + delegation.
 * The service is exhaustively unit-tested (api-key-ownership.test.ts); these pin
 * the route concerns: the `developer.api_key` capability gate, Zod validation, and
 * that the handlers delegate + map service errors. `locals.session` is left unset
 * so `requireStepUp` treats the caller as non-interactive (passes through).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { POST as initiate } from './apiKeys.transferOwnership.initiate/+server';
import { POST as accept } from './apiKeys.transferOwnership.accept/+server';
import { POST as cancel } from './apiKeys.transferOwnership.cancel/+server';
import { GET as list } from './apiKeys.transferOwnership.list/+server';
import { createApiKey } from '#lib/server/services/api-keys.ts';
import { apiKeys, users } from '#lib/server/db/schema/index.ts';
import { eq } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../tests/helpers/db';

const CAP = 'developer.api_key';

function makeEvent(
	method: 'POST' | 'GET',
	path: string,
	body: unknown,
	locals: {
		db: unknown;
		user: { id: string; teamId: string; isSystemAdmin?: boolean } | null;
		capabilities?: Set<string>;
	}
): RequestEvent {
	return {
		locals: { ...locals, session: undefined, apiKey: null },
		route: { id: `/api/${path}` },
		request: new Request(`http://localhost/api/${path}`, {
			method,
			headers: { 'content-type': 'application/json' },
			...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
		}),
	} as unknown as RequestEvent;
}

describe('E7 ownership-transfer endpoints', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let ownerId: string;
	let recipientId: string;
	let keyId: string;

	beforeEach(async () => {
		const db = getDb();
		const seed = await seedTestTeam('e7-route-' + Date.now(), db);
		teamId = seed.team.id;
		ownerId = seed.user.id;
		const r = takeFirst(
			await db
				.insert(users)
				.values({ email: `e7r-${Date.now()}@e.com`, name: 'R', teamId, role: 'member' })
				.returning()
		);
		recipientId = r.id;
		keyId = (await createApiKey(db, ownerId, teamId, 'K')).id;
	});

	const ownerLocals = (caps: string[] = [CAP]) => ({
		db: getDb(),
		user: { id: ownerId, teamId },
		capabilities: new Set(caps),
	});
	const recipientLocals = (caps: string[] = [CAP]) => ({
		db: getDb(),
		user: { id: recipientId, teamId },
		capabilities: new Set(caps),
	});

	it('initiate without developer.api_key → 403', async () => {
		const res = await initiate(
			makeEvent(
				'POST',
				'apiKeys.transferOwnership.initiate',
				{ keyId, toUserId: recipientId },
				ownerLocals([])
			)
		);
		expect(res.status).toBe(403);
	});

	it('initiate with invalid body → 400', async () => {
		const res = await initiate(
			makeEvent(
				'POST',
				'apiKeys.transferOwnership.initiate',
				{ keyId: 'not-a-uuid' },
				ownerLocals()
			)
		);
		expect(res.status).toBe(400);
	});

	it('initiate happy path → 201 pending', async () => {
		const res = await initiate(
			makeEvent(
				'POST',
				'apiKeys.transferOwnership.initiate',
				{ keyId, toUserId: recipientId },
				ownerLocals()
			)
		);
		expect(res.status).toBe(201);
		const json = await res.json();
		expect(json.data.status).toBe('pending');
	});

	it('full flow: initiate → recipient accepts → ownership moved', async () => {
		const db = getDb();
		const initRes = await initiate(
			makeEvent(
				'POST',
				'apiKeys.transferOwnership.initiate',
				{ keyId, toUserId: recipientId },
				ownerLocals()
			)
		);
		const transferId = (await initRes.json()).data.id as string;

		const acceptRes = await accept(
			makeEvent('POST', 'apiKeys.transferOwnership.accept', { transferId }, recipientLocals())
		);
		expect(acceptRes.status).toBe(200);
		expect((await acceptRes.json()).data.status).toBe('accepted');

		const [key] = await db
			.select({ userId: apiKeys.userId })
			.from(apiKeys)
			.where(eq(apiKeys.id, keyId));
		expect(key?.userId).toBe(recipientId);
	});

	it('accept without developer.api_key → 403', async () => {
		const initRes = await initiate(
			makeEvent(
				'POST',
				'apiKeys.transferOwnership.initiate',
				{ keyId, toUserId: recipientId },
				ownerLocals()
			)
		);
		const transferId = (await initRes.json()).data.id as string;
		const res = await accept(
			makeEvent(
				'POST',
				'apiKeys.transferOwnership.accept',
				{ transferId },
				recipientLocals([])
			)
		);
		expect(res.status).toBe(403);
	});

	it('cancel by the initiator → 200 cancelled; then list is empty', async () => {
		const initRes = await initiate(
			makeEvent(
				'POST',
				'apiKeys.transferOwnership.initiate',
				{ keyId, toUserId: recipientId },
				ownerLocals()
			)
		);
		const transferId = (await initRes.json()).data.id as string;
		const cancelRes = await cancel(
			makeEvent('POST', 'apiKeys.transferOwnership.cancel', { transferId }, ownerLocals())
		);
		expect(cancelRes.status).toBe(200);
		expect((await cancelRes.json()).data.status).toBe('cancelled');

		const listRes = await list(
			makeEvent('GET', 'apiKeys.transferOwnership.list', null, recipientLocals())
		);
		const listJson = await listRes.json();
		expect(listJson.data.incoming).toHaveLength(0);
	});

	it('list shows the pending transfer as incoming for the recipient', async () => {
		await initiate(
			makeEvent(
				'POST',
				'apiKeys.transferOwnership.initiate',
				{ keyId, toUserId: recipientId },
				ownerLocals()
			)
		);
		const listRes = await list(
			makeEvent('GET', 'apiKeys.transferOwnership.list', null, recipientLocals())
		);
		const listJson = await listRes.json();
		expect(listJson.data.incoming).toHaveLength(1);
		expect(listJson.data.incoming[0].toUserId).toBe(recipientId);
	});
});
