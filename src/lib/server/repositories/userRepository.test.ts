import { describe, it, expect } from 'vitest';
import { eq } from 'drizzle-orm';
import { userRepository } from './userRepository';
import { users } from '../db/schema';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';

describe('userRepository (M-4, C1)', () => {
	const { getDb } = useTestTransaction();

	it('normalizes on create and finds case/space-insensitively', async () => {
		const db = getDb();
		const ts = Date.now();
		const normalized = `alice-${ts}@example.com`;

		const [created] = await userRepository.create(db, { email: `  Alice-${ts}@Example.COM ` });
		expect(created!.id).toBeTruthy();

		// Stored normalized.
		const [stored] = await db
			.select({ email: users.email })
			.from(users)
			.where(eq(users.id, created!.id))
			.limit(1);
		expect(stored!.email).toBe(normalized);

		// Found regardless of caller casing/whitespace.
		const found = await userRepository.findByEmail(db, `  ALICE-${ts}@EXAMPLE.com  `);
		expect(found[0]?.id).toBe(created!.id);
	});

	it('derives a name from the local-part when none is given', async () => {
		const db = getDb();
		const email = `bob-${Date.now()}@example.com`;
		const [created] = await userRepository.create(db, { email });
		const [row] = await db
			.select({ name: users.name })
			.from(users)
			.where(eq(users.id, created!.id))
			.limit(1);
		expect(row!.name).toBe(email.split('@')[0]);
	});

	it('trims a provided name', async () => {
		const db = getDb();
		const [created] = await userRepository.create(db, {
			email: `carol-${Date.now()}@example.com`,
			name: '  Carol  ',
		});
		const [row] = await db
			.select({ name: users.name })
			.from(users)
			.where(eq(users.id, created!.id))
			.limit(1);
		expect(row!.name).toBe('Carol');
	});
});

describe('userRepository.attachToTeam (guarded JIT bind)', () => {
	const { getDb } = useTestTransaction();

	async function teamIdOf(userId: string): Promise<string | null> {
		const [row] = await getDb()
			.select({ teamId: users.teamId })
			.from(users)
			.where(eq(users.id, userId))
			.limit(1);
		return row!.teamId;
	}

	it('binds a team-less user to the team', async () => {
		const db = getDb();
		const { team } = await seedTestTeam('attach-' + Date.now(), db);
		const [u] = await db
			.insert(users)
			.values({ email: `att-${Date.now()}@example.com`, name: 'A' })
			.returning({ id: users.id });

		await userRepository.attachToTeam(db, u!.id, team.id);

		expect(await teamIdOf(u!.id)).toBe(team.id);
	});

	it('does not reassign a user who already belongs to another team (IS NULL guard)', async () => {
		const db = getDb();
		const a = await seedTestTeam('attach-a-' + Date.now(), db);
		const b = await seedTestTeam('attach-b-' + Date.now(), db);

		await userRepository.attachToTeam(db, a.user.id, b.team.id);

		expect(await teamIdOf(a.user.id)).toBe(a.team.id);
	});
});
