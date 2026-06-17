import { describe, it, expect, beforeAll } from 'vitest';
import { actions } from './+page.server';
import { getPreferences } from '$lib/server/services/notifications';
import { seedTestTeam, useTestTransaction } from '../../../../tests/helpers/db';
import type { DbOrTx } from '$lib/server/db';

/**
 * Regression for the "settings reset after saving" bug: the form used a hidden
 * `<input name="inApp" value="false">` BEFORE the checkbox, but `FormData.get()`
 * returns the FIRST value — so the action always read `'false'` and every save
 * forced the channels off. The fix removed the hidden inputs (checkbox-only:
 * absent → false). These tests pin the form-contract the action relies on.
 */
type ActionEvent = Parameters<NonNullable<typeof actions.default>>[0];

function makeEvent(db: DbOrTx, userId: string, teamId: string, fd: FormData): ActionEvent {
	return {
		request: { formData: async () => fd },
		locals: { db, user: { id: userId, teamId } },
	} as unknown as ActionEvent;
}

describe('notifications save action (integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeAll(async () => {
		const { team, user } = await seedTestTeam(`notif-action-${Date.now()}`, getDb());
		teamId = team.id;
		userId = user.id;
	});

	it('persists checked channels as true (the reset-after-save regression)', async () => {
		const db = getDb();
		// Mirrors the browser submitting only checked checkboxes (value="true").
		const fd = new FormData();
		fd.append('inApp', 'true');
		fd.append('webPush', 'true');
		// `email` omitted = unchecked.

		const result = await actions.default!(makeEvent(db, userId, teamId, fd));
		expect(result).toEqual({ success: true });

		const prefs = await getPreferences(db, userId);
		expect(prefs.inApp).toBe(true);
		expect(prefs.webPush).toBe(true);
		expect(prefs.email).toBe(false);
	});

	it('treats an absent channel field as off (checkbox-only contract)', async () => {
		const db = getDb();
		// First turn everything on, then submit an empty form → all off.
		const on = new FormData();
		on.append('inApp', 'true');
		on.append('email', 'true');
		on.append('webPush', 'true');
		await actions.default!(makeEvent(db, userId, teamId, on));

		const off = new FormData();
		await actions.default!(makeEvent(db, userId, teamId, off));

		const prefs = await getPreferences(db, userId);
		expect(prefs.inApp).toBe(false);
		expect(prefs.email).toBe(false);
		expect(prefs.webPush).toBe(false);
	});

	it('persists muted event types from getAll', async () => {
		const db = getDb();
		const fd = new FormData();
		fd.append('inApp', 'true');
		fd.append('mutedTypes', 'document_updated');
		fd.append('mutedTypes', 'member_joined');

		await actions.default!(makeEvent(db, userId, teamId, fd));

		const prefs = await getPreferences(db, userId);
		expect(prefs.mutedTypes).toContain('document_updated');
		expect(prefs.mutedTypes).toContain('member_joined');
		expect(prefs.mutedTypes).not.toContain('document_published');
	});
});
