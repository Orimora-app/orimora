import { describe, it, expect, beforeAll, vi, afterEach } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { prosemirrorJSONToYDoc } from 'y-prosemirror';
import type { Doc as YDoc } from 'yjs';
import { getEditorSchema } from '#lib/editor-schema.ts';
import {
	documents,
	documentUpdateAuthors,
	documentUpdates,
	notifications,
	pointEvents,
	users,
	yjsDocuments,
} from '#lib/server/db/schema/index.ts';
import { seedBadges } from '#lib/server/gamification/gamification-config.ts';
import { createDocument } from '#lib/server/services/documents.ts';
import { logger } from '#lib/server/logger.ts';
import {
	listDocumentUpdates,
	reconstructDocumentAt,
} from '#lib/server/services/document-history.ts';
import { getErrorTracker } from '#lib/server/observability/error-tracker.ts';
import { tiptapJsonToPlainText } from '#lib/utils/markdown.ts';
import { applyContentToYDoc } from '#lib/server/collaboration/document-body-service.ts';
import { BodyDbError } from '#lib/server/collaboration/db-error.ts';
import * as history from '#lib/server/services/document-history.ts';
import * as updateLog from '#lib/server/services/document-update-log.ts';
import * as ypm from 'y-prosemirror';
import { seedTestTeam, takeFirst, useTestTransaction } from '../../../tests/helpers/db';
import {
	COLLAB_AWARD_MESSAGE,
	COLLAB_STORED_MESSAGE,
	parseCollabStoredMessage,
} from '#lib/shared/collab-messages.ts';
import * as Y from 'yjs';
import { config } from '#lib/server/config.ts';
import { MAX_STORE_RETRIES, forgetUnloadedDocument, storeCollabDocument } from './collab-store';
import {
	collabAuthorHooks,
	forgetAuthors,
	hasUnsettledEditorWork,
	takeAuthors,
} from './collab-authors';

const simpleDoc = (text: string) => ({
	type: 'doc',
	content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

describe('storeCollabDocument (Integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;
	let coUserId: string;

	beforeAll(async () => {
		const seeded = await seedTestTeam('collab-store-' + Date.now(), getDb());
		teamId = seeded.team.id;
		userId = seeded.user.id;
		const db = getDb();
		await seedBadges(db);
		const [second] = await db
			.insert(users)
			.values({ email: `co-${Date.now()}@example.com`, name: 'Co', teamId })
			.returning();
		coUserId = second!.id;
	}, 30_000);

	const ydocFrom = (json: Record<string, unknown>): YDoc =>
		prosemirrorJSONToYDoc(getEditorSchema(), json, 'prosemirror');

	async function row(id: string) {
		const db = getDb();
		const d = takeFirst(await db.select().from(documents).where(eq(documents.id, id)));
		const [y] = await db.select().from(yjsDocuments).where(eq(yjsDocuments.documentId, id));
		return { doc: d, yjs: y ?? null };
	}

	type FakeConnection = { context: unknown; sent: string[]; sendStateless(p: string): void };
	const connectionOf = (id: string | null): FakeConnection => {
		const conn: FakeConnection = {
			context: id ? { user: { id } } : {},
			sent: [],
			sendStateless: (p) => conn.sent.push(p),
		};
		return conn;
	};

	/** Notes `authors` as editors of this window (what onChange does), then stores. */
	async function store(
		id: string,
		json: Record<string, unknown>,
		authors: string[],
		connections: FakeConnection[] = []
	) {
		forgetAuthors(id);
		for (const author of authors) {
			await collabAuthorHooks.onChange({
				documentName: id,
				context: { user: { id: author } },
			});
		}
		const document = Object.assign(ydocFrom(json), { getConnections: () => connections });
		try {
			return await storeCollabDocument(getDb(), { documentName: id, document });
		} finally {
			document.destroy();
		}
	}

	/** A fresh teammate: points have a per-user cooldown, so each award test needs its own. */
	async function newTeammate(): Promise<string> {
		const [created] = await getDb()
			.insert(users)
			.values({ email: `mate-${crypto.randomUUID()}@example.com`, name: 'Mate', teamId })
			.returning();
		return created!.id;
	}

	async function pointsOf(user: string, documentId: string) {
		return getDb()
			.select({ id: pointEvents.id })
			.from(pointEvents)
			.where(and(eq(pointEvents.userId, user), eq(pointEvents.entityId, documentId)));
	}

	it('should store state, projection and a revision for a change, credited to the storing user', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'Store change',
			content: simpleDoc('old body'),
		});
		const src = `/uploads/attachments/${teamId}/stored.png`;

		const result = await store(
			created.id,
			{
				type: 'doc',
				content: [
					{ type: 'paragraph', content: [{ type: 'text', text: 'new body' }] },
					{ type: 'image', attrs: { src } },
				],
			},
			[userId]
		);

		expect(result).toMatchObject({ status: 'committed', changed: true });
		const after = await row(created.id);
		expect(JSON.stringify(after.doc.content)).toContain(src);
		expect(after.doc.text).toContain('new body');
		expect(after.doc.revision).toBe(created.revision + 1);
		expect(after.doc.bodyVersion).toBeGreaterThan(created.bodyVersion);
		expect(after.doc.lastModifiedById).toBe(userId);
		expect(after.yjs).not.toBeNull();
	});

	it('should store the state but move no counter when nothing changed', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'Store unchanged',
			content: simpleDoc('same'),
		});

		const result = await store(created.id, simpleDoc('same'), [userId]);

		expect(result).toMatchObject({ status: 'committed', changed: false });
		const after = await row(created.id);
		expect(after.doc.revision).toBe(created.revision);
		expect(after.doc.bodyVersion).toBe(created.bodyVersion);
		expect(after.yjs).not.toBeNull();
	});

	it('should write nothing for a document in the trash', async () => {
		const db = getDb();
		const created = await createDocument(db, {
			teamId,
			createdById: userId,
			title: 'Store trashed',
			content: simpleDoc('keep me'),
		});
		await db
			.update(documents)
			.set({ deletedAt: new Date() })
			.where(eq(documents.id, created.id));

		const result = await store(created.id, simpleDoc('should not land'), [userId]);

		expect(result).toBeNull();
		const after = await row(created.id);
		expect(JSON.stringify(after.doc.content)).toContain('keep me');
		expect(after.yjs).toBeNull();
	});

	it('should skip a document that does not exist', async () => {
		expect(await store(crypto.randomUUID(), simpleDoc('x'), [userId])).toBeNull();
	});

	it('should credit everyone who edited, tell only them, and leave a passive tab out', async () => {
		const first = await newTeammate();
		const last = await newTeammate();
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'Two authors',
			content: simpleDoc('start'),
		});
		const firstTab = connectionOf(first);
		const lastTab = connectionOf(last);
		const passive = connectionOf(await newTeammate());

		await store(
			created.id,
			simpleDoc('edited by two'),
			[first, last],
			[firstTab, lastTab, passive]
		);

		expect((await row(created.id)).doc.lastModifiedById).toBe(last);
		expect(await pointsOf(first, created.id)).not.toHaveLength(0);
		expect(await pointsOf(last, created.id)).not.toHaveLength(0);
		expect(firstTab.sent.map((m) => JSON.parse(m).type)).toEqual([
			COLLAB_STORED_MESSAGE,
			COLLAB_AWARD_MESSAGE,
		]);
		expect(lastTab.sent).toHaveLength(2);
		// A passive tab hears that the document is stored, but gets no award.
		expect(passive.sent.map((m) => JSON.parse(m).type)).toEqual([COLLAB_STORED_MESSAGE]);
	});

	it('should award nothing and tell nobody when nobody edited', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'No author',
			content: simpleDoc('start'),
		});
		const watcher = connectionOf(userId);

		await store(created.id, simpleDoc('changed without a user'), [], [watcher]);

		expect(await pointsOf(userId, created.id)).toHaveLength(0);
		expect(watcher.sent.map((m) => JSON.parse(m).type)).toEqual([COLLAB_STORED_MESSAGE]);
	});

	it('should ping a newly mentioned teammate once, not on the next store', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'Mention target',
			content: simpleDoc('start'),
		});
		const withMention = {
			type: 'doc',
			content: [
				{
					type: 'paragraph',
					content: [{ type: 'mention', attrs: { id: `user:${coUserId}`, label: 'Co' } }],
				},
			],
		};
		const mentionsOf = async () =>
			getDb()
				.select({ id: notifications.id })
				.from(notifications)
				.where(
					and(
						eq(notifications.userId, coUserId),
						eq(notifications.entityId, created.id),
						eq(notifications.type, 'document_mentioned')
					)
				);

		await store(created.id, withMention, [userId]);
		await expect.poll(mentionsOf, { timeout: 4000, interval: 25 }).toHaveLength(1);

		await store(created.id, withMention, [userId]);
		// The fan-out is fire-and-forget; give a second ping the same chance to land.
		await new Promise((r) => setTimeout(r, 300));
		expect(await mentionsOf()).toHaveLength(1);
	});

	afterEach(() => vi.restoreAllMocks());

	it('should store again later after a transient failure, keeping the authors', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'Lock timeout',
			content: simpleDoc('before'),
		});
		const db = getDb();
		vi.spyOn(db, 'transaction').mockRejectedValueOnce(
			Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' })
		);
		forgetAuthors(created.id);
		await collabAuthorHooks.onChange({
			documentName: created.id,
			context: { user: { id: userId } },
		});
		const storeDocumentHooks = vi.fn();
		const document = ydocFrom(simpleDoc('typed during the lock'));

		const result = await storeCollabDocument(db, {
			documentName: created.id,
			document,
			instance: { storeDocumentHooks },
		});
		document.destroy();

		// Hocuspocus 4.9 does not retry a failed store and unloads the document
		// once nothing is pending: the hook schedules the next attempt itself.
		expect(result).toBeNull();
		expect(storeDocumentHooks).toHaveBeenCalledTimes(1);
		expect(takeAuthors(created.id)).toEqual([userId]);
	});

	it('should keep the authors when only the state could be stored', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'State only',
			content: simpleDoc('before'),
		});

		// Postgres refuses NUL in text: the projection fails, the state is kept alone.
		const result = await store(created.id, simpleDoc('a\u0000b'), [userId]);

		expect(result?.status).toBe('state_only');
		expect(takeAuthors(created.id)).toEqual([userId]);
		// No entry for a body that was not fully stored; the next store logs it.
		expect(await listDocumentUpdates(getDb(), created.id, teamId)).toHaveLength(0);
	});

	/** Stores the same live document again, as Hocuspocus does, after `authors` edited it. */
	async function storeLive(id: string, document: YDoc, authors: string[]) {
		forgetAuthors(id);
		for (const author of authors) {
			await collabAuthorHooks.onChange({
				documentName: id,
				context: { user: { id: author } },
			});
		}
		return storeCollabDocument(getDb(), { documentName: id, document });
	}
	const retype = (document: YDoc, text: string) =>
		applyContentToYDoc(document, ypm, getEditorSchema(), () => simpleDoc(text));

	describe('verifiedAt (maintenance state, E1)', () => {
		const LONG_AGO = new Date('2026-01-01T00:00:00Z');
		/** A document of `userId` with text, last verified long ago. */
		async function agedDocument(title: string) {
			const created = await createDocument(getDb(), { teamId, createdById: userId, title });
			const document = ydocFrom(simpleDoc('The limit is 500 euros.'));
			await storeLive(created.id, document, [userId]);
			await getDb()
				.update(documents)
				.set({ verifiedAt: LONG_AGO })
				.where(eq(documents.id, created.id));
			return { id: created.id, document };
		}
		const verifiedAtOf = async (id: string) => (await row(id)).doc.verifiedAt;

		it('should verify the document when its creator changes the text in the editor', async () => {
			const { id, document } = await agedDocument('Creator edits');

			retype(document, 'The limit is 800 euros.');
			await storeLive(id, document, [userId]);
			document.destroy();

			expect((await verifiedAtOf(id)).getTime()).toBeGreaterThan(LONG_AGO.getTime());
		});

		it('should verify when the creator is one of several authors of the window', async () => {
			const { id, document } = await agedDocument('Creator among authors');

			retype(document, 'The limit is 800 euros.');
			await storeLive(id, document, [userId, coUserId]);
			document.destroy();

			expect((await verifiedAtOf(id)).getTime()).toBeGreaterThan(LONG_AGO.getTime());
		});

		it('should not verify when someone else changes the text', async () => {
			const { id, document } = await agedDocument('Someone else edits');

			retype(document, 'The limit is 800 euros.');
			await storeLive(id, document, [coUserId]);
			document.destroy();

			expect(await verifiedAtOf(id)).toEqual(LONG_AGO);
			expect((await row(id)).doc.unverifiedChangeAt).not.toBeNull();
		});

		it('should keep the first change by someone else and clear it when the creator edits', async () => {
			const { id, document } = await agedDocument('Changed, then verified');

			retype(document, 'The limit is 800 euros.');
			await storeLive(id, document, [coUserId]);
			const first = (await row(id)).doc.unverifiedChangeAt;
			retype(document, 'The limit is 900 euros.');
			await storeLive(id, document, [coUserId]);
			const second = (await row(id)).doc.unverifiedChangeAt;
			retype(document, 'The limit is 950 euros.');
			await storeLive(id, document, [userId]);
			document.destroy();

			expect(first).not.toBeNull();
			expect(second).toEqual(first);
			expect((await row(id)).doc.unverifiedChangeAt).toBeNull();
		});

		it('should not verify when the creator changes only whitespace', async () => {
			const { id, document } = await agedDocument('Whitespace only');

			retype(document, 'The limit  is 500 euros. ');
			const result = await storeLive(id, document, [userId]);
			document.destroy();

			expect(result?.changed).toBe(true);
			expect(result?.textChanged).toBe(false);
			expect(await verifiedAtOf(id)).toEqual(LONG_AGO);
			expect((await row(id)).doc.unverifiedChangeAt).toBeNull();
		});

		it('should not verify when nobody is known to have typed', async () => {
			const { id, document } = await agedDocument('No author');

			retype(document, 'The limit is 800 euros.');
			await storeLive(id, document, []);
			document.destroy();

			expect(await verifiedAtOf(id)).toEqual(LONG_AGO);
		});
	});

	it('should record a store that only deleted text', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'Delete only',
		});
		const document = ydocFrom(simpleDoc('keep this and remove that'));
		await storeLive(created.id, document, [userId]);

		retype(document, 'keep this');
		await storeLive(created.id, document, [coUserId]);
		document.destroy();

		const log = await listDocumentUpdates(getDb(), created.id, teamId);
		expect(log).toHaveLength(2);
		expect(log[0]?.authorUserId).toBe(coUserId);
		const latest = await reconstructDocumentAt(getDb(), created.id, teamId);
		expect(latest).not.toBeNull();
		expect(tiptapJsonToPlainText(latest ?? {})).toBe('keep this');
	});

	it('should add no entry when the same state is stored again', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'Stored twice',
		});
		const document = ydocFrom(simpleDoc('once'));
		await storeLive(created.id, document, [userId]);
		await storeLive(created.id, document, [userId]);
		document.destroy();

		expect(await listDocumentUpdates(getDb(), created.id, teamId)).toHaveLength(1);
	});

	const authorRowsOf = async (documentId: string) =>
		getDb()
			.select({ userId: documentUpdateAuthors.userId })
			.from(documentUpdateAuthors)
			.innerJoin(documentUpdates, eq(documentUpdates.id, documentUpdateAuthors.updateId))
			.where(eq(documentUpdates.documentId, documentId));

	it('should still record the entry when an author of the window has no account any more', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'Deleted co-author',
		});
		const capture = vi.spyOn(getErrorTracker(), 'captureException');
		const document = ydocFrom(simpleDoc('typed by two, one is gone'));
		// No such user: the entry's author rows would violate their foreign key.
		const gone = crypto.randomUUID();

		const result = await storeLive(created.id, document, [gone, userId]);
		document.destroy();

		expect(result?.status).toBe('committed');
		const log = await listDocumentUpdates(getDb(), created.id, teamId);
		expect(log).toHaveLength(1);
		expect(log[0]?.authorUserId).toBe(userId);
		expect((await authorRowsOf(created.id)).map((a) => a.userId)).toEqual([userId]);
		expect(capture).not.toHaveBeenCalled();
	});

	it('should keep the text and report it when the history entry cannot be written', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'History fails',
		});
		const capture = vi.spyOn(getErrorTracker(), 'captureException');
		const broken = Object.assign(
			new Error('Failed query: insert into "document_updates" params: typed and kept'),
			{ code: '23514' }
		);
		vi.spyOn(updateLog, 'appendDocumentUpdate').mockRejectedValueOnce(broken);
		const document = ydocFrom(simpleDoc('typed and kept'));

		const result = await storeLive(created.id, document, [userId]);

		expect(result?.status).toBe('committed');
		expect((await row(created.id)).doc.text).toBe('typed and kept');
		expect(await listDocumentUpdates(getDb(), created.id, teamId)).toHaveLength(0);
		expect(capture).toHaveBeenCalledTimes(1);
		const [reported, context] = capture.mock.calls[0] ?? [];
		expect(context).toMatchObject({ level: 'fatal', transaction: 'collab.editorHistory' });
		// Redacted: neither the query nor its parameters reach the tracker.
		expect(reported).toBeInstanceOf(BodyDbError);
		expect((reported as Error).message).not.toContain('Failed query');
		expect((reported as Error).message).not.toContain('typed and kept');
		// Still owed their entry: a body command must not log this text as its own.
		// Not back in the window: they were credited for this change already.
		expect(hasUnsettledEditorWork(created.id)).toBe(true);
		expect(takeAuthors(created.id)).toEqual([]);

		// The next store logs what the failed entry would have held.
		retype(document, 'typed and kept, then more');
		await storeLive(created.id, document, [userId]);
		document.destroy();
		expect(await listDocumentUpdates(getDb(), created.id, teamId)).toHaveLength(1);
		const latest = await reconstructDocumentAt(getDb(), created.id, teamId);
		expect(latest).not.toBeNull();
		expect(tiptapJsonToPlainText(latest ?? {})).toBe('typed and kept, then more');
	});

	it('should store the text and store again for the entry when the entry fails for a moment', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'History lock timeout',
			content: simpleDoc('before'),
		});
		const capture = vi.spyOn(getErrorTracker(), 'captureException');
		vi.spyOn(updateLog, 'appendDocumentUpdate').mockRejectedValueOnce(
			Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' })
		);
		forgetAuthors(created.id);
		await collabAuthorHooks.onChange({
			documentName: created.id,
			context: { user: { id: userId } },
		});
		const storeDocumentHooks = vi.fn();
		const document = ydocFrom(simpleDoc('typed during the lock'));

		const result = await storeCollabDocument(getDb(), {
			documentName: created.id,
			document,
			instance: { storeDocumentHooks },
		});

		// The text does not wait for the history table: it is stored, and another
		// store is scheduled for the entry. Its authors are still owed.
		expect(result?.status).toBe('committed');
		expect((await row(created.id)).doc.text).toBe('typed during the lock');
		expect(await listDocumentUpdates(getDb(), created.id, teamId)).toHaveLength(0);
		expect(storeDocumentHooks).toHaveBeenCalledTimes(1);
		expect(capture).not.toHaveBeenCalled();

		// That store writes the entry, credited to the window that typed it.
		await storeCollabDocument(getDb(), { documentName: created.id, document });
		document.destroy();
		const log = await listDocumentUpdates(getDb(), created.id, teamId);
		expect(log).toHaveLength(1);
		expect(log[0]?.authorUserId).toBe(userId);
	});

	it('should keep the text and report it when the history log cannot be read', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'Log unreadable',
		});
		const capture = vi.spyOn(getErrorTracker(), 'captureException');
		vi.spyOn(history, 'getLoggedCoverage').mockRejectedValueOnce(
			Object.assign(new Error('canceling statement due to user request'), { code: '57014' })
		);
		const document = ydocFrom(simpleDoc('typed while the log was unreadable'));

		const result = await storeLive(created.id, document, [userId]);

		expect(result?.status).toBe('committed');
		expect((await row(created.id)).doc.text).toBe('typed while the log was unreadable');
		// Unknown is not empty: no entry is guessed for this store.
		expect(await listDocumentUpdates(getDb(), created.id, teamId)).toHaveLength(0);
		expect(capture).toHaveBeenCalledWith(
			expect.any(BodyDbError),
			expect.objectContaining({ level: 'fatal', transaction: 'collab.editorHistory' })
		);

		// Once the log is readable again, the next store logs the content.
		await storeLive(created.id, document, [userId]);
		document.destroy();
		expect(await listDocumentUpdates(getDb(), created.id, teamId)).toHaveLength(1);
	});

	it('should keep the text when the history delta cannot be built', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'Delta throws',
		});
		const capture = vi.spyOn(getErrorTracker(), 'captureException');
		vi.spyOn(history, 'getLoggedCoverage').mockResolvedValueOnce({
			stateVector: Buffer.from([0]),
			snapshot: Buffer.from([255, 255, 255]), // does not decode
		});
		const document = ydocFrom(simpleDoc('typed anyway'));

		const result = await storeLive(created.id, document, [userId]);
		document.destroy();

		expect(result?.status).toBe('committed');
		expect((await row(created.id)).doc.text).toBe('typed anyway');
		expect(capture).toHaveBeenCalledTimes(1);
		// Still owed their history entry.
		expect(hasUnsettledEditorWork(created.id)).toBe(true);
		expect(takeAuthors(created.id)).toEqual([]);
	});

	it('should still store the text when the transaction of body and entry fails for good', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'Outer transaction fails',
		});
		const db = getDb();
		const capture = vi.spyOn(getErrorTracker(), 'captureException');
		// Only the first transaction: the one that holds body and entry together.
		vi.spyOn(db, 'transaction').mockRejectedValueOnce(
			Object.assign(new Error('terminating connection due to idle-in-transaction timeout'), {
				code: '25P03',
			})
		);
		const document = ydocFrom(simpleDoc('stored on the second way'));

		const result = await storeLive(created.id, document, [userId]);
		document.destroy();

		expect(result?.status).toBe('committed');
		expect((await row(created.id)).doc.text).toBe('stored on the second way');
		expect(await listDocumentUpdates(getDb(), created.id, teamId)).toHaveLength(0);
		expect(capture).toHaveBeenCalledWith(
			expect.any(BodyDbError),
			expect.objectContaining({ level: 'fatal', transaction: 'collab.editorHistory' })
		);
		expect(hasUnsettledEditorWork(created.id)).toBe(true);
		expect(takeAuthors(created.id)).toEqual([]);
	});

	it('should name the authors of a lost entry in the next one without crediting them again', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'Owed authors',
		});
		vi.spyOn(updateLog, 'appendDocumentUpdate').mockRejectedValueOnce(
			Object.assign(new Error('check'), { code: '23514' })
		);
		const document = ydocFrom(simpleDoc('by the first'));
		await storeLive(created.id, document, [userId]);
		const pointsOf = async (id: string) =>
			(await getDb().select().from(pointEvents).where(eq(pointEvents.userId, id))).length;
		const before = await pointsOf(userId);

		// Someone else types; the first author's entry is still owed.
		retype(document, 'by the first, then the second');
		await collabAuthorHooks.onChange({
			documentName: created.id,
			context: { user: { id: coUserId } },
		});
		const result = await storeCollabDocument(getDb(), { documentName: created.id, document });
		document.destroy();

		expect(result?.status).toBe('committed');
		expect((await row(created.id)).doc.lastModifiedById).toBe(coUserId);
		const log = await listDocumentUpdates(getDb(), created.id, teamId);
		expect(log).toHaveLength(1);
		expect((await authorRowsOf(created.id)).map((a) => a.userId).sort()).toEqual(
			[userId, coUserId].sort()
		);
		// The second change is not the first author's: no points for it.
		expect(await pointsOf(userId)).toBe(before);
		expect(hasUnsettledEditorWork(created.id)).toBe(false);
	});

	it('should write an owed entry on a store that changes nothing', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'Owed, then idle',
		});
		vi.spyOn(updateLog, 'appendDocumentUpdate').mockRejectedValueOnce(
			Object.assign(new Error('check'), { code: '23514' })
		);
		const document = ydocFrom(simpleDoc('typed once'));
		await storeLive(created.id, document, [userId]);

		// What the port's settle does before a body command: store again, nothing typed.
		await storeCollabDocument(getDb(), {
			documentName: created.id,
			document,
			callerRetries: true,
		});
		document.destroy();

		const log = await listDocumentUpdates(getDb(), created.id, teamId);
		expect(log.map((entry) => entry.authorUserId)).toEqual([userId]);
		expect(hasUnsettledEditorWork(created.id)).toBe(false);
	});

	it('should not report a lost entry when nothing changed and the log cannot be read', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'Idle, log unreadable',
		});
		const document = ydocFrom(simpleDoc('stored and logged'));
		await storeLive(created.id, document, [userId]);
		const capture = vi.spyOn(getErrorTracker(), 'captureException');
		vi.spyOn(history, 'getLoggedCoverage').mockRejectedValueOnce(
			Object.assign(new Error('check'), { code: '23514' })
		);

		const result = await storeLive(created.id, document, []);
		document.destroy();

		expect(result?.status).toBe('committed');
		expect(capture).not.toHaveBeenCalled();
		expect(hasUnsettledEditorWork(created.id)).toBe(false);
	});

	it('should leave a momentary entry failure to a caller that stores again itself', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'Caller retries',
		});
		const capture = vi.spyOn(getErrorTracker(), 'captureException');
		vi.spyOn(updateLog, 'appendDocumentUpdate').mockRejectedValueOnce(
			Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' })
		);
		const document = ydocFrom(simpleDoc('typed'));
		forgetAuthors(created.id);
		await collabAuthorHooks.onChange({
			documentName: created.id,
			context: { user: { id: userId } },
		});

		await storeCollabDocument(getDb(), {
			documentName: created.id,
			document,
			callerRetries: true,
		});
		document.destroy();

		expect(capture).not.toHaveBeenCalled();
		expect(hasUnsettledEditorWork(created.id)).toBe(true);
	});

	it('should report a momentary entry failure as lost when nothing can store again', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'No retry possible',
		});
		const capture = vi.spyOn(getErrorTracker(), 'captureException');
		vi.spyOn(updateLog, 'appendDocumentUpdate').mockRejectedValueOnce(
			Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' })
		);
		const document = ydocFrom(simpleDoc('typed'));

		// No Hocuspocus instance in the payload: nobody to schedule another store.
		const result = await storeLive(created.id, document, [userId]);
		document.destroy();

		expect(result?.status).toBe('committed');
		expect(capture).toHaveBeenCalledTimes(1);
	});

	it('should report a lost entry once, not on every store', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'Reported once',
		});
		const capture = vi.spyOn(getErrorTracker(), 'captureException');
		const broken = () => Object.assign(new Error('check'), { code: '23514' });
		vi.spyOn(updateLog, 'appendDocumentUpdate')
			.mockRejectedValueOnce(broken())
			.mockRejectedValueOnce(broken());
		const document = ydocFrom(simpleDoc('one'));

		await storeLive(created.id, document, [userId]);
		retype(document, 'one two');
		await storeLive(created.id, document, [userId]);
		expect(capture).toHaveBeenCalledTimes(1);

		// An entry is written again: a later loss is a new incident.
		retype(document, 'one two three');
		await storeLive(created.id, document, [userId]);
		vi.spyOn(updateLog, 'appendDocumentUpdate').mockRejectedValueOnce(broken());
		retype(document, 'one two three four');
		await storeLive(created.id, document, [userId]);
		document.destroy();
		expect(capture).toHaveBeenCalledTimes(2);
	});

	it('should store body and entry in full when the last author of the window has no account any more', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'Deleted last author',
		});
		const document = ydocFrom(simpleDoc('the last one to type is gone'));

		const result = await storeLive(created.id, document, [userId, crypto.randomUUID()]);
		document.destroy();

		// Not `state_only`: the commit is credited to the last author who exists.
		expect(result?.status).toBe('committed');
		expect((await row(created.id)).doc.lastModifiedById).toBe(userId);
		const log = await listDocumentUpdates(getDb(), created.id, teamId);
		expect(log.map((entry) => entry.authorUserId)).toEqual([userId]);
	});

	it('should credit the history entry to the window main author', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'History author',
			content: simpleDoc('before'),
		});

		await store(created.id, simpleDoc('after'), [userId]);

		const log = await listDocumentUpdates(getDb(), created.id, teamId);
		expect(log.map((entry) => entry.authorUserId)).toContain(userId);
	});

	it('should tell every editor which state is now stored', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'Stored vector',
			content: simpleDoc('before'),
		});
		const tab = connectionOf(userId);
		const json = simpleDoc('stored text');

		await store(created.id, json, [userId], [tab]);

		const message = parseCollabStoredMessage(tab.sent[0]!);
		const [row] = await getDb()
			.select()
			.from(yjsDocuments)
			.where(eq(yjsDocuments.documentId, created.id));
		// A snapshot, with the deletions: a state vector alone misses changes that only delete.
		const announced = Y.decodeSnapshot(Buffer.from(message!.snapshot, 'base64'));
		const stored = new Y.Doc();
		Y.applyUpdate(stored, row!.state);
		expect(Y.equalSnapshots(announced, Y.snapshot(stored))).toBe(true);
		stored.destroy();
	});

	it('should announce nothing when the state could not be stored', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'Too large',
			content: simpleDoc('before'),
		});
		const tab = connectionOf(userId);
		const limits = config as unknown as { collabMaxYjsStateBytes: number };
		const limit = limits.collabMaxYjsStateBytes;
		limits.collabMaxYjsStateBytes = 1;
		try {
			const result = await store(created.id, simpleDoc('too much'), [userId], [tab]);
			expect(result?.status).toBe('too_large');
		} finally {
			limits.collabMaxYjsStateBytes = limit;
		}

		expect(tab.sent).toHaveLength(0);
	});

	it('should store again later when the database connection drops before the commit', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'Connection drop',
			content: simpleDoc('before'),
		});
		const db = getDb();
		vi.spyOn(db, 'select').mockImplementationOnce(() => {
			throw Object.assign(new Error('write CONNECTION_CLOSED'), {
				code: 'CONNECTION_CLOSED',
			});
		});
		const storeDocumentHooks = vi.fn();
		const document = ydocFrom(simpleDoc('typed during the restart'));

		const result = await storeCollabDocument(db, {
			documentName: created.id,
			document,
			instance: { storeDocumentHooks },
		});
		document.destroy();

		expect(result).toBeNull();
		expect(storeDocumentHooks).toHaveBeenCalledTimes(1);
	});

	describe('retry count', () => {
		const lockTimeout = () => Object.assign(new Error('lock timeout'), { code: '55P03' });

		/** One store of `documentId` while the database answers with `failure`. */
		async function storeFailing(documentId: string, failure: Error, failures = 1) {
			const db = getDb();
			const spy = vi.spyOn(db, 'transaction');
			for (let i = 0; i < failures; i++) spy.mockRejectedValueOnce(failure);
			const storeDocumentHooks = vi.fn();
			const document = ydocFrom(simpleDoc('typed'));
			const outcome = await storeCollabDocument(db, {
				documentName: documentId,
				document,
				instance: { storeDocumentHooks },
			}).catch((err: unknown) => err);
			document.destroy();
			spy.mockRestore();
			return { scheduled: storeDocumentHooks.mock.calls.length > 0, outcome };
		}

		async function nearlyUsedUp() {
			const created = await createDocument(getDb(), {
				teamId,
				createdById: userId,
				title: 'Retries',
				content: simpleDoc('before'),
			});
			for (let i = 0; i < MAX_STORE_RETRIES - 1; i++) {
				expect((await storeFailing(created.id, lockTimeout())).scheduled).toBe(true);
			}
			return created.id;
		}

		it('should start counting afresh after a failure that is not retried', async () => {
			const documentId = await nearlyUsedUp();
			// Not transient: the store's transaction, the commit on its own and its
			// state-only fallback all fail, so nothing is stored.
			const broken = Object.assign(new Error('check'), { code: '23514' });
			const { outcome } = await storeFailing(documentId, broken, 3);
			expect(outcome).toMatchObject({ code: '23514' });

			expect((await storeFailing(documentId, lockTimeout())).scheduled).toBe(true);
			expect((await storeFailing(documentId, lockTimeout())).scheduled).toBe(true);
		});

		it('should start counting afresh once the document was unloaded', async () => {
			const documentId = await nearlyUsedUp();

			await forgetUnloadedDocument({ documentName: documentId });

			expect((await storeFailing(documentId, lockTimeout())).scheduled).toBe(true);
			expect((await storeFailing(documentId, lockTimeout())).scheduled).toBe(true);
		});
	});

	it('should not claim to give up when it was never asked to retry', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'Port path',
			content: simpleDoc('before'),
		});
		const db = getDb();
		vi.spyOn(db, 'transaction').mockRejectedValueOnce(
			Object.assign(new Error('lock timeout'), { code: '55P03' })
		);
		const logError = vi.spyOn(logger, 'error');
		const document = ydocFrom(simpleDoc('x'));

		await expect(
			storeCollabDocument(db, { documentName: created.id, document })
		).rejects.toMatchObject({ code: '55P03' });
		document.destroy();

		expect(JSON.stringify(logError.mock.calls)).not.toContain('giving up');
	});
});
