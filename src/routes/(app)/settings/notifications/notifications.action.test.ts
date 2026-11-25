import { describe, it, expect, beforeAll } from 'vitest';
import { actions } from './+page.server';
import { getResolvedPreferences } from '#lib/server/services/notifications.ts';
import { seedTestTeam, useTestTransaction } from '../../../../tests/helpers/db';
import type { DbOrTx } from '#lib/server/db/index.ts';

/**
 * Pins the matrix form-contract the action relies on (phase 3): checkbox-only,
 * `ch:<type>:<channel>=true` present → on, absent → off. The saved state must be
 * exactly what the user sees (no hidden-default leakage), and the resolved matrix
 * is the same thing the send path gates on (N-2).
 */
type ActionEvent = Parameters<NonNullable<typeof actions.default>>[0];

function makeEvent(db: DbOrTx, userId: string, teamId: string, fd: FormData): ActionEvent {
	return {
		request: { formData: async () => fd },
		locals: { db, user: { id: userId, teamId } },
	} as unknown as ActionEvent;
}

describe('notifications save action (integration, matrix)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeAll(async () => {
		const { team, user } = await seedTestTeam(`notif-action-${Date.now()}`, getDb());
		teamId = team.id;
		userId = user.id;
	});

	it('persists each (type, channel) cell exactly as submitted', async () => {
		const db = getDb();
		const fd = new FormData();
		// Opt into email for one event only; keep in-app on for both.
		fd.append('ch:document_mentioned:inApp', 'true');
		fd.append('ch:document_mentioned:email', 'true');
		fd.append('ch:document_updated:inApp', 'true');
		// document_updated:email omitted → off

		const result = await actions.default!(makeEvent(db, userId, teamId, fd));
		expect(result).toEqual({ success: true });

		const matrix = await getResolvedPreferences(db, userId);
		expect(matrix.document_mentioned.email).toBe(true);
		expect(matrix.document_mentioned.inApp).toBe(true);
		expect(matrix.document_updated.email).toBe(false); // not opted in
		expect(matrix.document_updated.inApp).toBe(true);
	});

	it('treats an absent cell as off (checkbox-only contract)', async () => {
		const db = getDb();
		// Turn document_mentioned fully on, then resubmit with it omitted → off.
		const on = new FormData();
		on.append('ch:document_mentioned:inApp', 'true');
		on.append('ch:document_mentioned:email', 'true');
		await actions.default!(makeEvent(db, userId, teamId, on));

		const off = new FormData();
		off.append('ch:document_updated:inApp', 'true'); // a different field present
		await actions.default!(makeEvent(db, userId, teamId, off));

		const matrix = await getResolvedPreferences(db, userId);
		expect(matrix.document_mentioned.inApp).toBe(false);
		expect(matrix.document_mentioned.email).toBe(false);
	});

	it('refuses an empty POST instead of wiping every channel off', async () => {
		const db = getDb();
		// Seed a known state first.
		const seed = new FormData();
		seed.append('ch:document_mentioned:inApp', 'true');
		await actions.default!(makeEvent(db, userId, teamId, seed));

		// Empty form (no known fields) → guarded no-op, not a silent mute.
		const result = await actions.default!(makeEvent(db, userId, teamId, new FormData()));
		expect(result).toEqual({ error: 'No preferences submitted.' });

		const matrix = await getResolvedPreferences(db, userId);
		expect(matrix.document_mentioned.inApp).toBe(true); // unchanged
	});
});
