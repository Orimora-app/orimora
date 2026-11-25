/**
 * E7 — API-key ownership transfer. Security-critical: every deny path is pinned
 * (non-owner initiate, non-recipient accept, cross-party cancel), plus the state
 * machine (pending→accepted/cancelled/expired), the one-pending-per-key backstop,
 * and opt-in token rotation.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import {
	seedTestTeam,
	useTestTransaction,
	makeTestActor,
	takeFirst,
} from '../../../tests/helpers/db';
import {
	initiateOwnershipTransfer,
	acceptOwnershipTransfer,
	cancelOwnershipTransfer,
	listOwnershipTransfers,
	expireStalePendingTransfers,
} from './api-key-ownership';
import { createApiKey, validateApiKey } from './api-keys';
import { AuthzError, DomainError } from '#lib/server/errors.ts';
import { apiKeys, apiKeyOwnershipTransfers, users } from '#lib/server/db/schema/index.ts';

describe('api-key-ownership (E7)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let ownerId: string;
	let recipientId: string;
	let strangerId: string;
	let keyId: string;

	async function addUser(db: ReturnType<typeof getDb>, label: string): Promise<string> {
		const u = takeFirst(
			await db
				.insert(users)
				.values({
					email: `e7-${label}-${Date.now()}-${Math.round(performance.now())}@example.com`,
					name: `E7 ${label}`,
					teamId,
					role: 'member',
				})
				.returning(),
			`e7:${label}`
		);
		return u.id;
	}

	beforeEach(async () => {
		const db = getDb();
		const seed = await seedTestTeam('e7-' + Date.now(), db);
		teamId = seed.team.id;
		ownerId = seed.user.id;
		recipientId = await addUser(db, 'recipient');
		strangerId = await addUser(db, 'stranger');
		const key = await createApiKey(db, ownerId, teamId, 'Integration Key');
		keyId = key.id;
	});

	const ownerActor = () => makeTestActor({ userId: ownerId, teamId });
	const recipientActor = () => makeTestActor({ userId: recipientId, teamId });
	const strangerActor = () => makeTestActor({ userId: strangerId, teamId });
	const adminActor = (uid: string) =>
		makeTestActor({ userId: uid, teamId, capabilities: ['settings.team_edit'] });

	describe('initiate', () => {
		it('owner can initiate a transfer to a team member', async () => {
			const db = getDb();
			const t = await initiateOwnershipTransfer(db, ownerActor(), {
				keyId,
				toUserId: recipientId,
			});
			expect(t.status).toBe('pending');
			expect(t.fromUserId).toBe(ownerId);
			expect(t.toUserId).toBe(recipientId);
		});

		it('a team admin can initiate a transfer of someone else’s key', async () => {
			const db = getDb();
			const t = await initiateOwnershipTransfer(db, adminActor(strangerId), {
				keyId,
				toUserId: recipientId,
			});
			expect(t.status).toBe('pending');
		});

		it('a non-owner, non-admin CANNOT initiate (AuthzError)', async () => {
			const db = getDb();
			await expect(
				initiateOwnershipTransfer(db, strangerActor(), { keyId, toUserId: recipientId })
			).rejects.toThrow(AuthzError);
		});

		it('a key from another team is not enumerable (AuthzError, not found)', async () => {
			const db = getDb();
			const other = await seedTestTeam('e7-other-' + Date.now(), db);
			const otherActor = makeTestActor({ userId: other.user.id, teamId: other.team.id });
			await expect(
				initiateOwnershipTransfer(db, otherActor, { keyId, toUserId: other.user.id })
			).rejects.toThrow(AuthzError);
		});

		it('rejects transfer to a non-member (DomainError)', async () => {
			const db = getDb();
			const other = await seedTestTeam('e7-out-' + Date.now(), db);
			await expect(
				initiateOwnershipTransfer(db, ownerActor(), { keyId, toUserId: other.user.id })
			).rejects.toThrow(DomainError);
		});

		it('rejects self-transfer to the current owner (DomainError)', async () => {
			const db = getDb();
			await expect(
				initiateOwnershipTransfer(db, ownerActor(), { keyId, toUserId: ownerId })
			).rejects.toThrow(DomainError);
		});

		it('rejects a second pending transfer for the same key (DomainError)', async () => {
			const db = getDb();
			await initiateOwnershipTransfer(db, ownerActor(), { keyId, toUserId: recipientId });
			await expect(
				initiateOwnershipTransfer(db, ownerActor(), { keyId, toUserId: strangerId })
			).rejects.toThrow(DomainError);
		});
	});

	describe('accept', () => {
		async function pending(): Promise<string> {
			const t = await initiateOwnershipTransfer(getDb(), ownerActor(), {
				keyId,
				toUserId: recipientId,
			});
			return t.id;
		}

		it('the recipient accepts: ownership moves, status accepted', async () => {
			const db = getDb();
			const transferId = await pending();
			const { transfer, newToken } = await acceptOwnershipTransfer(db, recipientActor(), {
				transferId,
			});
			expect(transfer.status).toBe('accepted');
			expect(newToken).toBeNull();
			const [key] = await db
				.select({ userId: apiKeys.userId })
				.from(apiKeys)
				.where(eq(apiKeys.id, keyId));
			expect(key?.userId).toBe(recipientId);
		});

		it('a non-recipient CANNOT accept (AuthzError), ownership unchanged', async () => {
			const db = getDb();
			const transferId = await pending();
			await expect(
				acceptOwnershipTransfer(db, strangerActor(), { transferId })
			).rejects.toThrow(AuthzError);
			const [key] = await db
				.select({ userId: apiKeys.userId })
				.from(apiKeys)
				.where(eq(apiKeys.id, keyId));
			expect(key?.userId).toBe(ownerId);
		});

		it('cannot accept twice (DomainError)', async () => {
			const db = getDb();
			const transferId = await pending();
			await acceptOwnershipTransfer(db, recipientActor(), { transferId });
			await expect(
				acceptOwnershipTransfer(db, recipientActor(), { transferId })
			).rejects.toThrow(DomainError);
		});

		it('cannot accept an expired transfer (DomainError)', async () => {
			const db = getDb();
			const transferId = await pending();
			await db
				.update(apiKeyOwnershipTransfers)
				.set({ expiresAt: new Date(Date.now() - 1000) })
				.where(eq(apiKeyOwnershipTransfers.id, transferId));
			await expect(
				acceptOwnershipTransfer(db, recipientActor(), { transferId })
			).rejects.toThrow(DomainError);
		});

		it('rotateToken mints a new token and invalidates the old one', async () => {
			const db = getDb();
			// Fresh key so we know the original raw token.
			const created = await createApiKey(db, ownerId, teamId, 'Rotatable');
			const t = await initiateOwnershipTransfer(db, ownerActor(), {
				keyId: created.id,
				toUserId: recipientId,
			});
			const { newToken } = await acceptOwnershipTransfer(db, recipientActor(), {
				transferId: t.id,
				rotateToken: true,
			});
			expect(newToken).toBeTruthy();
			expect(await validateApiKey(db, created.token)).toBeNull();
			const validated = await validateApiKey(db, newToken!);
			expect(validated?.userId).toBe(recipientId);
		});
	});

	describe('cancel', () => {
		it('the initiator can cancel a pending transfer', async () => {
			const db = getDb();
			const t = await initiateOwnershipTransfer(db, ownerActor(), {
				keyId,
				toUserId: recipientId,
			});
			const cancelled = await cancelOwnershipTransfer(db, ownerActor(), { transferId: t.id });
			expect(cancelled.status).toBe('cancelled');
		});

		it('the recipient can decline (cancel) a pending transfer', async () => {
			const db = getDb();
			const t = await initiateOwnershipTransfer(db, ownerActor(), {
				keyId,
				toUserId: recipientId,
			});
			const cancelled = await cancelOwnershipTransfer(db, recipientActor(), {
				transferId: t.id,
			});
			expect(cancelled.status).toBe('cancelled');
		});

		it('an unrelated, non-admin user CANNOT cancel (AuthzError)', async () => {
			const db = getDb();
			const t = await initiateOwnershipTransfer(db, ownerActor(), {
				keyId,
				toUserId: recipientId,
			});
			await expect(
				cancelOwnershipTransfer(db, strangerActor(), { transferId: t.id })
			).rejects.toThrow(AuthzError);
		});
	});

	describe('list + expire', () => {
		it('lists incoming for the recipient and outgoing for the initiator', async () => {
			const db = getDb();
			const t = await initiateOwnershipTransfer(db, ownerActor(), {
				keyId,
				toUserId: recipientId,
			});
			const forRecipient = await listOwnershipTransfers(db, recipientActor());
			expect(forRecipient.incoming.map((r) => r.id)).toContain(t.id);
			const forOwner = await listOwnershipTransfers(db, ownerActor());
			expect(forOwner.outgoing.map((r) => r.id)).toContain(t.id);
		});

		it('expireStalePendingTransfers marks overdue pending as expired', async () => {
			const db = getDb();
			const t = await initiateOwnershipTransfer(db, ownerActor(), {
				keyId,
				toUserId: recipientId,
			});
			await db
				.update(apiKeyOwnershipTransfers)
				.set({ expiresAt: new Date(Date.now() - 1000) })
				.where(eq(apiKeyOwnershipTransfers.id, t.id));
			const n = await expireStalePendingTransfers(db);
			expect(n).toBeGreaterThanOrEqual(1);
			const [row] = await db
				.select({ status: apiKeyOwnershipTransfers.status })
				.from(apiKeyOwnershipTransfers)
				.where(eq(apiKeyOwnershipTransfers.id, t.id));
			expect(row?.status).toBe('expired');
		});
	});
});
