/**
 * "Senden an" API routes. Thin handlers over the push-endpoints service (tested in
 * services/push-endpoints.test.ts). Here we verify the route wiring: capability
 * gating at the boundary (publishing.manage for CRUD; document.send for send) and
 * AccessDenied → HTTP status. SSRF + queue are mocked.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';

vi.mock('#lib/server/utils/ssrf.ts', async () => {
	const actual = await vi.importActual<typeof import('#lib/server/utils/ssrf.ts')>(
		'#lib/server/utils/ssrf.ts'
	);
	return { ...actual, validateWebhookUrl: vi.fn().mockResolvedValue(undefined) };
});
const queuePushDelivery = vi.fn().mockResolvedValue(undefined);
vi.mock('#lib/server/queues/index.ts', () => ({ queuePushDelivery }));

import { POST as createRoute } from './push.endpoints.create/+server';
import { POST as listRoute } from './push.endpoints.list/+server';
import { POST as sendRoute } from './push.send/+server';
import { createPushEndpoint } from '#lib/server/services/push-endpoints.ts';
import { createCollection } from '#lib/server/services/collections.ts';
import { createDocument } from '#lib/server/services/documents.ts';
import { seedTestTeam, useTestTransaction } from '../../tests/helpers/db';
import { createApiRequestEvent } from '../../tests/helpers/mock-api-event';
import type { User } from '#lib/server/db/schema/index.ts';
import type { Capability } from '#lib/server/policies/capabilities.ts';
import type { DbOrTx } from '#lib/server/db/index.ts';

describe('Push routes (Integration)', () => {
	const { getDb } = useTestTransaction();
	let user: User;
	let teamId: string;
	let documentId: string;

	beforeAll(async () => {
		const db = getDb();
		const seeded = await seedTestTeam('push-routes-' + Date.now(), db);
		user = { ...seeded.user, isSystemAdmin: false };
		teamId = seeded.team.id;
		const col = await createCollection(db, {
			name: 'Docs',
			teamId: seeded.team.id,
			createdById: user.id,
		});
		const doc = await createDocument(db, {
			title: 'Hi',
			teamId: seeded.team.id,
			createdById: user.id,
			collectionId: col.id,
		});
		documentId = doc.id;
	});

	function event(opts: { db: DbOrTx; path: string; body: unknown; capabilities?: Capability[] }) {
		return createApiRequestEvent({
			db: opts.db,
			user,
			method: 'POST',
			path: opts.path,
			body: opts.body,
			capabilities: new Set(opts.capabilities ?? []),
		});
	}

	it('create returns 201 + secret for publishing.manage', async () => {
		const res = await createRoute(
			event({
				db: getDb(),
				path: '/push.endpoints.create',
				body: { label: 'n8n', url: 'https://hooks.example.com/x' },
				capabilities: ['publishing.manage'],
			})
		);
		expect(res.status).toBe(201);
		const json = await res.json();
		expect(json.ok).toBe(true);
		expect(json.data.secret).toBeTruthy();
		expect(json.data).not.toHaveProperty('secretEncrypted');
	});

	it('create is 403 without publishing.manage', async () => {
		const res = await createRoute(
			event({
				db: getDb(),
				path: '/push.endpoints.create',
				body: { label: 'x', url: 'https://hooks.example.com/x' },
				capabilities: ['document.send'],
			})
		);
		expect(res.status).toBe(403);
	});

	it('list is readable by a document.send holder (no secrets)', async () => {
		const db = getDb();
		await createPushEndpoint(db, teamId, user.id, {
			label: 'l',
			url: 'https://hooks.example.com/l',
		});
		const res = await listRoute(
			event({ db, path: '/push.endpoints.list', body: {}, capabilities: ['document.send'] })
		);
		expect(res.status).toBe(200);
		const json = await res.json();
		expect(json.data.endpoints.length).toBeGreaterThanOrEqual(1);
		for (const e of json.data.endpoints) expect(e).not.toHaveProperty('secret');
	});

	it('send queues for a document.send holder (owner)', async () => {
		const db = getDb();
		const { endpoint } = await createPushEndpoint(db, teamId, user.id, {
			label: 's',
			url: 'https://hooks.example.com/s',
		});
		queuePushDelivery.mockClear();
		const res = await sendRoute(
			event({
				db,
				path: '/push.send',
				body: { documentId, endpointId: endpoint.id },
				capabilities: ['document.send'],
			})
		);
		expect(res.status).toBe(200);
		expect(queuePushDelivery).toHaveBeenCalledOnce();
	});

	it('send maps missing document.send to 403 (NO_CAPABILITY)', async () => {
		const db = getDb();
		const { endpoint } = await createPushEndpoint(db, teamId, user.id, {
			label: 's2',
			url: 'https://hooks.example.com/s2',
		});
		const res = await sendRoute(
			event({
				db,
				path: '/push.send',
				body: { documentId, endpointId: endpoint.id },
				capabilities: [],
			})
		);
		expect(res.status).toBe(403);
	});
});
