import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Server } from '@hocuspocus/server';
import { saveEditorBody } from './editor-save';
import { appendContent, applyContentToYDoc, type DocJson } from './document-body-service';
import { loadCollabInitialState } from './hocuspocus';
import { createDocument, deleteDocument, persistContent } from '../services/documents';
import { createCollection } from '../services/collections';
import { resolveNewMentions } from '../services/mentions';
import { AccessDeniedError } from '../services/access-control';
import { documents, documentLinks, users, yjsDocuments } from '../db/schema';
import type { DbOrTx } from '../db';
import { getEditorSchema } from '$lib/editor-schema';
import {
	seedTestTeam,
	useTestTransaction,
	makeTestActor,
	takeFirst,
} from '../../../tests/helpers/db';
import { makeTestCollabServer } from '../../../tests/helpers/collab';

function p(text: string): DocJson {
	return { type: 'paragraph', content: [{ type: 'text', text }] };
}
function doc(...nodes: DocJson[]): DocJson {
	return { type: 'doc', content: nodes };
}
function linkParagraph(targetId: string): DocJson {
	return {
		type: 'paragraph',
		content: [
			{
				type: 'text',
				text: 'linked',
				marks: [{ type: 'link', attrs: { href: `/doc/${targetId}` } }],
			},
		],
	};
}
function mentionParagraph(mentionedUserId: string): DocJson {
	return {
		type: 'paragraph',
		content: [{ type: 'mention', attrs: { id: mentionedUserId, label: 'Mentioned' } }],
	};
}

async function readRow(db: DbOrTx, id: string) {
	return takeFirst(
		await db
			.select({
				content: documents.content,
				text: documents.text,
				revision: documents.revision,
				bodyVersion: documents.bodyVersion,
				lastModifiedById: documents.lastModifiedById,
			})
			.from(documents)
			.where(eq(documents.id, id))
	);
}

async function readYState(db: DbOrTx, id: string): Promise<Buffer | undefined> {
	const [row] = await db
		.select({ state: yjsDocuments.state })
		.from(yjsDocuments)
		.where(eq(yjsDocuments.documentId, id));
	return row?.state;
}

/**
 * Holds the document in the collab server like an open editor session, applies
 * `chunk` to the live Y.Doc, then rewinds `documents.content` to `staleColumn` —
 * the state between a keystroke and the next store, when the live Y.Doc is ahead
 * of the column.
 */
async function openLiveSessionAheadOfColumn(
	db: DbOrTx,
	server: Server,
	documentId: string,
	chunk: DocJson,
	chunkMarker: string,
	staleColumn: DocJson,
	staleText: string
) {
	const ypm = await import('y-prosemirror');
	const schema = getEditorSchema();
	const live = await server.hocuspocus.openDirectConnection(documentId);
	await live.transact((d) => {
		applyContentToYDoc(d, ypm, schema, (current) => appendContent(current, chunk));
	});
	// The transact schedules a store (debounce 0); wait for its mirror to land so
	// the rewind below is not overwritten by it.
	await expect
		.poll(async () => JSON.stringify((await readRow(db, documentId)).content))
		.toContain(chunkMarker);
	await persistContent(db, documentId, staleColumn, staleText);
	return live;
}

describe('saveEditorBody (integration, injected tx-bound collab server)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;
	let collectionId: string;

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('editor-save-' + Date.now(), db);
		teamId = team.id;
		userId = user.id;
		const col = await createCollection(db, { name: 'Save', teamId, createdById: userId });
		collectionId = col.id;
	});

	function admin() {
		return makeTestActor({ userId, teamId, isSystemAdmin: true });
	}

	async function createDoc(title: string, content?: DocJson) {
		return createDocument(getDb(), {
			teamId,
			createdById: userId,
			collectionId,
			title,
			content,
		});
	}

	it('should ignore a stale client body once a Yjs state exists', async () => {
		const db = getDb();
		const server = makeTestCollabServer(db);
		const created = await createDoc('T1', doc(p('A')));
		await loadCollabInitialState(db, created.id);
		const stateBefore = await readYState(db, created.id);
		expect(stateBefore).toBeDefined();

		const saved = await saveEditorBody(db, admin(), created.id, doc(p('STALE')), 'STALE', {
			server,
		});

		expect(saved).not.toBeNull();
		const row = await readRow(db, created.id);
		expect(row.content).toEqual(doc(p('A')));
		expect(row.text).toBe('A');
		expect(saved?.content).toEqual(doc(p('A')));
		const stateAfter = await readYState(db, created.id);
		expect(stateAfter?.equals(stateBefore!)).toBe(true);
	});

	it('should project the live Y.Doc and index its backlinks, not the client body', async () => {
		const db = getDb();
		const server = makeTestCollabServer(db);
		const target = await createDoc('T2 target');
		const created = await createDoc('T2', doc(p('base')));
		const live = await openLiveSessionAheadOfColumn(
			db,
			server,
			created.id,
			doc(linkParagraph(target.id)),
			target.id,
			doc(p('base')),
			'base'
		);
		try {
			const before = await readRow(db, created.id);
			expect(JSON.stringify(before.content)).not.toContain(target.id);

			const saved = await saveEditorBody(db, admin(), created.id, doc(p('STALE')), 'STALE', {
				server,
			});

			const row = await readRow(db, created.id);
			const serialised = JSON.stringify(row.content);
			expect(serialised).toContain('base');
			expect(serialised).toContain(`/doc/${target.id}`);
			expect(serialised).not.toContain('STALE');
			expect(row.text).not.toContain('STALE');
			expect(row.revision).toBe(before.revision + 1);
			expect(row.lastModifiedById).toBe(userId);
			expect(saved?.revision).toBe(row.revision);
			expect(saved?.contentChanged).toBe(true);
			expect(saved?.content).toEqual(row.content);

			const links = await db
				.select({ targetId: documentLinks.targetId })
				.from(documentLinks)
				.where(eq(documentLinks.sourceId, created.id));
			expect(links.map((l) => l.targetId)).toEqual([target.id]);
		} finally {
			await live.disconnect();
		}
	});

	it('should leave the column alone when the document is not loaded', async () => {
		const db = getDb();
		const server = makeTestCollabServer(db);
		const created = await createDoc('T3', doc(p('A')));
		await loadCollabInitialState(db, created.id);
		expect(server.hocuspocus.documents.has(created.id)).toBe(false);
		const before = await readRow(db, created.id);

		const saved = await saveEditorBody(db, admin(), created.id, doc(p('STALE')), 'STALE', {
			server,
		});

		const row = await readRow(db, created.id);
		expect(row.content).toEqual(doc(p('A')));
		expect(row.text).toBe('A');
		expect(row.bodyVersion).toBe(before.bodyVersion);
		expect(row.revision).toBe(before.revision + 1);
		expect(row.lastModifiedById).toBe(userId);
		expect(saved?.contentChanged).toBe(false);
	});

	it('should report a new mention from the Yjs content once', async () => {
		const db = getDb();
		const server = makeTestCollabServer(db);
		const mentioned = takeFirst(
			await db
				.insert(users)
				.values({
					email: `mentioned-${Date.now()}@example.com`,
					name: 'Mentioned',
					teamId,
				})
				.returning({ id: users.id })
		);
		const created = await createDoc('T4', doc(p('base')));
		const live = await openLiveSessionAheadOfColumn(
			db,
			server,
			created.id,
			doc(mentionParagraph(mentioned.id)),
			mentioned.id,
			doc(p('base')),
			'base'
		);
		try {
			// The client body carries no mention — only the Yjs content does.
			const prevFirst = (await readRow(db, created.id)).content;
			const first = await saveEditorBody(db, admin(), created.id, doc(p('base')), 'base', {
				server,
			});
			expect(first?.contentChanged).toBe(true);
			const firstMentions = await resolveNewMentions(
				db,
				teamId,
				userId,
				prevFirst,
				first?.content
			);
			expect(firstMentions.map((u) => u.userId)).toEqual([mentioned.id]);

			const prevSecond = (await readRow(db, created.id)).content;
			const second = await saveEditorBody(db, admin(), created.id, doc(p('base')), 'base', {
				server,
			});
			expect(second?.contentChanged).toBe(false);
			const secondMentions = await resolveNewMentions(
				db,
				teamId,
				userId,
				prevSecond,
				second?.content
			);
			expect(secondMentions).toEqual([]);
		} finally {
			await live.disconnect();
		}
	});

	it('should write the client body when no Yjs state exists', async () => {
		const db = getDb();
		const server = makeTestCollabServer(db);
		const created = await createDoc('T5', doc(p('old')));
		const before = await readRow(db, created.id);

		const saved = await saveEditorBody(db, admin(), created.id, doc(p('new')), 'new', {
			server,
		});

		const row = await readRow(db, created.id);
		expect(row.content).toEqual(doc(p('new')));
		expect(row.text).toBe('new');
		expect(row.revision).toBe(before.revision + 1);
		expect(row.lastModifiedById).toBe(userId);
		expect(saved?.id).toBe(created.id);
		expect(saved?.contentChanged).toBe(true);
		expect(saved?.content).toEqual(doc(p('new')));
		expect(await readYState(db, created.id)).toBeUndefined();
	});

	it('should reject an actor without write access', async () => {
		const db = getDb();
		const server = makeTestCollabServer(db);
		const created = await createDoc('T6 denied', doc(p('A')));
		await loadCollabInitialState(db, created.id);
		const noCaps = makeTestActor({ userId, teamId });

		await expect(
			saveEditorBody(db, noCaps, created.id, doc(p('X')), 'X', { server })
		).rejects.toBeInstanceOf(AccessDeniedError);
		expect((await readRow(db, created.id)).content).toEqual(doc(p('A')));
	});

	it('should return null for a trashed document', async () => {
		const db = getDb();
		const server = makeTestCollabServer(db);
		const created = await createDoc('T6 trashed', doc(p('A')));
		await loadCollabInitialState(db, created.id);
		await deleteDocument(db, admin(), created.id);
		const before = await readRow(db, created.id);

		const saved = await saveEditorBody(db, admin(), created.id, doc(p('X')), 'X', { server });

		expect(saved).toBeNull();
		const row = await readRow(db, created.id);
		expect(row.content).toEqual(doc(p('A')));
		expect(row.revision).toBe(before.revision);
	});
});
