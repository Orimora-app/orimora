import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';
import { users } from '#lib/server/db/schema/index.ts';

/**
 * F-21-009 — per-channel decoupling. Each notification channel (in-app bell,
 * web-push, email) is now gated on its own preference. Turning OFF one channel
 * must NOT suppress the others; muting a type still silences everything.
 *
 * The in-app row is DB-observable; push and email are side-effects we mock:
 *  - web-push: spy on sendPush(), and force isWebPushConfigured() → true.
 *  - email:    spy on queueEmail() (the BullMQ enqueue).
 */
vi.mock('#lib/server/queues/index.ts', () => ({
	queueEmail: vi.fn().mockResolvedValue(undefined),
	queueWebhookDelivery: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('./web-push', () => ({
	sendPush: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('#lib/server/config.ts', async (importActual) => {
	const actual = await importActual<typeof import('#lib/server/config.ts')>();
	return { ...actual, isWebPushConfigured: () => true };
});

import { notify, notifyMany } from './notify';
import { updatePreferences, listNotifications } from './notifications';
import { queueEmail } from '#lib/server/queues/index.ts';
import { sendPush } from './web-push';

const TEMPLATE = {
	type: 'document_updated' as const,
	actorLabel: 'Admin',
	documentTitle: 'Decoupling doc',
};

describe('notify() channel decoupling (F-21-009)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let actorId: string;

	beforeAll(async () => {
		const { team, user } = await seedTestTeam('notif-chan-' + Date.now(), getDb());
		teamId = team.id;
		actorId = user.id;
	});

	beforeEach(() => {
		vi.mocked(sendPush).mockClear();
		vi.mocked(queueEmail).mockClear();
	});

	/** Fresh recipient so its preference row starts from clean defaults. */
	async function freshUser(tag: string): Promise<string> {
		const db = getDb();
		return takeFirst(
			await db
				.insert(users)
				.values({
					email: `chan-${tag}-${Date.now()}@example.com`,
					name: `Chan ${tag}`,
					teamId,
					role: 'member',
				})
				.returning(),
			'chan:user'
		).id;
	}

	const hasInAppRow = async (uid: string) =>
		(await listNotifications(getDb(), uid, teamId)).some((n) =>
			n.body.includes(TEMPLATE.documentTitle)
		);

	it('fires web-push even when in-app is disabled', async () => {
		const db = getDb();
		const uid = await freshUser('a');
		await updatePreferences(db, uid, { inApp: false, email: false, webPush: true });

		await notify(db, { userId: uid, teamId, template: TEMPLATE, actorId });

		expect(await hasInAppRow(uid)).toBe(false); // in-app off → no row
		expect(sendPush).toHaveBeenCalledTimes(1); // …but push still fires
		const call = vi.mocked(sendPush).mock.calls[0]!;
		expect(call[1]).toBe(uid);
		// No persisted row → push carries no notificationId.
		expect((call[2] as { notificationId?: string }).notificationId).toBeUndefined();
		expect(queueEmail).not.toHaveBeenCalled(); // email off
	});

	it('suppresses web-push when the web-push pref is off, keeps the in-app row', async () => {
		const db = getDb();
		const uid = await freshUser('b');
		await updatePreferences(db, uid, { inApp: true, webPush: false });

		await notify(db, { userId: uid, teamId, template: TEMPLATE, actorId });

		expect(await hasInAppRow(uid)).toBe(true); // in-app on → row exists
		expect(sendPush).not.toHaveBeenCalled(); // web-push off → no push
	});

	it('queues email even when in-app is disabled', async () => {
		const db = getDb();
		const uid = await freshUser('c');
		await updatePreferences(db, uid, { inApp: false, email: true, webPush: false });

		await notify(db, { userId: uid, teamId, template: TEMPLATE, actorId });

		expect(await hasInAppRow(uid)).toBe(false); // in-app off → no row
		expect(queueEmail).toHaveBeenCalledTimes(1); // …but email still queued
		expect(sendPush).not.toHaveBeenCalled();
	});

	it('muting a type silences every channel', async () => {
		const db = getDb();
		const uid = await freshUser('d');
		await updatePreferences(db, uid, { mutedTypes: ['document_updated'] });

		await notify(db, { userId: uid, teamId, template: TEMPLATE, actorId });

		expect(await hasInAppRow(uid)).toBe(false);
		expect(sendPush).not.toHaveBeenCalled();
		expect(queueEmail).not.toHaveBeenCalled();
	});

	it('bulk path: web-push fires for an in-app-disabled recipient', async () => {
		const db = getDb();
		const pushOnly = await freshUser('e'); // in-app off, push explicitly on
		const normal = await freshUser('f'); // defaults: in-app on, push OFF (N-1)
		await updatePreferences(db, pushOnly, { inApp: false, email: false, webPush: true });

		await notifyMany(db, [pushOnly, normal], { teamId, template: TEMPLATE, actorId });

		expect(await hasInAppRow(pushOnly)).toBe(false); // no row for the push-only user
		expect(await hasInAppRow(normal)).toBe(true); // in-app row for the normal user (default)
		// N-1: web-push is opt-in → only the user who explicitly enabled it is pushed.
		const pushedUserIds = vi.mocked(sendPush).mock.calls.map((c) => c[1]);
		expect(pushedUserIds).toContain(pushOnly);
		expect(pushedUserIds).not.toContain(normal);
	});
});
