import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';
import { webauthnCredentials } from '#lib/server/db/schema/index.ts';
import {
	deletePasskey,
	generatePasskeyAuthenticationOptions,
	generatePasskeyRegistrationOptions,
	renamePasskey,
} from './webauthn';

/**
 * Integration tests guarding the WHERE-userId enforcement in the WebAuthn
 * service mutations. These are regression tests for audit findings F-01-001
 * (deletePasskey IDOR) and F-01-002 (renamePasskey IDOR).
 *
 * The pre-fix code performed the DELETE/UPDATE with `WHERE id = ?` only and
 * checked ownership in JavaScript on the returning row — which leaked the
 * mutation to attacker-supplied IDs across users.
 */
describe('WebAuthn Service — cross-user IDOR protection', () => {
	const { getDb } = useTestTransaction();
	const suffixA = `idor-a-${Date.now()}`;
	const suffixB = `idor-b-${Date.now()}`;
	let userAId: string;
	let userBId: string;

	beforeAll(async () => {
		const db = getDb();
		const teamA = await seedTestTeam(suffixA, db);
		const teamB = await seedTestTeam(suffixB, db);
		userAId = teamA.user.id;
		userBId = teamB.user.id;
	});

	async function createPasskeyForUser(userId: string, name: string) {
		const db = getDb();
		const credentialId = `cred-${userId.slice(0, 8)}-${Date.now()}-${Math.random()
			.toString(36)
			.slice(2, 8)}`;
		const row = takeFirst(
			await db
				.insert(webauthnCredentials)
				.values({
					userId,
					credentialId,
					publicKey: 'AAAA',
					name,
				})
				.returning({ id: webauthnCredentials.id }),
			'webauthn:createPasskey'
		);
		return row.id;
	}

	describe('deletePasskey', () => {
		it('returns false and does NOT delete a passkey owned by another user', async () => {
			const db = getDb();
			const passkeyAId = await createPasskeyForUser(userAId, 'Owned by A');

			const result = await deletePasskey(db, userBId, passkeyAId);

			expect(result).toBe(false);
			const stillThere = await db
				.select({ id: webauthnCredentials.id })
				.from(webauthnCredentials)
				.where(eq(webauthnCredentials.id, passkeyAId));
			expect(stillThere).toHaveLength(1);
		});

		it('returns true and deletes when called by the owner', async () => {
			const db = getDb();
			const passkeyAId = await createPasskeyForUser(userAId, 'Owned by A — to delete');

			const result = await deletePasskey(db, userAId, passkeyAId);

			expect(result).toBe(true);
			const remaining = await db
				.select({ id: webauthnCredentials.id })
				.from(webauthnCredentials)
				.where(eq(webauthnCredentials.id, passkeyAId));
			expect(remaining).toHaveLength(0);
		});

		it('returns false for a non-existent passkey id (no row leak)', async () => {
			const db = getDb();
			const result = await deletePasskey(db, userAId, '00000000-0000-0000-0000-000000000000');
			expect(result).toBe(false);
		});
	});

	describe('renamePasskey', () => {
		it('returns false and does NOT rename a passkey owned by another user', async () => {
			const db = getDb();
			const passkeyAId = await createPasskeyForUser(userAId, 'Original');

			const result = await renamePasskey(db, userBId, passkeyAId, 'Hacked');

			expect(result).toBe(false);
			const row = takeFirst(
				await db
					.select({ name: webauthnCredentials.name })
					.from(webauthnCredentials)
					.where(eq(webauthnCredentials.id, passkeyAId)),
				'webauthn:rowOriginal'
			);
			expect(row.name).toBe('Original');
		});

		it('returns true and renames when called by the owner', async () => {
			const db = getDb();
			const passkeyAId = await createPasskeyForUser(userAId, 'Old name');

			const result = await renamePasskey(db, userAId, passkeyAId, 'New name');

			expect(result).toBe(true);
			const row = takeFirst(
				await db
					.select({ name: webauthnCredentials.name })
					.from(webauthnCredentials)
					.where(eq(webauthnCredentials.id, passkeyAId)),
				'webauthn:rowRenamed'
			);
			expect(row.name).toBe('New name');
		});

		it('returns false for a non-existent passkey id', async () => {
			const db = getDb();
			const result = await renamePasskey(
				db,
				userAId,
				'00000000-0000-0000-0000-000000000000',
				'Whatever'
			);
			expect(result).toBe(false);
		});
	});
});

/**
 * The verify calls reject an assertion without user verification. Options that
 * only "prefer" it let an authenticator skip the check, and the sign-in then
 * fails on the server with no way for the user to recover.
 */
describe('WebAuthn Service — user verification', () => {
	const { getDb } = useTestTransaction();
	let userId: string;

	beforeAll(async () => {
		const team = await seedTestTeam(`uv-${Date.now()}`, getDb());
		userId = team.user.id;
	});

	it('should require user verification when signing in', async () => {
		const options = await generatePasskeyAuthenticationOptions(getDb());

		expect(options.userVerification).toBe('required');
	});

	it('should require user verification when registering a passkey', async () => {
		const options = await generatePasskeyRegistrationOptions(getDb(), userId, 'uv@example.com');

		expect(options.authenticatorSelection?.userVerification).toBe('required');
	});
});
