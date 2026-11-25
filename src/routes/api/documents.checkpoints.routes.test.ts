/**
 * Option C Phase 4 — checkpoint + history-restore endpoints. The service is
 * exhaustively tested (incl. the restore merge via the tx-bound collab server);
 * these pin route concerns: validation, happy create/list, and that the service's
 * write-ACL denies a stranger BEFORE the Port (no collab singleton needed).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { POST as createCp } from './documents.checkpoint.create/+server';
import { GET as listCps } from './documents.checkpoints/+server';
import { POST as restore } from './documents.historyRestore/+server';
import { seedTestTeam, useTestTransaction } from '../../tests/helpers/db';
import { createCollection } from '#lib/server/services/collections.ts';
import { createDocument } from '#lib/server/services/documents.ts';

function postEvent(
	path: string,
	body: unknown,
	locals: { db: unknown; user: { id: string; teamId: string } | null }
): RequestEvent {
	return {
		locals: { session: undefined, apiKey: null, capabilities: new Set(), ...locals },
		route: { id: `/api/${path}` },
		request: new Request(`http://localhost/api/${path}`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body),
		}),
	} as unknown as RequestEvent;
}
function getEvent(
	path: string,
	query: Record<string, string>,
	locals: { db: unknown; user: { id: string; teamId: string } | null }
): RequestEvent {
	const url = new URL(`http://localhost/api/${path}?${new URLSearchParams(query)}`);
	return {
		locals: { session: undefined, apiKey: null, capabilities: new Set(), ...locals },
		url,
		route: { id: `/api/${path}` },
		request: new Request(url),
	} as unknown as RequestEvent;
}

describe('Option C checkpoint/restore endpoints', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let ownerId: string;
	let documentId: string;

	beforeAll(async () => {
		const db = getDb();
		const seed = await seedTestTeam('cproute-' + Date.now(), db);
		teamId = seed.team.id;
		ownerId = seed.user.id;
		const col = await createCollection(db, { name: 'CPR', teamId, createdById: ownerId });
		const doc = await createDocument(db, {
			title: 'CPR',
			teamId,
			collectionId: col.id,
			createdById: ownerId,
		});
		documentId = doc.id;
	});

	// A team member with the write capability (the realistic checkpoint author).
	const ownerLocals = () => ({
		db: getDb(),
		user: { id: ownerId, teamId },
		capabilities: new Set(['document.create']),
	});

	it('checkpoint.create → 201, then checkpoints list → 200 with it', async () => {
		const res = await createCp(
			postEvent('documents.checkpoint.create', { documentId, label: 'v1' }, ownerLocals())
		);
		expect(res.status).toBe(201);

		const listRes = await listCps(
			getEvent('documents.checkpoints', { id: documentId }, ownerLocals())
		);
		expect(listRes.status).toBe(200);
		const json = await listRes.json();
		expect(json.data).toHaveLength(1);
		expect(json.data[0].label).toBe('v1');
	});

	it('checkpoint.create with an empty label → 400', async () => {
		const res = await createCp(
			postEvent('documents.checkpoint.create', { documentId, label: '' }, ownerLocals())
		);
		expect(res.status).toBe(400);
	});

	it('historyRestore with an invalid body → 400', async () => {
		const res = await restore(
			postEvent('documents.historyRestore', { nope: true }, ownerLocals())
		);
		expect(res.status).toBe(400);
	});

	it('historyRestore by a stranger is denied before the Port (capability gate → 403)', async () => {
		const db = getDb();
		const other = await seedTestTeam('cproute-other-' + Date.now(), db);
		// No write capability → assertResourceAccess denies (capability is checked
		// before the resource lookup) without ever opening a collab connection.
		const res = await restore(
			postEvent(
				'documents.historyRestore',
				{ documentId, toSeq: 1 },
				{
					db,
					user: { id: other.user.id, teamId: other.team.id },
				}
			)
		);
		expect(res.status).toBe(403);
	});
});
