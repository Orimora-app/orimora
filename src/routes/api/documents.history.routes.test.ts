/**
 * Option C Phase 3 — timeline/blame endpoints. The service is exhaustively tested
 * (document-history.test.ts); these pin the route concerns: Zod validation, happy
 * delegation, and that the service's read-ACL maps to 404 for a stranger.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import * as Y from 'yjs';
import * as ypm from 'y-prosemirror';
import { GET as history } from './documents.history/+server';
import { GET as historyDiff } from './documents.historyDiff/+server';
import { seedTestTeam, useTestTransaction } from '../../tests/helpers/db';
import { createCollection } from '#lib/server/services/collections.ts';
import { createDocument } from '#lib/server/services/documents.ts';
import { appendDocumentUpdate } from '#lib/server/services/document-update-log.ts';
import { users } from '#lib/server/db/schema/index.ts';
import { getEditorSchema } from '#lib/editor-schema.ts';
import {
	applyContentToYDoc,
	type DocJson,
} from '#lib/server/collaboration/document-body-service.ts';

function makeEvent(
	path: string,
	query: Record<string, string>,
	locals: { db: unknown; user: { id: string; teamId: string; isSystemAdmin?: boolean } | null }
): RequestEvent {
	const url = new URL(`http://localhost/api/${path}?${new URLSearchParams(query)}`);
	return {
		locals: { ...locals, session: undefined, apiKey: null, capabilities: new Set() },
		url,
		route: { id: `/api/${path}` },
		request: new Request(url),
	} as unknown as RequestEvent;
}

describe('Option C timeline endpoints', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let ownerId: string;
	let documentId: string;
	let seq: number;

	beforeAll(async () => {
		const db = getDb();
		const seed = await seedTestTeam('tlroute-' + Date.now(), db);
		teamId = seed.team.id;
		ownerId = seed.user.id;
		const col = await createCollection(db, { name: 'R', teamId, createdById: ownerId });
		const doc = await createDocument(db, {
			title: 'R',
			teamId,
			collectionId: col.id,
			createdById: ownerId,
		});
		documentId = doc.id;
		const ydoc = new Y.Doc();
		const content: DocJson = {
			type: 'doc',
			content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello world' }] }],
		};
		let captured: Buffer | undefined;
		const h = (u: Uint8Array) => (captured = Buffer.from(u));
		ydoc.on('update', h);
		applyContentToYDoc(ydoc, ypm, getEditorSchema(), () => content);
		ydoc.off('update', h);
		const r = await appendDocumentUpdate(db, {
			documentId,
			teamId,
			update: captured!,
			authorUserId: ownerId,
			origin: 'editor',
		});
		if (!r.ok) throw new Error('seed append failed');
		seq = r.seq;
	});

	const ownerLocals = () => ({ db: getDb(), user: { id: ownerId, teamId } });

	it('GET documents.history → 200 with the timeline', async () => {
		const res = await history(
			makeEvent('documents.history', { id: documentId }, ownerLocals())
		);
		expect(res.status).toBe(200);
		const json = await res.json();
		expect(json.data).toHaveLength(1);
		expect(json.data[0].authorUserId).toBe(ownerId);
	});

	it('GET documents.history with a bad id → 400 (parseQuery throws SvelteKit error)', async () => {
		await expect(
			history(makeEvent('documents.history', { id: 'nope' }, ownerLocals()))
		).rejects.toMatchObject({ status: 400 });
	});

	it('GET documents.historyDiff → 200 with the diff', async () => {
		const res = await historyDiff(
			makeEvent(
				'documents.historyDiff',
				{ id: documentId, fromSeq: String(seq), toSeq: String(seq) },
				ownerLocals()
			)
		);
		expect(res.status).toBe(200);
		const json = await res.json();
		expect(json.data.view).toBe('lines');
	});

	it('a same-team member (no explicit ACL) can read history of a doc in an unrestricted collection', async () => {
		// H-1 regression: the read gate must use the restricted-collection-aware
		// model (assertDocumentReadableById), NOT assertResourceAccess(...,'read'),
		// which fail-closes on a null ACL and would 404 every non-owner here.
		const db = getDb();
		const [member] = await db
			.insert(users)
			.values({
				email: `tlroute-member-${Date.now()}@example.com`,
				name: 'Member',
				teamId,
				role: 'member',
			})
			.returning();
		const res = await history(
			makeEvent(
				'documents.history',
				{ id: documentId },
				{ db, user: { id: member!.id, teamId } }
			)
		);
		expect(res.status).toBe(200);
	});

	it('a stranger gets 404 (read-ACL, no enumeration)', async () => {
		const db = getDb();
		const other = await seedTestTeam('tlroute-other-' + Date.now(), db);
		const res = await history(
			makeEvent(
				'documents.history',
				{ id: documentId },
				{
					db,
					user: { id: other.user.id, teamId: other.team.id },
				}
			)
		);
		expect(res.status).toBe(404);
	});
});
