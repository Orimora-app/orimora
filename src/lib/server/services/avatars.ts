import { eq } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import type { DbOrTx as Db } from '#lib/server/db/index.ts';
import { firstRowOrThrow } from '#lib/server/db/index.ts';
import { users } from '#lib/server/db/schema/index.ts';
import { userRepository } from '#lib/server/repositories/userRepository.ts';
import { getStorage } from './storage';
import { validateImageUpload } from './image-upload';
import { assertCanUpload, recordUpload, forgetUpload } from './storage-quota';

const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const ALLOWED_AVATAR_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const AVATAR_EXT_TO_MIME: Record<string, string> = {
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.png': 'image/png',
	'.webp': 'image/webp',
	'.gif': 'image/gif',
};

export interface SetUserAvatarInput {
	db: Db;
	userId: string;
	/** Team for quota billing, or null for a team-less user (quota skipped). */
	teamId: string | null;
	bytes: Buffer;
	declaredMime?: string;
	originalName: string;
}

export interface SetUserAvatarResult {
	avatarUrl: string;
	/** True when this upload crossed the per-user soft-limit for the first time. */
	quotaNoticeIssued: boolean;
}

/** Storage key for an avatar URL (`/avatars/x` → `avatars/x`). */
function keyFromAvatarUrl(url: string): string {
	return url.replace(/^\//, '');
}

/**
 * Validates, quota-checks, stores, and records a user avatar, replacing any
 * existing one (old file + quota slot released). Throws `ImageUploadError`
 * (client-correctable) or `QuotaExceededError` from `assertCanUpload`.
 *
 * F-03-021: team-less users skip the quota check and the `storage_objects` row
 * (no team to bill); the avatar still lands in the shared avatars area.
 */
export async function setUserAvatar(input: SetUserAvatarInput): Promise<SetUserAvatarResult> {
	const { db, userId, teamId, bytes, declaredMime, originalName } = input;

	const { mimeType, ext } = await validateImageUpload(
		bytes,
		declaredMime,
		originalName,
		{
			maxBytes: MAX_AVATAR_BYTES,
			allowedMime: ALLOWED_AVATAR_MIME,
			extToMime: AVATAR_EXT_TO_MIME,
			kind: 'Avatar',
		},
		{ userId }
	);

	let quotaNoticeIssued = false;
	if (teamId) {
		const r = await assertCanUpload(db, { teamId, userId, incomingBytes: bytes.length });
		quotaNoticeIssued = r.noticeIssued;
	}

	const storage = getStorage();
	const filename = `${randomBytes(16).toString('hex')}${ext}`;
	const key = `avatars/${filename}`;
	await storage.put(key, bytes, { contentType: mimeType });
	const newUrl = `/avatars/${filename}`;

	// Remove the previous avatar file + quota slot so the replaced bytes drop
	// out of the team total immediately.
	const [current] = await db
		.select({ avatarUrl: users.avatarUrl })
		.from(users)
		.where(eq(users.id, userId));
	if (current?.avatarUrl) {
		await storage.delete(keyFromAvatarUrl(current.avatarUrl));
		await forgetUpload(db, current.avatarUrl);
	}

	let avatarStorageObjectId: string | null = null;
	if (teamId) {
		const so = await recordUpload(db, {
			teamId,
			ownerUserId: userId,
			kind: 'avatar',
			urlPath: newUrl,
			sizeBytes: bytes.length,
		});
		avatarStorageObjectId = so.id;
	}

	// `returning` confirms the row exists (throws otherwise); `newUrl` is the
	// value we just wrote, so return it directly (non-null).
	firstRowOrThrow(
		await userRepository
			.update(db, { id: userId }, { avatarUrl: newUrl, avatarStorageObjectId })
			.returning({ id: users.id }),
		'setUserAvatar'
	);

	return { avatarUrl: newUrl, quotaNoticeIssued };
}

/** Removes the user's avatar (file + quota slot + DB columns). Idempotent. */
export async function removeUserAvatar(db: Db, userId: string): Promise<void> {
	const [current] = await db
		.select({ avatarUrl: users.avatarUrl })
		.from(users)
		.where(eq(users.id, userId));
	if (current?.avatarUrl) {
		await getStorage().delete(keyFromAvatarUrl(current.avatarUrl));
		await forgetUpload(db, current.avatarUrl);
	}
	await userRepository.update(
		db,
		{ id: userId },
		{ avatarUrl: null, avatarStorageObjectId: null }
	);
}
