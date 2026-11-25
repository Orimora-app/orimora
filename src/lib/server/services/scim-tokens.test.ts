import { describe, it, expect } from 'vitest';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { scimTokens } from '#lib/server/db/schema/index.ts';
import { eq } from 'drizzle-orm';
import { createScimToken, listScimTokens, revokeScimToken, validateScimToken } from './scim-tokens';

describe('scim-tokens service (E2.3)', () => {
	const { getDb } = useTestTransaction();

	it('creates a token, returns the raw value once, and stores only a hash', async () => {
		const db = getDb();
		const { team } = await seedTestTeam('scim-rt', db);
		const created = await createScimToken(db, team.id, 'Entra');
		expect(created.token.startsWith('scim_')).toBe(true);
		expect(created.tokenPrefix).toBe(created.token.slice(0, 10));

		const [row] = await db.select().from(scimTokens).where(eq(scimTokens.teamId, team.id));
		expect(row!.tokenHash).not.toContain(created.token);
		expect(row!.tokenHash.length).toBe(64); // sha256 hex
	});

	it('A3-L-5: records the creating admin (createdById)', async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('scim-creator', db);
		const created = await createScimToken(db, team.id, 'Okta', user.id);

		const [row] = await db
			.select({ createdById: scimTokens.createdById })
			.from(scimTokens)
			.where(eq(scimTokens.id, created.id));
		expect(row!.createdById).toBe(user.id);
	});

	it('validates a raw token to its team and reflects revocation', async () => {
		const db = getDb();
		const { team } = await seedTestTeam('scim-val', db);
		const created = await createScimToken(db, team.id, 'Okta');

		const ok = await validateScimToken(db, created.token);
		expect(ok).toEqual({ id: created.id, teamId: team.id });

		expect(await validateScimToken(db, 'scim_deadbeef')).toBeNull();
		expect(await validateScimToken(db, 'kb_notascimtoken')).toBeNull();

		expect(await revokeScimToken(db, team.id, created.id)).toBe(true);
		expect(await validateScimToken(db, created.token)).toBeNull();
	});

	it('lists only active tokens, scoped to the team', async () => {
		const db = getDb();
		const { team } = await seedTestTeam('scim-list', db);
		const a = await createScimToken(db, team.id, 'A');
		await createScimToken(db, team.id, 'B');
		expect(await listScimTokens(db, team.id)).toHaveLength(2);

		await revokeScimToken(db, team.id, a.id);
		const remaining = await listScimTokens(db, team.id);
		expect(remaining).toHaveLength(1);
		expect(remaining[0]!.name).toBe('B');
		// Metadata only — the hash is never returned (only the short display prefix).
		expect(remaining[0]).not.toHaveProperty('tokenHash');
		expect(remaining[0]!.tokenPrefix.length).toBe(10);
	});

	it('does not let one team revoke another team’s token', async () => {
		const db = getDb();
		const { team: teamA } = await seedTestTeam('scim-a', db);
		const { team: teamB } = await seedTestTeam('scim-b', db);
		const tokenA = await createScimToken(db, teamA.id, 'A');

		expect(await revokeScimToken(db, teamB.id, tokenA.id)).toBe(false);
		// Token A still valid.
		expect(await validateScimToken(db, tokenA.token)).not.toBeNull();
	});
});
