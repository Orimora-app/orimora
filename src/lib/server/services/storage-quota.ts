import { and, eq, sql } from 'drizzle-orm';
import { storageObjects, users, teams } from '#lib/server/db/schema/index.ts';
import { firstRowOrThrow } from '#lib/server/db/index.ts';
import { config } from '#lib/server/config.ts';
import { DomainError } from '#lib/server/errors.ts';
import { userRepository } from '#lib/server/repositories/userRepository.ts';
import { teamRepository } from '#lib/server/repositories/teamRepository.ts';
import type { DbOrTx as Db } from '#lib/server/db/index.ts';
import type { StorageObjectKind } from '#lib/server/db/schema/storage-objects.ts';

/**
 * F-03-021: per-team / per-user storage quota service.
 *
 * Three responsibilities:
 *   1. Aggregate current byte usage per team and per user (read).
 *   2. Decide whether a proposed upload is allowed under the quota rules
 *      (`assertCanUpload`).
 *   3. Record successful uploads as `storage_objects` rows (`recordUpload`)
 *      so the next aggregation includes them.
 *
 * Two layers of enforcement, with intentionally different semantics:
 *
 *   • **Team hard limit** (`teams.storage_quota_bytes` or
 *     `config.storage.defaultTeamQuotaBytes`). Plain hard wall — any
 *     upload that would push the team total past this value is rejected
 *     with `QuotaExceededError({ scope: 'team', state: 'block' })`. No
 *     bypass, no warning grace. The team admin must raise the quota (or
 *     a member must delete files) before the upload can proceed.
 *
 *   • **User soft limit** (`users.storage_soft_limit_bytes`). Operates on
 *     a notice-then-block protocol so a user is never blocked silently.
 *     Sequence per user when a soft limit is set:
 *       (a) Upload would push user total > soft limit AND
 *           `storage_notice_acknowledged_at IS NULL`
 *           → ALLOW upload, set `storage_notice_acknowledged_at = NOW()`.
 *           Returns `{ noticeIssued: true }` so the route can surface a
 *           one-shot "You have exceeded your limit" banner.
 *       (b) Upload would push user total > soft limit AND
 *           `storage_notice_acknowledged_at IS NOT NULL`
 *           → REJECT with `QuotaExceededError({ scope: 'user', state: 'block' })`.
 *       (c) User total dropping back below the soft limit does NOT
 *           auto-clear `storage_notice_acknowledged_at`. The admin must
 *           reset it via the soft-limit editor (or it gets cleared by
 *           the soft-limit-change flow in `setUserSoftLimit`). This is
 *           deliberate — we don't want users to game the rule by
 *           deleting-then-re-uploading to "earn" another grace round.
 *
 * The aggregation lives in SQL (`SUM(size_bytes)`) so it stays cheap and
 * correct even when an upload happens concurrently with a quota read —
 * `assertCanUpload` re-aggregates inside the same call instead of
 * trusting a stale snapshot from the API layer.
 */

/**
 * Thrown by `assertCanUpload` when an upload exceeds either the team
 * hard limit or the user soft limit (in `block` state). Routes catch
 * this and translate to HTTP 413 with a structured payload so the
 * frontend can show a specific banner per scope.
 */
export class QuotaExceededError extends DomainError {
	constructor(
		public readonly scope: 'team' | 'user',
		public readonly status: {
			usedBytes: number;
			quotaBytes: number;
			incomingBytes: number;
			/** Human-readable hint, e.g. "Please delete an image in the workspace." */
			hint: string;
		}
	) {
		super(`Storage quota exceeded (${scope})`);
	}
}

export type QuotaState = 'ok' | 'warn' | 'over';

export interface TeamStorageStatus {
	usedBytes: number;
	quotaBytes: number;
	isCustomQuota: boolean;
	percent: number;
	state: QuotaState;
	/** Per-kind breakdown for the admin UI ("Attachments / Avatars / Logo"). */
	byKind: Record<StorageObjectKind, number>;
}

export interface UserStorageStatus {
	usedBytes: number;
	/** NULL when the user has no individual soft limit (inherits team quota). */
	softLimitBytes: number | null;
	percent: number | null;
	state: QuotaState;
	/** True when the user has been notified of a current breach. */
	noticeAcknowledged: boolean;
}

export interface AssertCanUploadResult {
	/** Set when this call crossed the soft-limit threshold for the first time. */
	noticeIssued: boolean;
}

/**
 * Reads the effective team quota with the env default as fallback.
 * Returned shape always includes `isCustomQuota` so the UI can render
 * "Standard (5 GB)" vs. "Eigene Quota: 12 GB" without a second query.
 */
export async function getTeamStorageStatus(db: Db, teamId: string): Promise<TeamStorageStatus> {
	const [teamRow] = await db
		.select({ quota: teams.storageQuotaBytes })
		.from(teams)
		.where(eq(teams.id, teamId))
		.limit(1);

	const quotaBytes = teamRow?.quota ?? config.storage.defaultTeamQuotaBytes;
	const isCustomQuota = teamRow?.quota != null;

	const aggRows = await db
		.select({
			kind: storageObjects.kind,
			total: sql<number>`COALESCE(SUM(${storageObjects.sizeBytes}), 0)`.mapWith(Number),
		})
		.from(storageObjects)
		.where(eq(storageObjects.teamId, teamId))
		.groupBy(storageObjects.kind);

	const byKind: Record<StorageObjectKind, number> = {
		attachment: 0,
		avatar: 0,
		team_logo: 0,
	};
	for (const row of aggRows) byKind[row.kind] = row.total;

	const usedBytes = byKind.attachment + byKind.avatar + byKind.team_logo;
	const percent = quotaBytes === 0 ? 100 : Math.round((usedBytes / quotaBytes) * 100);

	return {
		usedBytes,
		quotaBytes,
		isCustomQuota,
		percent,
		state: percentToState(percent),
		byKind,
	};
}

/**
 * Reads the per-user soft-limit status. Returns `softLimitBytes = null`
 * when the user has no individual cap — the caller can fall back to the
 * team status for display purposes.
 *
 * Note: this is scoped via `owner_user_id`, so files uploaded by users
 * who are later deleted (SET NULL) drop out of every user-total. That
 * matches the billing intent (a deleted user can't be "over their
 * limit") and the storage_objects row stays on the team total.
 */
export async function getUserStorageStatus(db: Db, userId: string): Promise<UserStorageStatus> {
	const [userRow] = await db
		.select({
			softLimit: users.storageSoftLimitBytes,
			noticedAt: users.storageNoticeAcknowledgedAt,
		})
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);

	const softLimitBytes = userRow?.softLimit ?? null;
	const noticeAcknowledged = userRow?.noticedAt != null;

	const [aggRow] = await db
		.select({
			total: sql<number>`COALESCE(SUM(${storageObjects.sizeBytes}), 0)`.mapWith(Number),
		})
		.from(storageObjects)
		.where(eq(storageObjects.ownerUserId, userId));

	const usedBytes = aggRow?.total ?? 0;
	const percent =
		softLimitBytes == null || softLimitBytes === 0
			? null
			: Math.round((usedBytes / softLimitBytes) * 100);
	const state: QuotaState = percent == null ? 'ok' : percentToState(percent);

	return { usedBytes, softLimitBytes, percent, state, noticeAcknowledged };
}

/**
 * Pre-write check called by every upload route before any disk I/O.
 * Throws `QuotaExceededError` for hard blocks; returns
 * `{ noticeIssued: true }` when it crossed the soft-limit threshold for
 * the first time (route surfaces a banner). Returns
 * `{ noticeIssued: false }` for the normal path.
 *
 * The order is intentional:
 *   1. Team hard limit FIRST — a team-quota violation is non-negotiable
 *      and shouldn't be masked behind a user-soft-limit message.
 *   2. User soft limit SECOND — only checked when the team accepts the
 *      bytes. The notice-then-block transition writes back to
 *      `users.storage_notice_acknowledged_at` so the next call has the
 *      updated state.
 *
 * The function deliberately does NOT atomically reserve quota; it is
 * possible (but rare) for two concurrent uploads in the same team to
 * both pass the check and together push the team a small amount above
 * the limit. We accept this race because:
 *   - the burst window is small (one HTTP request),
 *   - the bytes already on disk are bounded by per-file `MAX_SIZE_BYTES`
 *     (10 MB for attachments, 2 MB for avatars / logos), and
 *   - locking `teams.storage_quota_bytes` per upload would serialise the
 *     hottest write path in the whole app.
 */
export async function assertCanUpload(
	db: Db,
	args: {
		teamId: string;
		userId: string;
		incomingBytes: number;
	}
): Promise<AssertCanUploadResult> {
	const { teamId, userId, incomingBytes } = args;

	const teamStatus = await getTeamStorageStatus(db, teamId);
	if (teamStatus.usedBytes + incomingBytes > teamStatus.quotaBytes) {
		throw new QuotaExceededError('team', {
			usedBytes: teamStatus.usedBytes,
			quotaBytes: teamStatus.quotaBytes,
			incomingBytes,
			hint: 'Workspace storage is full. Please delete files or increase the quota.',
		});
	}

	const userStatus = await getUserStorageStatus(db, userId);
	if (userStatus.softLimitBytes != null) {
		const wouldExceed = userStatus.usedBytes + incomingBytes > userStatus.softLimitBytes;
		if (wouldExceed && userStatus.noticeAcknowledged) {
			throw new QuotaExceededError('user', {
				usedBytes: userStatus.usedBytes,
				quotaBytes: userStatus.softLimitBytes,
				incomingBytes,
				hint: 'Your personal storage limit has been reached. Please delete older uploads.',
			});
		}
		if (wouldExceed && !userStatus.noticeAcknowledged) {
			await userRepository.update(
				db,
				{ id: userId },
				{ storageNoticeAcknowledgedAt: new Date() }
			);
			return { noticeIssued: true };
		}
	}

	return { noticeIssued: false };
}

/**
 * Inserts a `storage_objects` row for a freshly written file. Called by
 * every upload route AFTER the file is on disk and AFTER the legacy
 * URL column (`attachments.url`, `users.avatar_url`, ...) is updated.
 * Returns the inserted row so the caller can wire its `id` into the
 * back-reference column (`users.avatar_storage_object_id` etc.) in the
 * same transaction.
 *
 * Idempotency: the `url_path` UNIQUE constraint means a re-tried insert
 * with the same path fails loudly instead of silently double-counting.
 * Routes should generate a fresh random filename per upload so this is
 * a write-once invariant in practice.
 */
export async function recordUpload(
	db: Db,
	args: {
		teamId: string;
		ownerUserId: string | null;
		kind: StorageObjectKind;
		urlPath: string;
		sizeBytes: number;
	}
) {
	return firstRowOrThrow(
		await db.insert(storageObjects).values(args).returning(),
		'storage-quota.recordUpload'
	);
}

/**
 * Removes a `storage_objects` row by URL path — called when the FS file
 * is unlinked (avatar replacement, logo replacement, attachment delete).
 * Tolerant of missing rows so deletes stay idempotent even when the
 * backfill hasn't created a row for a legacy file yet.
 */
export async function forgetUpload(db: Db, urlPath: string): Promise<void> {
	await db.delete(storageObjects).where(eq(storageObjects.urlPath, urlPath));
}

/**
 * Admin write helper for the soft-limit editor. Clears
 * `storage_notice_acknowledged_at` when the limit is raised or set to
 * NULL so the user gets a fresh grace round under the new ceiling.
 * Lowering the limit (or keeping it the same) keeps the existing
 * acknowledgement to avoid resetting users who are already over.
 */
export async function setUserSoftLimit(
	db: Db,
	args: {
		userId: string;
		// A3-L-11: the admin's team — both read and write are scoped to it so an
		// admin cannot mutate a user in ANOTHER tenant by passing a foreign id.
		teamId: string;
		newSoftLimitBytes: number | null;
	}
): Promise<void> {
	const { userId, teamId, newSoftLimitBytes } = args;
	const scope = and(eq(users.id, userId), eq(users.teamId, teamId));
	const [current] = await db
		.select({ current: users.storageSoftLimitBytes })
		.from(users)
		.where(scope)
		.limit(1);

	const raisedOrCleared =
		newSoftLimitBytes == null ||
		(current?.current != null && newSoftLimitBytes > current.current);

	await userRepository.update(
		db,
		{ id: userId, teamId },
		{
			storageSoftLimitBytes: newSoftLimitBytes,
			storageNoticeAcknowledgedAt: raisedOrCleared ? null : undefined,
		}
	);
}

/**
 * Admin write helper for the team-quota editor. Pure setter — no quota
 * cascade side-effects (a user already over the new lower quota is NOT
 * auto-purged, the next upload simply gets rejected with 413). NULL
 * restores the platform default.
 */
export async function setTeamQuota(
	db: Db,
	args: {
		teamId: string;
		newQuotaBytes: number | null;
	}
): Promise<void> {
	await teamRepository.update(db, args.teamId, { storageQuotaBytes: args.newQuotaBytes });
}

/**
 * Manual notice reset for the admin UI (e.g. after raising soft limit).
 * A3-L-11: scoped to the admin's team — no cross-tenant reset.
 */
export async function resetUserNotice(db: Db, userId: string, teamId: string): Promise<void> {
	await userRepository.update(db, { id: userId, teamId }, { storageNoticeAcknowledgedAt: null });
}

function percentToState(percent: number): QuotaState {
	if (percent >= 100) return 'over';
	if (percent >= config.storage.warnPercent) return 'warn';
	return 'ok';
}

/** Helper for tests / display: 1500 → '1.5 KB', 1500000 → '1.4 MB' etc. */
export function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	const units = ['KB', 'MB', 'GB', 'TB'];
	let v = bytes / 1024;
	let i = 0;
	while (v >= 1024 && i < units.length - 1) {
		v /= 1024;
		i++;
	}
	return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}
