import { describe, it, expect, beforeAll } from 'vitest';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';
import { users } from '#lib/server/db/schema/index.ts';
import { notifyTeamExcept, notifyMany, dispatchCommentNotifications } from './notify';
import { listNotifications, updatePreferences, markAllRead } from './notifications';
import { createDocument } from './documents';
import { createCollection } from './collections';

describe('notifyTeamExcept (integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let adminId: string;
	let memberId: string;

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('notifyt-' + Date.now(), db);
		teamId = team.id;
		adminId = user.id;
		const m = takeFirst(
			await db
				.insert(users)
				.values({
					email: `member-${Date.now()}@example.com`,
					name: 'Member',
					teamId,
					role: 'member',
				})
				.returning(),
			'notify:member'
		);
		memberId = m.id;
	});

	it('notifies teammates but not the actor', async () => {
		const db = getDb();
		const documentTitle = `notify-exclude-${Date.now()}`;
		await notifyTeamExcept(db, teamId, adminId, {
			template: { type: 'document_updated', actorLabel: 'Admin', documentTitle },
			url: '/doc/test-id',
		});
		// Body is rendered server-side from the template; we assert against
		// the unique documentTitle slug we put into the template so the
		// match is independent of the exact localised wording.
		const memberItems = await listNotifications(db, memberId, teamId);
		expect(memberItems.some((n) => n.body.includes(documentTitle))).toBe(true);
		const adminItems = await listNotifications(db, adminId, teamId);
		expect(adminItems.some((n) => n.body.includes(documentTitle))).toBe(false);
	});

	it('bulk path (F-21-010): inserts for eligible recipients, suppresses muted/disabled', async () => {
		const db = getDb();

		// Three fresh recipients → forces the bulk path (>1).
		const mk = async (suffix: string) =>
			takeFirst(
				await db
					.insert(users)
					.values({
						email: `bulk-${suffix}-${Date.now()}@example.com`,
						name: `Bulk ${suffix}`,
						teamId,
						role: 'member',
					})
					.returning(),
				'notify:bulk'
			).id;

		const aId = await mk('a'); // default prefs → notified
		const bId = await mk('b'); // in-app disabled → suppressed
		const cId = await mk('c'); // type muted → suppressed

		await updatePreferences(db, bId, { inApp: false });
		await updatePreferences(db, cId, { mutedTypes: ['document_updated'] });

		const documentTitle = `bulk-notify-${Date.now()}`;
		await notifyMany(db, [aId, bId, cId], {
			teamId,
			template: { type: 'document_updated', actorLabel: 'Admin', documentTitle },
			entityId: '00000000-0000-4000-8000-0000000000aa',
			entityType: 'document',
			actorId: adminId,
			url: '/doc/doc-x',
		});

		const has = async (uid: string) =>
			(await listNotifications(db, uid, teamId)).some((n) => n.body.includes(documentTitle));
		expect(await has(aId)).toBe(true); // eligible
		expect(await has(bId)).toBe(false); // in-app disabled
		expect(await has(cId)).toBe(false); // muted
	});

	it('coalesces repeat document activity into one unread row (N-3)', async () => {
		const db = getDb();
		const mk = async (suffix: string) =>
			takeFirst(
				await db
					.insert(users)
					.values({
						email: `coal-${suffix}-${Date.now()}@example.com`,
						name: `Coal ${suffix}`,
						teamId,
						role: 'member',
					})
					.returning(),
				'notify:coalesce'
			).id;
		const aId = await mk('a');
		const bId = await mk('b'); // ≥2 recipients → bulk path (where coalescing lives)
		const entityId = '00000000-0000-4000-8000-0000000000bb';
		const title = `coalesce-${Date.now()}`;
		const payload = {
			teamId,
			template: {
				type: 'document_updated' as const,
				actorLabel: 'Admin',
				documentTitle: title,
			},
			entityId,
			entityType: 'document',
			actorId: adminId,
			url: '/doc/x',
		};
		const rowsFor = async (uid: string) =>
			(await listNotifications(db, uid, teamId)).filter((n) => n.body.includes(title));

		// Two fan-outs for the same (type, entity) while the first stays unread.
		await notifyMany(db, [aId, bId], payload);
		await notifyMany(db, [aId, bId], payload);

		// Coalesced: still exactly ONE unread row per recipient (no pile-up).
		expect(await rowsFor(aId)).toHaveLength(1);
		expect(await rowsFor(bId)).toHaveLength(1);

		// Once read, the next activity resurfaces a fresh row (no permanent silence).
		await markAllRead(db, aId, teamId);
		await notifyMany(db, [aId, bId], payload);
		expect((await rowsFor(aId)).length).toBeGreaterThanOrEqual(1);
		expect(await rowsFor(bId)).toHaveLength(1); // b still unread → still coalesced
	});
});

// P0-4 (audit 2026-06-19): comment-notification dispatch reads the target doc
// without a deletedAt filter → a trashed document would still notify its owner.
// dispatch fires `void notify(...)` (fire-and-forget), so we poll a bounded
// budget: the live case proves an insert lands well within it, which makes the
// trashed case's "still absent after the full budget" assertion meaningful.
describe('dispatchCommentNotifications — soft-deleted documents do not notify (P0-4)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let ownerId: string;
	let actorId: string;
	let collectionId: string;

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('notify-sd-' + Date.now(), db);
		teamId = team.id;
		ownerId = user.id; // doc owner = comment_new recipient
		const actor = takeFirst(
			await db
				.insert(users)
				.values({
					email: `commenter-${Date.now()}@example.com`,
					name: 'Commenter',
					teamId,
					role: 'member',
				})
				.returning(),
			'notify-sd:actor'
		);
		actorId = actor.id;
		const col = await createCollection(db, { name: 'Notify-SD', teamId, createdById: ownerId });
		collectionId = col.id;
	});

	/** Polls up to ~1s for the owner to (not) have a notification mentioning `slug`. */
	async function pollOwnerHas(slug: string): Promise<boolean> {
		const db = getDb();
		for (let i = 0; i < 40; i++) {
			const items = await listNotifications(db, ownerId, teamId);
			if (items.some((n) => n.body.includes(slug))) return true;
			await new Promise((r) => setTimeout(r, 25));
		}
		return false;
	}

	async function dispatchFor(title: string, opts: { trashed: boolean }) {
		const db = getDb();
		const { eq } = await import('drizzle-orm');
		const { documents } = await import('#lib/server/db/schema/index.ts');
		const doc = await createDocument(db, {
			teamId,
			createdById: ownerId,
			collectionId,
			title,
		});
		if (opts.trashed) {
			await db
				.update(documents)
				.set({ deletedAt: new Date() })
				.where(eq(documents.id, doc.id));
		}
		await dispatchCommentNotifications(db, {
			documentId: doc.id,
			teamId,
			actorId,
			actorLabel: 'Commenter',
			commentId: '00000000-0000-4000-8000-000000000abc',
			parentCommentId: null,
		});
	}

	it('notifies the document owner for a live document', async () => {
		const title = `notify-live-${Date.now()}`;
		await dispatchFor(title, { trashed: false });
		expect(await pollOwnerHas(title)).toBe(true);
	});

	it('does not notify the owner for a soft-deleted document', async () => {
		const title = `notify-trash-${Date.now()}`;
		await dispatchFor(title, { trashed: true });
		expect(await pollOwnerHas(title)).toBe(false);
	});
});
