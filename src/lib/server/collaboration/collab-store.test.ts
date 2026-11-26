import { describe, it, expect, beforeAll, vi, afterEach } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { prosemirrorJSONToYDoc } from 'y-prosemirror';
import type { Doc as YDoc } from 'yjs';
import { getEditorSchema } from '#lib/editor-schema.ts';
import {
	documents,
	notifications,
	pointEvents,
	users,
	yjsDocuments,
} from '#lib/server/db/schema/index.ts';
import { seedBadges } from '#lib/server/gamification/gamification-config.ts';
import { createDocument } from '#lib/server/services/documents.ts';
import { logger } from '#lib/server/logger.ts';
import { listDocumentUpdates } from '#lib/server/services/document-history.ts';
import { seedTestTeam, takeFirst, useTestTransaction } from '../../../tests/helpers/db';
import {
	COLLAB_AWARD_MESSAGE,
	COLLAB_STORED_MESSAGE,
	parseCollabStoredMessage,
} from '#lib/shared/collab-messages.ts';
import * as Y from 'yjs';
import { config } from '#lib/server/config.ts';
import { MAX_STORE_RETRIES, forgetUnloadedDocument, storeCollabDocument } from './collab-store';
import { collabAuthorHooks, forgetAuthors, takeAuthors } from './collab-authors';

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
			// Not transient: the commit and its state-only fallback both fail.
			const broken = Object.assign(new Error('check'), { code: '23514' });
			const { outcome } = await storeFailing(documentId, broken, 2);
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
