/**
 * Option C Phase 4 — checkpoints + restore. Restore is append-only (a new
 * 'restore' update merged into the live doc, not a hard reset) and write-gated.
 * Uses the tx-bound collaboration server so the Port's openDirectConnection runs
 * for real under rollback isolation.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction, makeTestActor } from '../../../tests/helpers/db';
import { makeTestCollabServer } from '../../../tests/helpers/collab';
import { createCollection } from './collections';
import { createDocument } from './documents';
import {
	replaceDocumentBody,
	type DocJson,
} from '#lib/server/collaboration/document-body-service.ts';
import { reconstructDocumentAt, listDocumentUpdates } from './document-history';
import {
	createCheckpoint,
	listCheckpoints,
	deleteCheckpoint,
	restoreToCheckpoint,
	restoreDocumentToSeq,
} from './document-checkpoints';
import { AccessDeniedError } from './access-control';
import { AuthzError, DomainError } from '#lib/server/errors.ts';
import { documents } from '#lib/server/db/schema/index.ts';
import { tiptapJsonToPlainText } from '#lib/utils/markdown.ts';

const doc = (text: string): DocJson => ({
	type: 'doc',
	content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

describe('document-checkpoints + restore (Option C, Phase 4)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let ownerId: string;
	let collectionId: string;

	beforeAll(async () => {
		const db = getDb();
		const seed = await seedTestTeam('cp-' + Date.now(), db);
		teamId = seed.team.id;
		ownerId = seed.user.id;
		const col = await createCollection(db, { name: 'CP', teamId, createdById: ownerId });
		collectionId = col.id;
	});

	const owner = () => makeTestActor({ userId: ownerId, teamId, isSystemAdmin: true });
	async function freshDoc(title: string): Promise<string> {
		const d = await createDocument(getDb(), {
			title,
			teamId,
			collectionId,
			createdById: ownerId,
		});
		return d.id;
	}

	it('restores to a checkpoint as an append-only merge (live doc reverts, history grows)', async () => {
		const db = getDb();
		const server = makeTestCollabServer(db);
		const id = await freshDoc('Restore');

		// v1 (genesis) → checkpoint → v2.
		await replaceDocumentBody(db, owner(), id, doc('version one'), {
			server,
			origin: 'editor',
		});
		const cp = await createCheckpoint(db, owner(), id, 'after v1');
		await replaceDocumentBody(db, owner(), id, doc('version two'), {
			server,
			origin: 'editor',
		});

		// Sanity: live content is v2 now.
		const [mid] = await db
			.select({ content: documents.content })
			.from(documents)
			.where(eq(documents.id, id));
		expect(tiptapJsonToPlainText(mid!.content as object)).toContain('version two');

		// Restore to the checkpoint.
		const restored = await restoreToCheckpoint(db, owner(), cp.id, { server });
		expect(restored).not.toBeNull();

		// Live content reverted to v1 (projected by the Port).
		const [after] = await db
			.select({ content: documents.content })
			.from(documents)
			.where(eq(documents.id, id));
		expect(tiptapJsonToPlainText(after!.content as object)).toContain('version one');
		expect(tiptapJsonToPlainText(after!.content as object)).not.toContain('version two');

		// Append-only: the restore is a NEW history entry tagged 'restore'.
		const log = await listDocumentUpdates(db, id, teamId);
		expect(log[0]!.origin).toBe('restore');
		expect(log[0]!.authorUserId).toBe(ownerId);
		// Replaying the full log reconstructs the restored (v1) state.
		const latest = await reconstructDocumentAt(db, id, teamId);
		expect(tiptapJsonToPlainText(latest!)).toContain('version one');
	});

	it('restoreDocumentToSeq returns null for a point with no history', async () => {
		const db = getDb();
		const server = makeTestCollabServer(db);
		const id = await freshDoc('Empty restore');
		expect(await restoreDocumentToSeq(db, owner(), id, 0, { server })).toBeNull();
	});

	it('lists checkpoints (read) and rejects an empty label (DomainError)', async () => {
		const db = getDb();
		const server = makeTestCollabServer(db);
		const id = await freshDoc('List');
		await replaceDocumentBody(db, owner(), id, doc('x'), { server, origin: 'editor' });
		await createCheckpoint(db, owner(), id, 'cp1');
		const list = await listCheckpoints(db, owner(), id);
		expect(list).toHaveLength(1);
		expect(list[0]!.label).toBe('cp1');
		await expect(createCheckpoint(db, owner(), id, '   ')).rejects.toThrow(DomainError);
	});

	it('is write-gated: a stranger cannot create a checkpoint or restore', async () => {
		const db = getDb();
		const server = makeTestCollabServer(db);
		const id = await freshDoc('Gated');
		await replaceDocumentBody(db, owner(), id, doc('y'), { server, origin: 'editor' });
		const cp = await createCheckpoint(db, owner(), id, 'cp');

		const other = await seedTestTeam('cp-other-' + Date.now(), db);
		const stranger = makeTestActor({ userId: other.user.id, teamId: other.team.id });
		await expect(createCheckpoint(db, stranger, id, 'nope')).rejects.toThrow(AccessDeniedError);
		// Cross-team checkpoint id is not enumerable → AuthzError (uniform 403).
		await expect(restoreToCheckpoint(db, stranger, cp.id, { server })).rejects.toThrow(
			AuthzError
		);
	});

	it('deletes a checkpoint without touching history', async () => {
		const db = getDb();
		const server = makeTestCollabServer(db);
		const id = await freshDoc('Del');
		await replaceDocumentBody(db, owner(), id, doc('z'), { server, origin: 'editor' });
		const cp = await createCheckpoint(db, owner(), id, 'tmp');
		await deleteCheckpoint(db, owner(), cp.id);
		expect(await listCheckpoints(db, owner(), id)).toHaveLength(0);
		// History is untouched: the original edit is still replayable.
		expect(tiptapJsonToPlainText((await reconstructDocumentAt(db, id, teamId))!)).toContain(
			'z'
		);
	});
});
