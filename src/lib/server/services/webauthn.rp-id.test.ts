import { describe, it, expect, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';
import { webauthnCredentials } from '#lib/server/db/schema/index.ts';

// The assertion itself is the library's job; here only what the service does
// with a verified one matters.
vi.mock('@simplewebauthn/server', async (importOriginal) => ({
	...(await importOriginal<typeof import('@simplewebauthn/server')>()),
	verifyAuthenticationResponse: vi.fn(async () => ({
		verified: true,
		authenticationInfo: { newCounter: 7 },
	})),
}));

import {
	currentRpId,
	generatePasskeyAuthenticationOptions,
	generatePasskeyRegistrationOptions,
	listUserPasskeys,
	verifyPasskeyAuthentication,
} from './webauthn';

const FOREIGN_HOST = 'old.example.com';

/**
 * PK-H-1: a passkey is bound to the hostname it was registered for. After a
 * domain change the old rows stay, but must not be offered or counted here.
 */
describe('WebAuthn service — passkeys of another hostname (PK-H-1)', () => {
	const { getDb } = useTestTransaction();

	async function addPasskey(userId: string, name: string, rpId: string | null) {
		const credentialId = `cred-${name}-${Math.random().toString(36).slice(2, 10)}`;
		await getDb()
			.insert(webauthnCredentials)
			.values({ userId, credentialId, publicKey: 'AAAA', name, rpId });
		return credentialId;
	}

	it('should mark only passkeys of another hostname as foreign', async () => {
		const db = getDb();
		const { user } = await seedTestTeam('rp-list', db);
		await addPasskey(user.id, 'current', currentRpId());
		await addPasskey(user.id, 'legacy', null);
		await addPasskey(user.id, 'foreign', FOREIGN_HOST);

		const byName = Object.fromEntries(
			(await listUserPasskeys(db, user.id)).map((p) => [p.name, p.foreignRpId])
		);

		expect(byName).toEqual({ current: null, legacy: null, foreign: FOREIGN_HOST });
	});

	it('should not exclude a foreign passkey when registering a new one', async () => {
		const db = getDb();
		const { user } = await seedTestTeam('rp-reg', db);
		const usable = await addPasskey(user.id, 'current', currentRpId());
		const legacy = await addPasskey(user.id, 'legacy', null);
		await addPasskey(user.id, 'foreign', FOREIGN_HOST);

		const options = await generatePasskeyRegistrationOptions(db, user.id, user.email);

		expect((options.excludeCredentials ?? []).map((c) => c.id).sort()).toEqual(
			[usable, legacy].sort()
		);
	});

	it('should not offer a foreign passkey for sign-in', async () => {
		const db = getDb();
		const { user } = await seedTestTeam('rp-auth', db);
		const usable = await addPasskey(user.id, 'current', currentRpId());
		await addPasskey(user.id, 'foreign', FOREIGN_HOST);

		const options = await generatePasskeyAuthenticationOptions(db, user.email);

		expect((options.allowCredentials ?? []).map((c) => c.id)).toEqual([usable]);
	});

	it('should answer with a decoy when the only passkey is foreign', async () => {
		const db = getDb();
		const { user } = await seedTestTeam('rp-decoy', db);
		const foreign = await addPasskey(user.id, 'foreign', FOREIGN_HOST);

		const options = await generatePasskeyAuthenticationOptions(db, user.email);

		expect(options.allowCredentials).toHaveLength(1);
		expect(options.allowCredentials?.[0]?.id).not.toBe(foreign);
	});

	it('should stamp a legacy passkey with the current hostname on a verified use', async () => {
		const db = getDb();
		const { user } = await seedTestTeam('rp-stamp', db);
		const credentialId = await addPasskey(user.id, 'legacy', null);

		const result = await verifyPasskeyAuthentication(db, 'challenge', { id: credentialId });

		const row = takeFirst(
			await db
				.select({ rpId: webauthnCredentials.rpId, counter: webauthnCredentials.counter })
				.from(webauthnCredentials)
				.where(eq(webauthnCredentials.credentialId, credentialId)),
			'webauthn:stamped'
		);
		expect(result.userId).toBe(user.id);
		expect(row).toEqual({ rpId: currentRpId(), counter: 7 });
	});
});
