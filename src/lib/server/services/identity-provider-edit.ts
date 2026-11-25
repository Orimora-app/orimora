import { and, eq } from 'drizzle-orm';
import type { DbOrTx } from '$lib/server/db';
import {
	identityProviders,
	type IdentityProviderType,
	type ProvisionableGroup,
} from '$lib/server/db/schema';
import { userIdentityRepository } from '$lib/server/repositories/userIdentityRepository';
import type { ServiceActor } from './access-control';
import { logAuditEvent } from './audit';
import { issuerKeys } from './auth/external-login';
import {
	decryptConfig,
	mergeConfig,
	trustAnchorChanged,
	type RedactedProviderConfig,
} from './identity-provider-config';
import { requireAdmin } from './identity-provider-validation';
import {
	updateIdentityProvider,
	type IdentityProviderInput,
	type IdentityProviderSummary,
} from './identity-providers';

/** What the edit form can change. Whether the provider is enabled is its own action. */
export interface IdentityProviderEdit {
	displayName?: string;
	allowedDomains?: string[] | null;
	autoProvision?: boolean;
	defaultGroup?: ProvisionableGroup;
	/**
	 * The connection settings as the form holds them. An empty `clientSecret`
	 * keeps the stored one; the form is never given it.
	 */
	config?: RedactedProviderConfig & { clientSecret?: string };
}

/**
 * Edits an existing provider. Admin only; every rule of create and update
 * applies (single-tenant issuer, SSRF gate, allowed domains while enabled,
 * group for new members).
 *
 * When the edit points the provider at a different identity provider (another
 * OIDC issuer, another SAML entity), the sign-in links recorded for it are
 * removed in the same transaction. Accounts are opened by the subject the
 * provider reports, and under another provider the same subject is another
 * person. Members are linked anew at their next sign-in, from an address within
 * the provider's domains. Audited as `identity_provider.update`.
 *
 * @returns the updated provider, or `null` when it is not one of the team's.
 */
export async function editIdentityProvider(
	db: DbOrTx,
	actor: ServiceActor,
	id: string,
	edit: IdentityProviderEdit
): Promise<IdentityProviderSummary | null> {
	requireAdmin(actor);
	return db.transaction(async (tx) => {
		const [row] = await tx
			.select({
				type: identityProviders.type,
				configEncrypted: identityProviders.configEncrypted,
			})
			.from(identityProviders)
			.where(and(eq(identityProviders.id, id), eq(identityProviders.teamId, actor.teamId)))
			.limit(1);
		if (!row) return null;
		const type = row.type as IdentityProviderType;

		const { config: editedConfig, ...settings } = edit;
		const patch: Partial<IdentityProviderInput> = { ...settings };
		let issuerChanged = false;
		if (editedConfig) {
			const stored = decryptConfig(row.configEncrypted);
			patch.type = type;
			patch.config = mergeConfig(type, stored, editedConfig);
			issuerChanged = trustAnchorChanged(type, stored, patch.config);
		}

		const updated = await updateIdentityProvider(tx, actor, id, patch);
		if (!updated) return null;

		const linksRemoved = issuerChanged
			? await userIdentityRepository.deleteAllForIssuer(tx, issuerKeys.teamProvider(id))
			: 0;
		await logAuditEvent(tx, {
			teamId: actor.teamId,
			actorId: actor.userId,
			action: 'identity_provider.update',
			resourceType: 'identity_provider',
			resourceId: id,
			severity: issuerChanged ? 'warning' : 'info',
			metadata: { issuerChanged, linksRemoved },
		});
		return updated;
	});
}
