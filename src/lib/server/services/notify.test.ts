import { describe, it, expect, beforeAll } from 'vitest';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';
import { users } from '$lib/server/db/schema';
import { notifyTeamExcept, notifyMany } from './notify';
import { listNotifications, updatePreferences } from './notifications';

describe('notifyTeamExcept (integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let adminId: string;
	let memberId: string;

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('notifyt-' + Date.now(), db);
		teamId = team.id;
		adminId = user.id;
		const m = takeFirst(
			await db
				.insert(users)
				.values({
					email: `member-${Date.now()}@example.com`,
					name: 'Member',
					teamId,
					role: 'member',
				})
				.returning(),
			'notify:member'
		);
		memberId = m.id;
	});

	it('notifies teammates but not the actor', async () => {
		const db = getDb();
		const documentTitle = `notify-exclude-${Date.now()}`;
		await notifyTeamExcept(db, teamId, adminId, {
			template: { type: 'document_updated', actorLabel: 'Admin', documentTitle },
			url: '/doc/test-id',
		});
		// Body is rendered server-side from the template; we assert against
		// the unique documentTitle slug we put into the template so the
		// match is independent of the exact localised wording.
		const memberItems = await listNotifications(db, memberId, teamId);
		expect(memberItems.some((n) => n.body.includes(documentTitle))).toBe(true);
		const adminItems = await listNotifications(db, adminId, teamId);
		expect(adminItems.some((n) => n.body.includes(documentTitle))).toBe(false);
	});

	it('bulk path (F-21-010): inserts for eligible recipients, suppresses muted/disabled', async () => {
		const db = getDb();

		// Three fresh recipients → forces the bulk path (>1).
		const mk = async (suffix: string) =>
			takeFirst(
				await db
					.insert(users)
					.values({
						email: `bulk-${suffix}-${Date.now()}@example.com`,
						name: `Bulk ${suffix}`,
						teamId,
						role: 'member',
					})
					.returning(),
				'notify:bulk'
			).id;

		const aId = await mk('a'); // default prefs → notified
		const bId = await mk('b'); // in-app disabled → suppressed
		const cId = await mk('c'); // type muted → suppressed

		await updatePreferences(db, bId, { inApp: false });
		await updatePreferences(db, cId, { mutedTypes: ['document_updated'] });

		const documentTitle = `bulk-notify-${Date.now()}`;
		await notifyMany(db, [aId, bId, cId], {
			teamId,
			template: { type: 'document_updated', actorLabel: 'Admin', documentTitle },
			entityId: '00000000-0000-4000-8000-0000000000aa',
			entityType: 'document',
			actorId: adminId,
			url: '/doc/doc-x',
		});

		const has = async (uid: string) =>
			(await listNotifications(db, uid, teamId)).some((n) => n.body.includes(documentTitle));
		expect(await has(aId)).toBe(true); // eligible
		expect(await has(bId)).toBe(false); // in-app disabled
		expect(await has(cId)).toBe(false); // muted
	});
});
