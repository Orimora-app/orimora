import { vi, describe, it, expect, beforeAll } from 'vitest';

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
import { setTeamLogo, removeTeamLogo } from './team-logos';
import { getTeamPreferences } from './teams';
import { useTestTransaction, seedTestTeam } from '../../../tests/helpers/db';
import { teams } from '#lib/server/db/schema/index.ts';

const PNG_1x1 = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
	'base64'
);
const keyOf = (url: string) => url.replace(/^\//, '');

describe('team-logos service', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeAll(async () => {
		const { team, user } = await seedTestTeam('logo-' + Date.now(), getDb());
		teamId = team.id;
		userId = user.id;
	});

	it('stores a PNG logo and sets the team preference', async () => {
		const db = getDb();
		const r = await setTeamLogo({
			db,
			teamId,
			userId,
			bytes: PNG_1x1,
			declaredMime: 'image/png',
			originalName: 'l.png',
		});
		expect(r.logoUrl).toMatch(/^\/logos\/[0-9a-f]{32}\.png$/);
		expect(mockStore.has(keyOf(r.logoUrl))).toBe(true);

		const [t] = await db
			.select({ preferences: teams.preferences })
			.from(teams)
			.where(eq(teams.id, teamId));
		expect(getTeamPreferences(t?.preferences).logoUrl).toBe(r.logoUrl);
	});

	it('sanitises a malicious SVG before storing (strips <script>)', async () => {
		const db = getDb();
		const evil =
			'<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><script>alert(1)</script><rect width="2" height="2" fill="red"/></svg>';
		const r = await setTeamLogo({
			db,
			teamId,
			userId,
			bytes: Buffer.from(evil),
			declaredMime: 'image/svg+xml',
			originalName: 'logo.svg',
		});
		const stored = mockStore.get(keyOf(r.logoUrl))?.toString('utf-8') ?? '';
		expect(stored).not.toContain('<script');
		expect(stored.toLowerCase()).toContain('<svg');
	});

	it('replaces the previous logo and removes the old file from storage', async () => {
		const db = getDb();
		const first = await setTeamLogo({
			db,
			teamId,
			userId,
			bytes: PNG_1x1,
			declaredMime: 'image/png',
			originalName: 'a.png',
		});
		const second = await setTeamLogo({
			db,
			teamId,
			userId,
			bytes: PNG_1x1,
			declaredMime: 'image/png',
			originalName: 'b.png',
		});
		expect(second.logoUrl).not.toBe(first.logoUrl);
		expect(mockStore.has(keyOf(first.logoUrl))).toBe(false);
	});

	it('removeTeamLogo clears the preference and deletes the file', async () => {
		const db = getDb();
		const set = await setTeamLogo({
			db,
			teamId,
			userId,
			bytes: PNG_1x1,
			declaredMime: 'image/png',
			originalName: 'c.png',
		});
		await removeTeamLogo(db, teamId);
		expect(mockStore.has(keyOf(set.logoUrl))).toBe(false);

		const [t] = await db
			.select({ preferences: teams.preferences })
			.from(teams)
			.where(eq(teams.id, teamId));
		expect(getTeamPreferences(t?.preferences).logoUrl).toBeFalsy();
	});
});
