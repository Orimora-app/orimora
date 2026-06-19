import { describe, it, expect } from 'vitest';
import { eq } from 'drizzle-orm';
import { userRepository } from './userRepository';
import { users } from '../db/schema';
import { useTestTransaction } from '../../../tests/helpers/db';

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
