import { describe, it, expect, beforeEach } from 'vitest';
import * as Y from 'yjs';
import { eq } from 'drizzle-orm';
import { confirmDocumentReview } from './document-review-service';
import { createDocument, deleteDocument } from '../services/documents';
import { createCollection } from '../services/collections';
import { listDocumentUpdates } from '../services/document-history';
import { hashBodyContent } from '../services/document-maintenance';
import { documentReviews, documents, users } from '../db/schema';
import { AuthzError } from '#lib/server/errors.ts';
import { getEditorSchema } from '#lib/editor-schema.ts';
import {
	seedTestTeam,
	useTestTransaction,
	makeTestActor,
	takeFirst,
} from '../../../tests/helpers/db';
import { makeTestCollabServer } from '../../../tests/helpers/collab';

type DocJson = Record<string, unknown>;
function p(text: string): DocJson {
	return { type: 'paragraph', content: [{ type: 'text', text }] };
}
function doc(...nodes: DocJson[]): DocJson {
	return { type: 'doc', content: nodes };
}

const LONG_AGO = new Date('2026-01-01T00:00:00Z');
const NOW = new Date('2026-12-25T10:00:00Z');

describe('confirmDocumentReview (integration, injected tx-bound collab server)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;
	let collectionId: string;

	beforeEach(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('review-' + crypto.randomUUID(), db);
		teamId = team.id;
		userId = user.id;
		const col = await createCollection(db, { name: 'Review', teamId, createdById: userId });
		collectionId = col.id;
	});

	/** A document whose last verification lies long ago. */
	async function agedDocument(title: string): Promise<string> {
		const db = getDb();
		const created = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title,
			content: doc(p('The limit is 500 euros.')),
		});
		await db
			.update(documents)
			.set({ verifiedAt: LONG_AGO })
			.where(eq(documents.id, created.id));
		return created.id;
	}
	const documentRow = async (id: string) =>
		takeFirst(await getDb().select().from(documents).where(eq(documents.id, id)));
	const reviewsOf = (id: string) =>
		getDb().select().from(documentReviews).where(eq(documentReviews.documentId, id));
	const admin = () => makeTestActor({ userId, teamId, isSystemAdmin: true });

	it('should record who confirmed which state and move verifiedAt', async () => {
		const db = getDb();
		const id = await agedDocument('Confirmed');
		const before = await documentRow(id);

		const receipt = await confirmDocumentReview(db, admin(), id, {
			server: makeTestCollabServer(db),
			now: NOW,
		});

		const after = await documentRow(id);
		const log = await listDocumentUpdates(db, id, teamId);
		const latestSeq = log.length > 0 ? Math.max(...log.map((entry) => entry.seq)) : null;
		const reviews = await reviewsOf(id);
		expect(reviews).toHaveLength(1);
		expect(reviews[0]).toMatchObject({
			id: receipt?.id,
			teamId,
			reviewerUserId: userId,
			reviewedAt: NOW,
			atSeq: latestSeq,
			contentHash: hashBodyContent(after.content),
			bodyVersion: after.bodyVersion,
		});
		expect(after.verifiedAt).toEqual(NOW);
		// The confirmation is no change of the document.
		expect(after.updatedAt).toEqual(before.updatedAt);
		expect(after.bodyVersion).toBe(before.bodyVersion);
		expect(after.content).toEqual(before.content);
	});

	it('should add a confirmation each time and keep the earlier ones', async () => {
		const db = getDb();
		const id = await agedDocument('Confirmed twice');
		const server = makeTestCollabServer(db);

		await confirmDocumentReview(db, admin(), id, { server, now: LONG_AGO });
		await confirmDocumentReview(db, admin(), id, { server, now: NOW });

		expect(await reviewsOf(id)).toHaveLength(2);
		expect((await documentRow(id)).verifiedAt).toEqual(NOW);
	});

	it('should refuse someone without write access and record nothing', async () => {
		const db = getDb();
		const id = await agedDocument('No write access');
		const reader = takeFirst(
			await db
				.insert(users)
				.values({
					email: `reader-${crypto.randomUUID()}@example.com`,
					name: 'Reader',
					teamId,
				})
				.returning()
		);

		const attempt = confirmDocumentReview(
			db,
			makeTestActor({ userId: reader.id, teamId }),
			id,
			{ server: makeTestCollabServer(db), now: NOW }
		);

		await expect(attempt).rejects.toBeInstanceOf(AuthzError);
		expect(await reviewsOf(id)).toHaveLength(0);
		expect((await documentRow(id)).verifiedAt).toEqual(LONG_AGO);
	});

	it('should refuse a document of another team', async () => {
		const db = getDb();
		const id = await agedDocument('Other team');
		const other = await seedTestTeam('review-other-' + crypto.randomUUID(), db);

		const attempt = confirmDocumentReview(
			db,
			makeTestActor({
				userId: other.user.id,
				teamId: other.team.id,
				capabilities: ['document.create'],
			}),
			id,
			{ server: makeTestCollabServer(db), now: NOW }
		);

		await expect(attempt).rejects.toThrow();
		expect(await reviewsOf(id)).toHaveLength(0);
	});

	it('should not confirm a document in the trash', async () => {
		const db = getDb();
		const id = await agedDocument('In the trash');
		await deleteDocument(db, admin(), id);

		const receipt = await confirmDocumentReview(db, admin(), id, {
			server: makeTestCollabServer(db),
			now: NOW,
		});

		expect(receipt).toBeNull();
		expect(await reviewsOf(id)).toHaveLength(0);
		expect((await documentRow(id)).verifiedAt).toEqual(LONG_AGO);
	});

	it('should return null for a document that does not exist', async () => {
		const db = getDb();

		const attempt = confirmDocumentReview(db, admin(), crypto.randomUUID(), {
			server: makeTestCollabServer(db),
			now: NOW,
		});

		await expect(attempt).resolves.toBeNull();
	});

	it('should commit pending editor changes first and confirm that state', async () => {
		const db = getDb();
		const server = makeTestCollabServer(db, { debounce: 60_000 });
		const id = await agedDocument('Pending editor change');
		const editorRow = takeFirst(
			await db
				.insert(users)
				.values({ email: `editor-${crypto.randomUUID()}@example.com`, name: 'Ed', teamId })
				.returning()
		);
		const editor = await server.hocuspocus.openDirectConnection(id, {
			user: { id: editorRow.id },
		});
		const { prosemirrorJSONToYDoc } = await import('y-prosemirror');
		await editor.transact((d) => {
			const typed = prosemirrorJSONToYDoc(
				getEditorSchema(),
				doc(p('The limit is 500 euros.'), p('typed by Ed')),
				'prosemirror'
			);
			Y.applyUpdate(d, Y.encodeStateAsUpdate(typed));
		});

		const receipt = await confirmDocumentReview(db, admin(), id, { server, now: NOW });
		await editor.disconnect();

		const after = await documentRow(id);
		expect(after.text).toContain('typed by Ed');
		expect(receipt?.contentHash).toBe(hashBodyContent(after.content));
		expect(receipt?.bodyVersion).toBe(after.bodyVersion);
		const log = await listDocumentUpdates(db, id, teamId);
		expect(log.some((entry) => entry.authorUserId === editorRow.id)).toBe(true);
		expect(receipt?.atSeq).toBe(Math.max(...log.map((entry) => entry.seq)));
		// The editor's change is someone else's: only the confirmation verifies.
		expect(after.verifiedAt).toEqual(NOW);
	});
});
