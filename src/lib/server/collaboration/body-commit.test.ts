/**
 * The single writer of a collaborative body (design v3, §4.2): state and
 * projection in one transaction, metadata only on a real change. Concurrency
 * lives in `body-commit.race.test.ts`.
 */
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import * as Y from 'yjs';
import { prosemirrorJSONToYDoc } from 'y-prosemirror';
import { getEditorSchema } from '#lib/editor-schema.ts';
import { config } from '#lib/server/config.ts';
import { documents, yjsDocuments } from '#lib/server/db/schema/index.ts';
import { getErrorTracker } from '#lib/server/observability/error-tracker.ts';
import { logger } from '#lib/server/logger.ts';
import { createDocument } from '#lib/server/services/documents.ts';
import { bodiesEqual } from '#lib/server/services/body-equality.ts';
import { seedTestTeam, takeFirst, useTestTransaction } from '../../../tests/helpers/db';
import {
	commitBody,
	isTransientDbError,
	loadSnapshotModules,
	snapshotYDoc,
	type BodySnapshot,
} from './body-commit';
import { BodyDbError } from './db-error';

const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const doc = (...content: unknown[]) => ({ type: 'doc', content });
const mention = (userId: string) => ({
	type: 'paragraph',
	content: [{ type: 'mention', attrs: { id: `user:${userId}`, label: 'Someone' } }],
});

function snapshotOf(content: Record<string, unknown>): BodySnapshot {
	const ydoc = prosemirrorJSONToYDoc(getEditorSchema(), content, 'prosemirror');
	try {
		return snapshotYDoc(ydoc, { Y, ypm: { yDocToProsemirrorJSON: yDocToJson } });
	} finally {
		ydoc.destroy();
	}
}

// Resolved once in beforeAll so `snapshotOf` stays synchronous.
let yDocToJson: (doc: Y.Doc, field: string) => Record<string, unknown>;

describe('commitBody (Integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;
	let otherUserId: string;

	beforeAll(async () => {
		const modules = await loadSnapshotModules();
		yDocToJson = modules.ypm.yDocToProsemirrorJSON;
		const db = getDb();
		const seeded = await seedTestTeam('body-commit-' + Date.now(), db);
		teamId = seeded.team.id;
		userId = seeded.user.id;
		otherUserId = (await seedTestTeam('body-commit-other-' + Date.now(), db)).user.id;
	}, 30_000);

	afterEach(() => {
		vi.restoreAllMocks();
	});

	async function newDoc(content: Record<string, unknown> | null = null) {
		return createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'Commit ' + crypto.randomUUID(),
			...(content ? { content } : {}),
		});
	}

	async function row(id: string) {
		const db = getDb();
		const d = takeFirst(await db.select().from(documents).where(eq(documents.id, id)));
		const [y] = await db.select().from(yjsDocuments).where(eq(yjsDocuments.documentId, id));
		return { doc: d, yjs: y ?? null };
	}

	it('should derive a projection equal to the Y.Doc it was taken from', () => {
		const snapshot = snapshotOf(doc(para('Hallo')));

		expect(bodiesEqual(snapshot.projected.content, doc(para('Hallo')))).toBe(true);
		expect(snapshot.projected.text).toContain('Hallo');
		const restored = new Y.Doc();
		Y.applyUpdate(restored, snapshot.state);
		expect(bodiesEqual(yDocToJson(restored, 'prosemirror'), doc(para('Hallo')))).toBe(true);
		restored.destroy();
	});

	it('should write state, projection and metadata together on a change', async () => {
		const created = await newDoc();
		const before = await row(created.id);

		const result = await commitBody(getDb(), {
			documentId: created.id,
			teamId,
			snapshot: snapshotOf(doc(para('Neuer Text'))),
			authorUserId: userId,
		});

		expect(result).toMatchObject({ status: 'committed', changed: true });
		const after = await row(created.id);
		expect(bodiesEqual(after.doc.content, doc(para('Neuer Text')))).toBe(true);
		expect(after.doc.text).toContain('Neuer Text');
		expect(after.doc.revision).toBe(before.doc.revision + 1);
		expect(after.doc.lastModifiedById).toBe(userId);
		expect(after.yjs).not.toBeNull();
	});

	it('should store the state but change nothing else when the body is the same', async () => {
		const created = await newDoc(doc(para('Gleich')));
		const snapshot = snapshotOf(doc(para('Gleich')));
		const before = await row(created.id);

		const result = await commitBody(getDb(), {
			documentId: created.id,
			teamId,
			snapshot,
			authorUserId: userId,
		});

		expect(result).toMatchObject({
			status: 'committed',
			changed: false,
			newMentionUserIds: [],
		});
		const after = await row(created.id);
		expect(after.doc.revision).toBe(before.doc.revision);
		expect(after.doc.bodyVersion).toBe(before.doc.bodyVersion);
		expect(Buffer.compare(after.yjs!.state, snapshot.state)).toBe(0);
	});

	it('should not write anything for a document in the trash', async () => {
		const created = await newDoc(doc(para('Alt')));
		await getDb()
			.update(documents)
			.set({ deletedAt: new Date() })
			.where(eq(documents.id, created.id));

		const result = await commitBody(getDb(), {
			documentId: created.id,
			teamId,
			snapshot: snapshotOf(doc(para('Neu'))),
			authorUserId: userId,
		});

		expect(result.status).toBe('gone');
		const after = await row(created.id);
		expect(bodiesEqual(after.doc.content, doc(para('Alt')))).toBe(true);
		expect(after.yjs).toBeNull();
	});

	it('should not write anything for a document of another team', async () => {
		const created = await newDoc(doc(para('Alt')));

		const result = await commitBody(getDb(), {
			documentId: created.id,
			teamId: crypto.randomUUID(),
			snapshot: snapshotOf(doc(para('Neu'))),
			authorUserId: userId,
		});

		expect(result.status).toBe('gone');
		expect((await row(created.id)).yjs).toBeNull();
	});

	it('should not write anything when the state is over the size limit', async () => {
		const created = await newDoc(doc(para('Alt')));
		const snapshot = snapshotOf(doc(para('Neu')));

		const result = await commitBody(getDb(), {
			documentId: created.id,
			teamId,
			snapshot: { ...snapshot, state: Buffer.alloc(config.collabMaxYjsStateBytes + 1) },
			authorUserId: userId,
		});

		expect(result.status).toBe('too_large');
		const after = await row(created.id);
		expect(bodiesEqual(after.doc.content, doc(para('Alt')))).toBe(true);
		expect(after.yjs).toBeNull();
	});

	it('should report only mentions the change added', async () => {
		const created = await newDoc(doc(mention(otherUserId)));
		const added = crypto.randomUUID();

		const result = await commitBody(getDb(), {
			documentId: created.id,
			teamId,
			snapshot: snapshotOf(doc(mention(otherUserId), mention(added))),
			authorUserId: userId,
		});

		expect(result.newMentionUserIds).toEqual([added]);
	});

	it('should move revision and backlinks but keep the last editor when nobody can be credited', async () => {
		const created = await newDoc(doc(para('Alt')));
		const before = await row(created.id);

		const result = await commitBody(getDb(), {
			documentId: created.id,
			teamId,
			snapshot: snapshotOf(doc(para('Neu'))),
			authorUserId: null,
		});

		expect(result.changed).toBe(true);
		const after = await row(created.id);
		expect(after.doc.revision).toBe(before.doc.revision + 1);
		expect(after.doc.lastModifiedById).toBe(before.doc.lastModifiedById);
	});

	it('should rethrow a transient failure instead of storing the state alone', async () => {
		const created = await newDoc(doc(para('Alt')));
		const deadlock = Object.assign(new Error('deadlock detected, params: Neu'), {
			code: '40P01',
		});
		const db = getDb();
		vi.spyOn(db, 'transaction').mockRejectedValueOnce(deadlock);

		const failure = await commitBody(db, {
			documentId: created.id,
			teamId,
			snapshot: snapshotOf(doc(para('Neu'))),
			authorUserId: userId,
		}).catch((err: unknown) => err);

		// Still recognisable as transient, so the store retries; without the query.
		expect(failure).toBeInstanceOf(BodyDbError);
		expect(isTransientDbError(failure)).toBe(true);
		expect((failure as Error).message).not.toContain('Neu');
		expect((await row(created.id)).yjs).toBeNull();
	});

	it('should keep the state alone and report it when the projection cannot be written', async () => {
		const created = await newDoc(doc(para('Alt')));
		const capture = vi.spyOn(getErrorTracker(), 'captureException');
		const logError = vi.spyOn(logger, 'error');
		const snapshot = snapshotOf(doc(para('Geheimer Text')));

		const result = await commitBody(getDb(), {
			documentId: created.id,
			teamId,
			// Postgres refuses NUL in text and jsonb: the projection write fails.
			snapshot: { ...snapshot, projected: { ...snapshot.projected, text: 'a\u0000b' } },
			authorUserId: userId,
		});

		expect(result.status).toBe('state_only');
		const after = await row(created.id);
		expect(bodiesEqual(after.doc.content, doc(para('Alt')))).toBe(true);
		expect(Buffer.compare(after.yjs!.state, snapshot.state)).toBe(0);
		expect(capture).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ level: 'fatal' })
		);
		// The real Drizzle error names every query parameter, i.e. the body; neither
		// the log nor the error tracker may get it (review 3, finding D).
		const reported = capture.mock.calls[0]![0] as Error;
		expect(`${reported.message} ${String(reported.cause ?? '')}`).not.toContain('Geheimer');
		expect(reported.message).toContain('22021');
		const logged = JSON.stringify(logError.mock.calls);
		expect(logged).toContain('22021');
		expect(logged).not.toContain('Geheimer');
	});

	it('should report the projection failure even when storing the state alone fails too', async () => {
		const created = await newDoc(doc(para('Alt')));
		const capture = vi.spyOn(getErrorTracker(), 'captureException');
		const projectionFailed = Object.assign(new Error('projection'), { code: '22021' });
		const stateFailed = Object.assign(new Error('state'), { code: '23514' });
		const db = getDb();
		vi.spyOn(db, 'transaction')
			.mockRejectedValueOnce(projectionFailed)
			.mockRejectedValueOnce(stateFailed);

		await expect(
			commitBody(db, {
				documentId: created.id,
				teamId,
				snapshot: snapshotOf(doc(para('Neu'))),
				authorUserId: userId,
			})
		).rejects.toMatchObject({ name: 'BodyDbError', code: '23514' });
		expect(capture).toHaveBeenCalledWith(
			expect.objectContaining({ name: 'BodyDbError', code: '22021' }),
			expect.objectContaining({ level: 'fatal' })
		);
	});
});

describe('isTransientDbError', () => {
	const wrapped = (code: string) => ({ message: 'Failed query', cause: { code } });

	it.each([
		['lock timeout', { code: '55P03' }],
		['deadlock', { code: '40P01' }],
		['serialisation', { code: '40001' }],
		['server shutting down', { code: '57P01' }],
		['server starting', { code: '57P03' }],
		['connection failure', { code: '08006' }],
		['postgres.js: connection closed', { code: 'CONNECTION_CLOSED' }],
		['postgres.js: connection ended', { code: 'CONNECTION_ENDED' }],
		['network: reset', { code: 'ECONNRESET' }],
		['network: refused', { code: 'ECONNREFUSED' }],
		['wrapped by Drizzle', wrapped('CONNECTION_CLOSED')],
	])('should treat %s as transient', (_label, err) => {
		expect(isTransientDbError(err)).toBe(true);
	});

	it.each([
		['bad input', { code: '22021' }],
		['check violation', { code: '23514' }],
		['no code', new Error('boom')],
	])('should not treat %s as transient', (_label, err) => {
		expect(isTransientDbError(err)).toBe(false);
	});
});
