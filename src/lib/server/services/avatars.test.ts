import { vi, describe, it, expect, beforeAll } from 'vitest';

// In-memory storage backend so the service can be exercised without touching the
// real uploads directory.
const { mockStore } = vi.hoisted(() => ({ mockStore: new Map<string, Buffer>() }));
vi.mock('#lib/server/services/storage/index.ts', () => ({
	getStorage: () => ({
		put: async (key: string, bytes: Buffer) => {
			mockStore.set(key, bytes);
		},
		delete: async (key: string) => {
			mockStore.delete(key);
		},
		exists: async (key: string) => mockStore.has(key),
		publicUrl: (key: string) => `/uploads/${key}`,
	}),
}));

import { eq } from 'drizzle-orm';
import { setUserAvatar, removeUserAvatar } from './avatars';
import { useTestTransaction, seedTestTeam } from '../../../tests/helpers/db';
import { users } from '#lib/server/db/schema/index.ts';

const PNG_1x1 = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
	'base64'
);
const keyOf = (url: string) => url.replace(/^\//, '');

describe('avatars service', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeAll(async () => {
		const { team, user } = await seedTestTeam('avatar-' + Date.now(), getDb());
		teamId = team.id;
		userId = user.id;
	});

	it('stores an avatar, sets the URL, and writes the storage object', async () => {
		const db = getDb();
		const r = await setUserAvatar({
			db,
			userId,
			teamId,
			bytes: PNG_1x1,
			declaredMime: 'image/png',
			originalName: 'me.png',
		});
		expect(r.avatarUrl).toMatch(/^\/avatars\/[0-9a-f]{32}\.png$/);
		expect(mockStore.has(keyOf(r.avatarUrl))).toBe(true);

		const [u] = await db
			.select({ avatarUrl: users.avatarUrl })
			.from(users)
			.where(eq(users.id, userId));
		expect(u?.avatarUrl).toBe(r.avatarUrl);
	});

	it('replaces the previous avatar and removes the old file from storage', async () => {
		const db = getDb();
		const first = await setUserAvatar({
			db,
			userId,
			teamId,
			bytes: PNG_1x1,
			declaredMime: 'image/png',
			originalName: 'a.png',
		});
		const second = await setUserAvatar({
			db,
			userId,
			teamId,
			bytes: PNG_1x1,
			declaredMime: 'image/png',
			originalName: 'b.png',
		});
		expect(second.avatarUrl).not.toBe(first.avatarUrl);
		expect(mockStore.has(keyOf(first.avatarUrl))).toBe(false);
		expect(mockStore.has(keyOf(second.avatarUrl))).toBe(true);
	});

	it('removeUserAvatar clears the URL and deletes the file', async () => {
		const db = getDb();
		const set = await setUserAvatar({
			db,
			userId,
			teamId,
			bytes: PNG_1x1,
			declaredMime: 'image/png',
			originalName: 'c.png',
		});
		await removeUserAvatar(db, userId);
		expect(mockStore.has(keyOf(set.avatarUrl))).toBe(false);

		const [u] = await db
			.select({ avatarUrl: users.avatarUrl })
			.from(users)
			.where(eq(users.id, userId));
		expect(u?.avatarUrl).toBeNull();
	});

	it('rejects a non-image with a 415 ImageUploadError (nothing stored)', async () => {
		const db = getDb();
		const before = mockStore.size;
		await expect(
			setUserAvatar({
				db,
				userId,
				teamId,
				bytes: Buffer.from('definitely not a png'),
				declaredMime: 'image/png',
				originalName: 'x.png',
			})
		).rejects.toMatchObject({ httpStatus: 415 });
		expect(mockStore.size).toBe(before);
	});
});
