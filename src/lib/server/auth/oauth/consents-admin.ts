import type { DbOrTx } from '#lib/server/db/index.ts';
import { and, eq, isNull, desc, max } from 'drizzle-orm';
import { oauthConsents, oauthClients, oauthAccessTokens } from '#lib/server/db/schema/index.ts';
import { revokeAllForUserClient } from './token';

/**
 * "Authorized Apps" admin surface — lets a user see and revoke the OAuth clients
 * they have granted access to (Settings → Developers). Consents are per-user.
 */

export interface AuthorizedApp {
	clientId: string;
	clientName: string;
	scope: string;
	grantedAt: Date;
	lastUsedAt: Date | null;
}

/** List a user's active (non-revoked) authorized apps, newest grant first. */
export async function listAuthorizedApps(db: DbOrTx, userId: string): Promise<AuthorizedApp[]> {
	const consents = await db
		.select({
			clientId: oauthConsents.clientId,
			clientName: oauthClients.clientName,
			scope: oauthConsents.scope,
			grantedAt: oauthConsents.grantedAt,
		})
		.from(oauthConsents)
		.innerJoin(oauthClients, eq(oauthClients.clientId, oauthConsents.clientId))
		.where(and(eq(oauthConsents.userId, userId), isNull(oauthConsents.revokedAt)))
		.orderBy(desc(oauthConsents.grantedAt));

	if (consents.length === 0) return [];

	// Last-used per client = newest access-token lastUsedAt for this user.
	const usage = await db
		.select({
			clientId: oauthAccessTokens.clientId,
			lastUsedAt: max(oauthAccessTokens.lastUsedAt),
		})
		.from(oauthAccessTokens)
		.where(eq(oauthAccessTokens.userId, userId))
		.groupBy(oauthAccessTokens.clientId);
	const lastByClient = new Map(usage.map((u) => [u.clientId, u.lastUsedAt]));

	return consents.map((c) => ({
		clientId: c.clientId,
		clientName: c.clientName,
		scope: c.scope,
		grantedAt: c.grantedAt,
		lastUsedAt: lastByClient.get(c.clientId) ?? null,
	}));
}

/**
 * Revoke an authorized app for a user: mark the consent revoked AND cascade-
 * revoke every access + refresh token for that (user, client) pair, atomically.
 * Returns true if a live consent was found.
 */
export async function revokeAuthorizedApp(
	db: DbOrTx,
	userId: string,
	clientId: string
): Promise<boolean> {
	return db.transaction(async (tx) => {
		const revoked = await tx
			.update(oauthConsents)
			.set({ revokedAt: new Date() })
			.where(
				and(
					eq(oauthConsents.userId, userId),
					eq(oauthConsents.clientId, clientId),
					isNull(oauthConsents.revokedAt)
				)
			)
			.returning({ id: oauthConsents.id });
		// Always cascade token revocation, even if the consent was already revoked
		// (defensive: a leftover live token must not survive).
		await revokeAllForUserClient(tx, userId, clientId);
		return revoked.length > 0;
	});
}
