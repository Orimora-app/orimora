import { vi, describe, it, expect, beforeEach } from 'vitest';

// In-memory storage with controllable mtimes so age-based deletion is testable.
const { mockStore } = vi.hoisted(() => ({
	mockStore: new Map<string, { bytes: Buffer; mtime: number }>(),
}));
vi.mock('./index', () => ({
	storageKeyFromUrl: (url: string) => url.replace(/^\/uploads\//, '').replace(/^\//, ''),
	getStorage: () => ({
		list: async () => [...mockStore.keys()],
		delete: async (k: string) => {
			mockStore.delete(k);
		},
		stat: async (k: string) => {
			const e = mockStore.get(k);
			return e ? { lastModified: new Date(e.mtime), size: e.bytes.length } : null;
		},
		exists: async (k: string) => mockStore.has(k),
		put: async () => {},
		get: async () => Buffer.from(''),
		publicUrl: (k: string) => `/uploads/${k}`,
		presignedGetUrl: async () => null,
	}),
}));

import { reconcileOrphanedStorage } from './reconcile';
import { useTestTransaction, seedTestTeam } from '../../../../tests/helpers/db';
import { attachments } from '#lib/server/db/schema/index.ts';

const NOW = 1_700_000_000_000;
const HOUR = 60 * 60 * 1000;

describe('reconcileOrphanedStorage', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeEach(async () => {
		mockStore.clear();
		const { team, user } = await seedTestTeam('reconcile-' + NOW + Math.random(), getDb());
		teamId = team.id;
		userId = user.id;
	});

	it('deletes only old, unreferenced objects (keeps referenced + recent)', async () => {
		const db = getDb();

		// A referenced attachment — its key must survive.
		const refUrl = `/uploads/attachments/${teamId}/ref.png`;
		await db.insert(attachments).values({
			teamId,
			createdById: userId,
			name: 'ref.png',
			url: refUrl,
			contentType: 'image/png',
			size: 3,
		});

		mockStore.set(`attachments/${teamId}/ref.png`, {
			bytes: Buffer.from('ref'),
			mtime: NOW - 48 * HOUR,
		});
		mockStore.set(`attachments/${teamId}/old-orphan.png`, {
			bytes: Buffer.from('old'),
			mtime: NOW - 48 * HOUR,
		});
		mockStore.set(`attachments/${teamId}/new-orphan.png`, {
			bytes: Buffer.from('new'),
			mtime: NOW - 1 * HOUR,
		});

		const report = await reconcileOrphanedStorage(db, { now: NOW });

		expect(report.deleted).toBe(1);
		expect(report.skippedRecent).toBe(1); // the recent orphan
		expect(mockStore.has(`attachments/${teamId}/ref.png`)).toBe(true);
		expect(mockStore.has(`attachments/${teamId}/old-orphan.png`)).toBe(false);
		expect(mockStore.has(`attachments/${teamId}/new-orphan.png`)).toBe(true);
	});

	it('dryRun reports orphans without deleting', async () => {
		const db = getDb();
		mockStore.set(`attachments/${teamId}/old-orphan.png`, {
			bytes: Buffer.from('old'),
			mtime: NOW - 48 * HOUR,
		});

		const report = await reconcileOrphanedStorage(db, { now: NOW, dryRun: true });
		expect(report.deleted).toBe(1);
		expect(mockStore.has(`attachments/${teamId}/old-orphan.png`)).toBe(true);
	});
});
