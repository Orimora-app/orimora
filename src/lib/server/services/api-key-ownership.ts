/**
 * API-key ownership transfer (E7). Double-opt-in handover of a key's owner-binding
 * (`apiKeys.userId`, its capability source) to another team member, so an
 * integration key whose owner lost the required capability keeps working without
 * re-creating the token. Design + threat model:
 * `audit/2026-06-28-apikey-ownership-transfer-design.md`.
 *
 * Authorization (two layers, like everywhere): a transfer is initiated by the
 * current owner OR a team admin, and only the named recipient can accept it.
 * Permission/not-found failures throw `AuthzError` (→ 403, uniform so a key's
 * existence is never enumerable); invalid-state failures throw `DomainError`
 * (→ 400). Writes go through the apiKeys / transfers repositories (repo-boundary).
 */
import { and, eq, getTableColumns, lte, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
	apiKeys,
	apiKeyOwnershipTransfers,
	users,
	type ApiKeyOwnershipTransfer,
	type ApiKeyScope,
} from '#lib/server/db/schema/index.ts';
import { firstRowOrThrow, type DbOrTx } from '#lib/server/db/index.ts';
import { AuthzError, DomainError } from '#lib/server/errors.ts';
import type { ServiceActor } from './access-control';
import { apiKeyRepository } from '#lib/server/repositories/apiKeyRepository.ts';
import { apiKeyOwnershipTransferRepository } from '#lib/server/repositories/apiKeyOwnershipTransferRepository.ts';
import { rotateApiKeyToken } from './api-keys';
import { logAuditEvent } from './audit';

/** Pending transfers expire after this window (design §4). */
export const TRANSFER_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const TEAM_ADMIN_CAP = 'settings.team_edit' as const;

function isTeamAdmin(actor: ServiceActor): boolean {
	return actor.isSystemAdmin || actor.capabilities.has(TEAM_ADMIN_CAP);
}

/** Postgres unique-violation (the partial "one pending per key" index fired). */
function isUniqueViolation(err: unknown): boolean {
	const code = (err as { code?: string; cause?: { code?: string } })?.code;
	const causeCode = (err as { cause?: { code?: string } })?.cause?.code;
	return code === '23505' || causeCode === '23505';
}

export interface InitiateOwnershipTransferInput {
	keyId: string;
	toUserId: string;
}

/**
 * Proposes a transfer of `keyId` to `toUserId`. Creates a `pending` record;
 * nothing about the key changes until the recipient accepts. Initiator must be
 * the current owner or a team admin.
 */
export async function initiateOwnershipTransfer(
	db: DbOrTx,
	actor: ServiceActor,
	input: InitiateOwnershipTransferInput
): Promise<ApiKeyOwnershipTransfer> {
	const [key] = await db
		.select({ id: apiKeys.id, userId: apiKeys.userId, revokedAt: apiKeys.revokedAt })
		.from(apiKeys)
		.where(and(eq(apiKeys.id, input.keyId), eq(apiKeys.teamId, actor.teamId)))
		.limit(1);
	// Uniform 403 for "not in team" and "no permission" — no key enumeration.
	if (!key) throw new AuthzError('API key not found');
	if (key.userId !== actor.userId && !isTeamAdmin(actor)) {
		throw new AuthzError('Only the key owner or a team admin can transfer ownership');
	}
	if (key.revokedAt) throw new DomainError('Cannot transfer a revoked key');
	if (input.toUserId === key.userId)
		throw new DomainError('The key already belongs to this user');

	const [recipient] = await db
		.select({ id: users.id, suspendedAt: users.suspendedAt })
		.from(users)
		.where(and(eq(users.id, input.toUserId), eq(users.teamId, actor.teamId)))
		.limit(1);
	if (!recipient) throw new DomainError('Recipient is not a member of this team');
	if (recipient.suspendedAt) throw new DomainError('Recipient account is suspended');

	const expiresAt = new Date(Date.now() + TRANSFER_TTL_MS);
	try {
		// Savepoint: the partial-unique "one pending per key" index can fire a
		// 23505. Containing it in a (nested) transaction means the conflict rolls
		// back to the savepoint instead of poisoning the caller's transaction, so
		// the DomainError below is the only thing that propagates.
		return await db.transaction(async (tx) => {
			const created = firstRowOrThrow(
				await apiKeyOwnershipTransferRepository
					.insert(tx, {
						apiKeyId: key.id,
						teamId: actor.teamId,
						fromUserId: key.userId,
						toUserId: input.toUserId,
						createdById: actor.userId,
						status: 'pending',
						expiresAt,
					})
					.returning(),
				'initiateOwnershipTransfer'
			);
			await logAuditEvent(tx, {
				teamId: actor.teamId,
				actorId: actor.userId,
				action: 'api_key.ownership_transfer_initiated',
				resourceType: 'api_key',
				resourceId: key.id,
				metadata: { transferId: created.id, toUserId: input.toUserId },
			});
			return created;
		});
	} catch (err) {
		if (isUniqueViolation(err)) {
			throw new DomainError('A pending transfer already exists for this key');
		}
		throw err;
	}
}

export interface AcceptOwnershipTransferInput {
	transferId: string;
	/** Variante B (opt-in): mint a fresh token so the previous holder loses access. */
	rotateToken?: boolean;
}

/**
 * Accepts a pending transfer: re-points the key's owner to the accepting user,
 * optionally rotating the token. Only the designated recipient may accept. Atomic
 * (owner flip + status + optional rotation in one transaction). Returns the new
 * raw token iff rotation was requested (shown once).
 */
export async function acceptOwnershipTransfer(
	db: DbOrTx,
	actor: ServiceActor,
	input: AcceptOwnershipTransferInput
): Promise<{ transfer: ApiKeyOwnershipTransfer; newToken: string | null }> {
	return db.transaction(async (tx) => {
		const [t] = await tx
			.select()
			.from(apiKeyOwnershipTransfers)
			.where(
				and(
					eq(apiKeyOwnershipTransfers.id, input.transferId),
					eq(apiKeyOwnershipTransfers.teamId, actor.teamId)
				)
			)
			.for('update')
			.limit(1);
		if (!t) throw new AuthzError('Transfer not found');
		if (t.toUserId !== actor.userId) {
			throw new AuthzError('Only the designated recipient can accept this transfer');
		}
		if (t.status !== 'pending') throw new DomainError(`Transfer is already ${t.status}`);
		if (t.expiresAt.getTime() <= Date.now()) {
			await apiKeyOwnershipTransferRepository.updateWhere(
				tx,
				eq(apiKeyOwnershipTransfers.id, t.id),
				{ status: 'expired', respondedAt: new Date() }
			);
			throw new DomainError('Transfer has expired');
		}

		await apiKeyRepository.setOwner(tx, {
			keyId: t.apiKeyId,
			teamId: actor.teamId,
			userId: actor.userId,
		});
		const updated = firstRowOrThrow(
			await apiKeyOwnershipTransferRepository
				.updateWhere(
					tx,
					and(
						eq(apiKeyOwnershipTransfers.id, t.id),
						eq(apiKeyOwnershipTransfers.status, 'pending')
					),
					{ status: 'accepted', respondedAt: new Date() }
				)
				.returning(),
			'acceptOwnershipTransfer'
		);

		const newToken = input.rotateToken
			? await rotateApiKeyToken(tx, t.apiKeyId, actor.teamId)
			: null;

		await logAuditEvent(tx, {
			teamId: actor.teamId,
			actorId: actor.userId,
			action: 'api_key.ownership_transfer_accepted',
			resourceType: 'api_key',
			resourceId: t.apiKeyId,
			metadata: {
				transferId: t.id,
				fromUserId: t.fromUserId,
				tokenRotated: !!input.rotateToken,
			},
		});
		return { transfer: updated, newToken };
	});
}

/**
 * Cancels/declines a pending transfer. Allowed for the recipient, the original
 * owner, the initiator, or a team admin.
 */
export async function cancelOwnershipTransfer(
	db: DbOrTx,
	actor: ServiceActor,
	input: { transferId: string }
): Promise<ApiKeyOwnershipTransfer> {
	const [t] = await db
		.select()
		.from(apiKeyOwnershipTransfers)
		.where(
			and(
				eq(apiKeyOwnershipTransfers.id, input.transferId),
				eq(apiKeyOwnershipTransfers.teamId, actor.teamId)
			)
		)
		.limit(1);
	if (!t) throw new AuthzError('Transfer not found');
	const isParty =
		t.toUserId === actor.userId ||
		t.fromUserId === actor.userId ||
		t.createdById === actor.userId;
	if (!isParty && !isTeamAdmin(actor)) {
		throw new AuthzError('Not allowed to cancel this transfer');
	}
	if (t.status !== 'pending') throw new DomainError(`Transfer is already ${t.status}`);

	const updated = firstRowOrThrow(
		await apiKeyOwnershipTransferRepository
			.updateWhere(
				db,
				and(
					eq(apiKeyOwnershipTransfers.id, t.id),
					eq(apiKeyOwnershipTransfers.status, 'pending')
				),
				{ status: 'cancelled', respondedAt: new Date() }
			)
			.returning(),
		'cancelOwnershipTransfer'
	);
	await logAuditEvent(db, {
		teamId: actor.teamId,
		actorId: actor.userId,
		action: 'api_key.ownership_transfer_cancelled',
		resourceType: 'api_key',
		resourceId: t.apiKeyId,
		metadata: { transferId: t.id },
	});
	return updated;
}

/**
 * Pending transfers relevant to the actor for the UI: `incoming` (awaiting the
 * actor's acceptance) and `outgoing` (the actor initiated or owns the key).
 * Expired-but-not-yet-swept rows are excluded from `incoming`.
 */
export interface OwnershipTransferView extends ApiKeyOwnershipTransfer {
	keyName: string | null;
	/** The key's coarse scopes — surfaced so the recipient consents informed (T-E7-1). */
	keyScopes: ApiKeyScope[] | null;
	fromUserName: string | null;
	toUserName: string | null;
}

export async function listOwnershipTransfers(
	db: DbOrTx,
	actor: ServiceActor
): Promise<{ incoming: OwnershipTransferView[]; outgoing: OwnershipTransferView[] }> {
	const fromU = alias(users, 'from_user');
	const toU = alias(users, 'to_user');
	const rows = await db
		.select({
			...getTableColumns(apiKeyOwnershipTransfers),
			keyName: apiKeys.name,
			keyScopes: apiKeys.scopes,
			fromUserName: fromU.name,
			toUserName: toU.name,
		})
		.from(apiKeyOwnershipTransfers)
		.leftJoin(apiKeys, eq(apiKeys.id, apiKeyOwnershipTransfers.apiKeyId))
		.leftJoin(fromU, eq(fromU.id, apiKeyOwnershipTransfers.fromUserId))
		.leftJoin(toU, eq(toU.id, apiKeyOwnershipTransfers.toUserId))
		.where(
			and(
				eq(apiKeyOwnershipTransfers.teamId, actor.teamId),
				eq(apiKeyOwnershipTransfers.status, 'pending'),
				or(
					eq(apiKeyOwnershipTransfers.toUserId, actor.userId),
					eq(apiKeyOwnershipTransfers.fromUserId, actor.userId),
					eq(apiKeyOwnershipTransfers.createdById, actor.userId)
				)
			)
		);
	const now = Date.now();
	const incoming = rows.filter((r) => r.toUserId === actor.userId && r.expiresAt.getTime() > now);
	const outgoing = rows.filter(
		(r) => r.fromUserId === actor.userId || r.createdById === actor.userId
	);
	return { incoming, outgoing };
}

/**
 * Marks all overdue `pending` transfers as `expired` (for a periodic sweep). Lazy
 * expiry in {@link acceptOwnershipTransfer} already guarantees correctness; this
 * keeps the table tidy. Returns the number expired.
 */
export async function expireStalePendingTransfers(db: DbOrTx): Promise<number> {
	const expired = await apiKeyOwnershipTransferRepository
		.updateWhere(
			db,
			and(
				eq(apiKeyOwnershipTransfers.status, 'pending'),
				lte(apiKeyOwnershipTransfers.expiresAt, new Date())
			),
			{ status: 'expired', respondedAt: new Date() }
		)
		.returning({ id: apiKeyOwnershipTransfers.id });
	return expired.length;
}
