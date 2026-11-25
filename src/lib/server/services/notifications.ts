import { and, count, desc, eq, inArray, isNotNull, lt, notExists, or, sql } from 'drizzle-orm';
import {
	notifications,
	notificationPreferences,
	documents,
	comments,
	type NotificationType,
} from '#lib/server/db/schema/index.ts';
import { logger } from '#lib/server/logger.ts';

import { firstRowOrThrow, type DbOrTx as Db } from '#lib/server/db/index.ts';
import { notificationRepository } from '#lib/server/repositories/notificationRepository.ts';
import {
	resolvePreferences,
	resolvedToLegacy,
	legacyFormToOverrides,
	toSparseOverrides,
	type NotificationMatrix,
} from './notification-defaults';

/**
 * Defensive guard for `notification_preferences.muted_types`. Since F-21-004 the
 * column is real `jsonb`, so Postgres returns an already-parsed array — but we
 * still coerce a non-array value (a corrupt row or a manual SQL write) to an
 * empty list so a bad value can't make a user silently receive **zero**
 * notifications (the original F-21-002 failure mode).
 */
function asMutedTypes(raw: unknown): NotificationType[] {
	if (Array.isArray(raw)) return raw as NotificationType[];
	if (raw != null) logger.warn('muted_types is not an array — falling back to empty list');
	return [];
}
const NOTIFICATIONS_PAGE_SIZE = 30;
/** Auto-delete notifications older than this many days */
const RETENTION_DAYS = 90;

// ── Read / List ───────────────────────────────────────────────────────────────

export interface NotificationRow {
	id: string;
	type: NotificationType;
	entityId: string | null;
	entityType: string | null;
	actorId: string | null;
	body: string;
	url: string | null;
	read: boolean;
	createdAt: Date;
}

export interface ListNotificationsOptions {
	onlyUnread?: boolean;
	/** Zero-based offset for pagination. Defaults to 0. */
	offset?: number;
}

/**
 * Lists notifications for a user, sorted newest-first.
 * Supports optional unread filter and offset-based pagination.
 */
export async function listNotifications(
	db: Db,
	userId: string,
	teamId: string,
	options: ListNotificationsOptions | boolean = {}
): Promise<NotificationRow[]> {
	// Accept legacy boolean (onlyUnread) for backwards compat
	const opts: ListNotificationsOptions =
		typeof options === 'boolean' ? { onlyUnread: options } : options;
	const { onlyUnread = false, offset = 0 } = opts;

	const conditions = [eq(notifications.userId, userId), eq(notifications.teamId, teamId)];
	if (onlyUnread) conditions.push(eq(notifications.read, false));

	return db
		.select({
			id: notifications.id,
			type: notifications.type,
			entityId: notifications.entityId,
			entityType: notifications.entityType,
			actorId: notifications.actorId,
			body: notifications.body,
			url: notifications.url,
			read: notifications.read,
			createdAt: notifications.createdAt,
		})
		.from(notifications)
		.where(and(...conditions))
		.orderBy(desc(notifications.createdAt))
		.limit(NOTIFICATIONS_PAGE_SIZE)
		.offset(offset);
}

/**
 * Returns the count of unread notifications for a user.
 *
 * F-21-003: uses SQL `COUNT(*)` instead of pulling all matching UUIDs over
 * the wire and counting client-side. The frontend typically polls this
 * every minute for the bell badge; on an active user with hundreds of
 * unread items the old implementation transferred ~7 KB per poll just to
 * return a single integer. PostgreSQL uses the `notifications_read_idx`
 * partial index (userId, read) for the new path.
 */
export async function countUnread(db: Db, userId: string, teamId: string): Promise<number> {
	const [row] = await db
		.select({ value: count() })
		.from(notifications)
		.where(
			and(
				eq(notifications.userId, userId),
				eq(notifications.teamId, teamId),
				eq(notifications.read, false)
			)
		);
	return row?.value ?? 0;
}

// ── Write ─────────────────────────────────────────────────────────────────────

export interface CreateNotificationInput {
	userId: string;
	teamId: string;
	type: NotificationType;
	body: string;
	entityId?: string;
	entityType?: string;
	actorId?: string;
	url?: string;
}

/**
 * Creates a single in-app notification.
 * Checks user preferences first – skips silently if in_app is disabled or type is muted.
 */
export async function createNotification(
	db: Db,
	input: CreateNotificationInput
): Promise<string | null> {
	const prefs = await getPreferences(db, input.userId);

	if (!prefs.inApp) return null;

	const muted = asMutedTypes(prefs.mutedTypes);
	if (muted.includes(input.type)) return null;

	const row = firstRowOrThrow(
		await notificationRepository
			.insert(db, {
				userId: input.userId,
				teamId: input.teamId,
				type: input.type,
				body: input.body,
				entityId: input.entityId,
				entityType: input.entityType,
				actorId: input.actorId,
				url: input.url,
			})
			.returning({ id: notifications.id }),
		'createNotification'
	);

	return row.id;
}

/**
 * Marks one notification as read. Only allowed for the owning user.
 */
export async function markRead(db: Db, id: string, userId: string): Promise<boolean> {
	const result = await notificationRepository
		.updateWhere(db, and(eq(notifications.id, id), eq(notifications.userId, userId)), {
			read: true,
		})
		.returning({ id: notifications.id });
	return result.length > 0;
}

/** Marks all notifications for a user as read. */
export async function markAllRead(db: Db, userId: string, teamId: string): Promise<void> {
	await notificationRepository.updateWhere(
		db,
		and(
			eq(notifications.userId, userId),
			eq(notifications.teamId, teamId),
			eq(notifications.read, false)
		),
		{ read: true }
	);
}

// ── Preferences ───────────────────────────────────────────────────────────────

export interface PreferenceRow {
	inApp: boolean;
	email: boolean;
	webPush: boolean;
	mutedTypes: NotificationType[];
}

/**
 * Resolves a user's full per-type × per-channel matrix from the sparse `channels`
 * column + {@link DEFAULT_NOTIFICATION_MATRIX}. SINGLE source the send path gates
 * on (N-2) — no `?? true` anywhere.
 */
export async function getResolvedPreferences(db: Db, userId: string): Promise<NotificationMatrix> {
	const [row] = await db
		.select({ channels: notificationPreferences.channels })
		.from(notificationPreferences)
		.where(eq(notificationPreferences.userId, userId))
		.limit(1);
	return resolvePreferences(row?.channels ?? null);
}

/**
 * Legacy 3-toggle view, DERIVED from the resolved matrix (transitional, phase 1).
 * Kept so the current settings UI + the single `notify()` path keep working until
 * the matrix UI (phase 3) reads {@link getResolvedPreferences} directly.
 */
export async function getPreferences(db: Db, userId: string): Promise<PreferenceRow> {
	return resolvedToLegacy(await getResolvedPreferences(db, userId));
}

export interface UpdatePreferencesInput {
	inApp?: boolean;
	email?: boolean;
	webPush?: boolean;
	mutedTypes?: NotificationType[];
}

/**
 * Upserts notification preferences. Interim 3-toggle path (phase 1): merges the
 * partial legacy input onto the user's current (legacy-derived) state, then
 * translates the full legacy form into sparse `channels` overrides — the single
 * source of truth. Replaced by a matrix-shaped writer in phase 3.
 */
export async function updatePreferences(
	db: Db,
	userId: string,
	input: UpdatePreferencesInput
): Promise<void> {
	const current = await getPreferences(db, userId);
	const merged = {
		inApp: input.inApp ?? current.inApp,
		email: input.email ?? current.email,
		webPush: input.webPush ?? current.webPush,
		mutedTypes: input.mutedTypes ?? current.mutedTypes,
	};
	const channels = legacyFormToOverrides(merged);

	await db
		.insert(notificationPreferences)
		.values({ userId, channels })
		.onConflictDoUpdate({
			target: notificationPreferences.userId,
			set: { channels, updatedAt: new Date() },
		});
}

/**
 * Persists a full per-type × per-channel matrix from the settings UI (phase 3).
 * Stored sparse (only deviations from DEFAULT_NOTIFICATION_MATRIX) so future
 * default changes propagate. This is the authoritative writer; the legacy
 * {@link updatePreferences} stays for the partial 3-toggle API + tests.
 */
export async function updateChannelPreferences(
	db: Db,
	userId: string,
	matrix: NotificationMatrix
): Promise<void> {
	const channels = toSparseOverrides(matrix);
	await db
		.insert(notificationPreferences)
		.values({ userId, channels })
		.onConflictDoUpdate({
			target: notificationPreferences.userId,
			set: { channels, updatedAt: new Date() },
		});
}

// ── Housekeeping ──────────────────────────────────────────────────────────────

/** Rows deleted per batch by `pruneOldNotifications` (F-21-005). */
const PRUNE_BATCH_SIZE = 1000;

/**
 * Deletes read notifications older than RETENTION_DAYS.
 * Called by the maintenance cron endpoint.
 *
 * F-21-005: deletes in bounded batches rather than one statement. On a large
 * table a single `DELETE ... WHERE created_at < cutoff` holds a long lock and
 * `RETURNING` every id would pull the whole deleted set into memory. Each batch
 * deletes at most `PRUNE_BATCH_SIZE` rows (selected by a `LIMIT`ed subquery) and
 * the loop stops once a batch comes back short — i.e. nothing more matches.
 */
export async function pruneOldNotifications(db: Db): Promise<number> {
	const cutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000);
	let total = 0;
	for (;;) {
		const batch = await notificationRepository
			.deleteWhere(
				db,
				inArray(
					notifications.id,
					db
						.select({ id: notifications.id })
						.from(notifications)
						.where(
							and(eq(notifications.read, true), lt(notifications.createdAt, cutoff))
						)
						.limit(PRUNE_BATCH_SIZE)
				)
			)
			.returning({ id: notifications.id });
		total += batch.length;
		if (batch.length < PRUNE_BATCH_SIZE) break;
	}
	logger.info('Pruned old notifications', { count: total });
	return total;
}

/**
 * Deletes notifications whose referenced entity no longer exists (F-21-007).
 *
 * `notifications.entityId` is a polymorphic UUID with no foreign key, so a
 * HARD-deleted document or comment leaves the notification pointing at nothing:
 * its deep-link 404s and, if unread, it never ages out via `pruneOldNotifications`
 * (which only touches READ rows). This removes those orphans.
 *
 * Only `document` and `comment` are checked — they have hard-delete paths
 * (`purgeExpiredTrash` after the 30-day trash window; comment delete). A
 * soft-deleted document still has a row, so its notification is kept until the
 * row is purged. Collections are only soft-deleted, and badge/level/streak
 * notifications carry no entityId, so neither can orphan.
 *
 * Runs in the maintenance cron AFTER `purgeExpiredTrash`, so freshly-purged
 * documents are cleaned in the same pass. A single statement (not batched): the
 * orphan set is sparse, so a `LIMIT`ed batch loop would just re-scan the table.
 */
export async function pruneOrphanedNotifications(db: Db): Promise<number> {
	const deleted = await notificationRepository
		.deleteWhere(
			db,
			and(
				isNotNull(notifications.entityId),
				or(
					and(
						eq(notifications.entityType, 'document'),
						notExists(
							db
								.select({ one: sql`1` })
								.from(documents)
								.where(eq(documents.id, notifications.entityId))
						)
					),
					and(
						eq(notifications.entityType, 'comment'),
						notExists(
							db
								.select({ one: sql`1` })
								.from(comments)
								.where(eq(comments.id, notifications.entityId))
						)
					)
				)
			)
		)
		.returning({ id: notifications.id });
	if (deleted.length > 0) {
		logger.info('Pruned orphaned notifications', { count: deleted.length });
	}
	return deleted.length;
}

// ── Email helpers (used by email-notifications flow) ─────────────────────────

/** Marks a notification as email-sent. */
export async function markEmailSent(db: Db, notificationId: string): Promise<void> {
	await notificationRepository.updateWhere(db, eq(notifications.id, notificationId), {
		emailSent: true,
	});
}
