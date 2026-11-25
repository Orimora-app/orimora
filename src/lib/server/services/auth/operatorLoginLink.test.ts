import { beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction } from '../../../../tests/helpers/db';
import { auditEvents, users } from '#lib/server/db/schema/index.ts';
import type { User } from '#lib/server/db/schema/index.ts';
import { recordOperatorLinkUse } from './operatorLoginLink';

describe('operatorLoginLink — recordOperatorLinkUse (Integration)', () => {
	const { getDb } = useTestTransaction();
	let user: User;
	let teamId: string;

	beforeAll(async () => {
		const seeded = await seedTestTeam('operator-link-' + Date.now(), getDb());
		user = seeded.user;
		teamId = seeded.team.id;
	});

	it('should write a warning-level audit entry and raise the notice for the user', async () => {
		await recordOperatorLinkUse(getDb(), { userId: user.id, ipAddress: '10.0.0.9' });

		const entries = await getDb()
			.select()
			.from(auditEvents)
			.where(
				and(
					eq(auditEvents.teamId, teamId),
					eq(auditEvents.action, 'auth.operator_link_used')
				)
			);
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({
			actorId: user.id,
			resourceType: 'user',
			resourceId: user.id,
			severity: 'warning',
			ipAddress: '10.0.0.9',
		});
		const [row] = await getDb()
			.select({ preferences: users.preferences })
			.from(users)
			.where(eq(users.id, user.id));
		expect(row?.preferences).toMatchObject({ operatorLoginNotice: true });
	});

	it('should do nothing, and not fail, for an account without a team or an unknown id', async () => {
		await getDb().update(users).set({ teamId: null }).where(eq(users.id, user.id));
		const before = await getDb()
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.teamId, teamId));

		await recordOperatorLinkUse(getDb(), { userId: user.id });
		await recordOperatorLinkUse(getDb(), { userId: '00000000-0000-4000-8000-000000000000' });

		const after = await getDb()
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.teamId, teamId));
		expect(after).toHaveLength(before.length);
	});
});
