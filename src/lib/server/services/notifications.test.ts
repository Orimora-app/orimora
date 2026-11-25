import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { notifications, documents } from '#lib/server/db/schema/index.ts';
import {
	createNotification,
	listNotifications,
	countUnread,
	markRead,
	markAllRead,
	getPreferences,
	updatePreferences,
	pruneOldNotifications,
	pruneOrphanedNotifications,
} from './notifications';

describe('Notifications Service (Integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeAll(async () => {
		const { team, user } = await seedTestTeam('notif-' + Date.now(), getDb());
		teamId = team.id;
		userId = user.id;
	});

	describe('createNotification', () => {
		it('creates an in-app notification and returns an id', async () => {
			const db = getDb();
			const id = await createNotification(db, {
				userId,
				teamId,
				type: 'document_updated',
				body: 'A document was updated',
				url: '/doc/abc',
			});
			expect(id).not.toBeNull();
			expect(typeof id).toBe('string');
		});

		it('returns null when in_app prefs are disabled', async () => {
			const db = getDb();
			await updatePreferences(db, userId, { inApp: false });
			const id = await createNotification(db, {
				userId,
				teamId,
				type: 'member_joined',
				body: 'Someone joined',
			});
			expect(id).toBeNull();
			// re-enable for subsequent tests
			await updatePreferences(db, userId, { inApp: true });
		});

		it('returns null for a muted notification type', async () => {
			const db = getDb();
			await updatePreferences(db, userId, { mutedTypes: ['invite_accepted'] });
			const id = await createNotification(db, {
				userId,
				teamId,
				type: 'invite_accepted',
				body: 'Your invite was accepted',
			});
			expect(id).toBeNull();
			await updatePreferences(db, userId, { mutedTypes: [] });
		});
	});

	describe('listNotifications + countUnread', () => {
		it('lists notifications newest-first', async () => {
			const db = getDb();
			const items = await listNotifications(db, userId, teamId);
			expect(Array.isArray(items)).toBe(true);
			if (items.length >= 2) {
				expect(new Date(items[0]!.createdAt) >= new Date(items[1]!.createdAt)).toBe(true);
			}
		});

		it('counts unread notifications', async () => {
			const db = getDb();
			const count = await countUnread(db, userId, teamId);
			expect(typeof count).toBe('number');
			expect(count).toBeGreaterThanOrEqual(0);
		});
	});

	describe('markRead / markAllRead', () => {
		it('marks a single notification as read', async () => {
			const db = getDb();
			const id = await createNotification(db, {
				userId,
				teamId,
				type: 'document_published',
				body: 'Doc published',
			});
			expect(id).not.toBeNull();

			const result = await markRead(db, id!, userId);
			expect(result).toBe(true);

			const items = await listNotifications(db, userId, teamId, true);
			expect(items.find((n) => n.id === id)).toBeUndefined();
		});

		it('returns false when marking another users notification', async () => {
			const db = getDb();
			const id = await createNotification(db, {
				userId,
				teamId,
				type: 'collection_updated',
				body: 'Test',
			});
			const result = await markRead(db, id!, '00000000-0000-0000-0000-000000000000');
			expect(result).toBe(false);
		});

		it('markAllRead marks all unread as read', async () => {
			const db = getDb();
			await createNotification(db, { userId, teamId, type: 'member_joined', body: 'A' });
			await createNotification(db, { userId, teamId, type: 'member_joined', body: 'B' });
			await markAllRead(db, userId, teamId);
			const count = await countUnread(db, userId, teamId);
			expect(count).toBe(0);
		});
	});

	describe('getPreferences / updatePreferences', () => {
		it('returns default prefs for a new user', async () => {
			const db = getDb();
			const { user: newUser } = await seedTestTeam('prefs-' + Date.now(), getDb());
			const prefs = await getPreferences(db, newUser.id);
			expect(prefs.inApp).toBe(true);
			// N-1: email + web-push are OFF by default (privacy opt-in). In-app stays on.
			expect(prefs.email).toBe(false);
			expect(prefs.webPush).toBe(false);
			expect(prefs.mutedTypes).toEqual([]);
		});

		it('upserts preferences', async () => {
			const db = getDb();
			await updatePreferences(db, userId, { email: false, mutedTypes: ['document_updated'] });
			const prefs = await getPreferences(db, userId);
			expect(prefs.email).toBe(false);
			expect(prefs.mutedTypes).toContain('document_updated');
			// restore
			await updatePreferences(db, userId, { email: true, mutedTypes: [] });
		});

		it('round-trips the web-push channel preference (F-21-009)', async () => {
			const db = getDb();
			const { user: u } = await seedTestTeam('webpush-' + Date.now(), getDb());

			// Disabling web-push must not touch the other channels.
			await updatePreferences(db, u.id, { webPush: false });
			let prefs = await getPreferences(db, u.id);
			expect(prefs.webPush).toBe(false);
			expect(prefs.inApp).toBe(true);
			// N-1: email is off by default and untouched here.
			expect(prefs.email).toBe(false);

			// And it toggles back independently.
			await updatePreferences(db, u.id, { webPush: true });
			prefs = await getPreferences(db, u.id);
			expect(prefs.webPush).toBe(true);
		});
	});

	describe('pruneOldNotifications (F-21-005)', () => {
		it('deletes only read notifications older than the retention window', async () => {
			const db = getDb();
			const old = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);

			// read + old → pruned
			const a = await createNotification(db, {
				userId,
				teamId,
				type: 'member_joined',
				body: 'old-read',
			});
			await markRead(db, a!, userId);
			await db.update(notifications).set({ createdAt: old }).where(eq(notifications.id, a!));

			// unread + old → kept (not read)
			const b = await createNotification(db, {
				userId,
				teamId,
				type: 'member_joined',
				body: 'old-unread',
			});
			await db.update(notifications).set({ createdAt: old }).where(eq(notifications.id, b!));

			// read + recent → kept (newer than retention)
			const c = await createNotification(db, {
				userId,
				teamId,
				type: 'member_joined',
				body: 'new-read',
			});
			await markRead(db, c!, userId);

			const deleted = await pruneOldNotifications(db);
			expect(deleted).toBeGreaterThanOrEqual(1);

			const remaining = await db
				.select({ id: notifications.id })
				.from(notifications)
				.where(eq(notifications.userId, userId));
			const ids = remaining.map((r) => r.id);
			expect(ids).not.toContain(a);
			expect(ids).toContain(b);
			expect(ids).toContain(c);
		});
	});

	describe('pruneOrphanedNotifications (F-21-007)', () => {
		/** Inserts a notification directly (bypassing the prefs check). */
		async function insertNotif(
			db: ReturnType<typeof getDb>,
			over: { entityType?: string | null; entityId?: string | null; body: string }
		): Promise<string> {
			const [row] = await db
				.insert(notifications)
				.values({
					userId,
					teamId,
					type: 'document_updated',
					body: over.body,
					entityType: over.entityType ?? null,
					entityId: over.entityId ?? null,
				})
				.returning({ id: notifications.id });
			return row!.id;
		}

		it('deletes notifications whose document/comment entity no longer exists, keeps the rest', async () => {
			const db = getDb();

			// A real document → its notification must be kept.
			const [doc] = await db
				.insert(documents)
				.values({ teamId, createdById: userId, title: 'Live doc' })
				.returning({ id: documents.id });

			const live = await insertNotif(db, {
				entityType: 'document',
				entityId: doc!.id,
				body: 'live-doc-notif',
			});
			// Document entityId that does not exist → orphan.
			const orphanDoc = await insertNotif(db, {
				entityType: 'document',
				entityId: '00000000-0000-4000-8000-0000000000d0',
				body: 'orphan-doc-notif',
			});
			// Comment entityId that does not exist → orphan.
			const orphanComment = await insertNotif(db, {
				entityType: 'comment',
				entityId: '00000000-0000-4000-8000-0000000000c0',
				body: 'orphan-comment-notif',
			});
			// No entityId (badge-style) → never an orphan.
			const noEntity = await insertNotif(db, {
				entityType: 'badge',
				entityId: null,
				body: 'badge-notif',
			});

			const removed = await pruneOrphanedNotifications(db);
			expect(removed).toBeGreaterThanOrEqual(2);

			const ids = (
				await db
					.select({ id: notifications.id })
					.from(notifications)
					.where(eq(notifications.userId, userId))
			).map((r) => r.id);

			expect(ids).toContain(live); // entity exists → kept
			expect(ids).toContain(noEntity); // null entityId → kept
			expect(ids).not.toContain(orphanDoc); // entity gone → pruned
			expect(ids).not.toContain(orphanComment); // entity gone → pruned
		});
	});
});
