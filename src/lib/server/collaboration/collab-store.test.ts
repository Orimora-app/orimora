import { describe, it, expect, beforeAll } from 'vitest';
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
import { seedTestTeam, takeFirst, useTestTransaction } from '../../../tests/helpers/db';
import { COLLAB_AWARD_MESSAGE } from '#lib/shared/collab-messages.ts';
import { storeCollabDocument } from './collab-store';
import { collabAuthorHooks, forgetAuthors } from './collab-authors';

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
		expect(firstTab.sent.map((m) => JSON.parse(m).type)).toEqual([COLLAB_AWARD_MESSAGE]);
		expect(lastTab.sent).toHaveLength(1);
		expect(passive.sent).toHaveLength(0);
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
		expect(watcher.sent).toHaveLength(0);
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
});
