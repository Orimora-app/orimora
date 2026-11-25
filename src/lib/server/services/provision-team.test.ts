import { describe, it, expect } from 'vitest';
import { eq } from 'drizzle-orm';
import { provisionTeamForOwner } from './provision-team';
import { users, teams } from '#lib/server/db/schema/index.ts';
import { useTestTransaction } from '../../../tests/helpers/db';

/**
 * Characterization tests for the onboarding team-provisioning use-case extracted
 * out of the route. Pins the happy path (team created, owner is system admin)
 * and slug disambiguation before/while the route delegates to it.
 */
describe('provisionTeamForOwner (onboarding use-case, transactional)', () => {
	const { getDb } = useTestTransaction();

	async function seedTeamlessUser(): Promise<string> {
		const db = getDb();
		const [u] = await db
			.insert(users)
			.values({
				email: `owner-${Date.now()}-${Math.round(performance.now())}@example.com`,
				name: 'Owner',
			})
			.returning({ id: users.id });
		return u!.id;
	}

	it('creates a team and attaches the owner as system admin', async () => {
		const db = getDb();
		const ownerId = await seedTeamlessUser();

		const res = await provisionTeamForOwner(db, { ownerId, teamName: 'Acme Inc' });

		expect(res.teamId).toBeTruthy();
		expect(res.ownerEmail).toContain('@');

		const [u] = await db
			.select({ teamId: users.teamId, isSystemAdmin: users.isSystemAdmin })
			.from(users)
			.where(eq(users.id, ownerId))
			.limit(1);
		expect(u?.teamId).toBe(res.teamId);
		expect(u?.isSystemAdmin).toBe(true);

		const [t] = await db
			.select({ name: teams.name, slug: teams.slug })
			.from(teams)
			.where(eq(teams.id, res.teamId))
			.limit(1);
		expect(t?.name).toBe('Acme Inc');
		expect(t?.slug).toBe('acme-inc');
	});

	it('disambiguates the slug when the base is already taken', async () => {
		const db = getDb();
		await db.insert(teams).values({ name: 'Dup Co', slug: 'dup-co' });
		const ownerId = await seedTeamlessUser();

		const res = await provisionTeamForOwner(db, { ownerId, teamName: 'Dup Co' });

		const [t] = await db
			.select({ slug: teams.slug })
			.from(teams)
			.where(eq(teams.id, res.teamId))
			.limit(1);
		expect(t?.slug).toBe('dup-co-1');
	});
});
