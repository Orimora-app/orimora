import { and, eq } from 'drizzle-orm';
import type { DbOrTx } from '#lib/server/db/index.ts';
import {
	identityProviders,
	type IdentityProviderType,
	type ProvisionableGroup,
} from '#lib/server/db/schema/index.ts';
import { userIdentityRepository } from '#lib/server/repositories/userIdentityRepository.ts';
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
	createIdentityProvider,
	deleteIdentityProvider,
	updateIdentityProvider,
	type IdentityProviderInput,
	type IdentityProviderSummary,
} from './identity-providers';

/**
 * What an admin does to the team's identity providers, each with its trace in
 * the audit log. A provider decides who may sign in as whom, so every change
 * to one is recorded: who, from where, what. The settings page goes through
 * this module; the functions in `identity-providers.ts` are the plain row
 * operations underneath and write no audit entry.
 */

/** Where the admin's request came from, for the audit entry. */
export interface AdminContext {
	ipAddress?: string;
}

type ProviderAuditAction =
	| 'identity_provider.create'
	| 'identity_provider.update'
	| 'identity_provider.enable'
	| 'identity_provider.disable'
	| 'identity_provider.delete';

async function audit(
	db: DbOrTx,
	actor: ServiceActor,
	context: AdminContext,
	action: ProviderAuditAction,
	providerId: string,
	metadata: Record<string, unknown>,
	severity: 'info' | 'warning' = 'info'
): Promise<void> {
	await logAuditEvent(db, {
		teamId: actor.teamId,
		actorId: actor.userId,
		action,
		resourceType: 'identity_provider',
		resourceId: providerId,
		severity,
		ipAddress: context.ipAddress,
		metadata,
	});
}

/** Adds a provider. Admin only; see `createIdentityProvider` for the rules. */
export async function addIdentityProvider(
	db: DbOrTx,
	actor: ServiceActor,
	input: IdentityProviderInput,
	context: AdminContext = {}
): Promise<IdentityProviderSummary> {
	return db.transaction(async (tx) => {
		const created = await createIdentityProvider(tx, actor, input);
		await audit(tx, actor, context, 'identity_provider.create', created.id, {
			type: created.type,
			enabled: created.enabled,
			autoProvision: created.autoProvision,
		});
		return created;
	});
}

/**
 * Switches a provider on or off. Admin only. Enabling needs allowed email
 * domains (the provider's or the team's).
 *
 * @returns false when the provider is not one of the team's.
 */
export async function setIdentityProviderEnabled(
	db: DbOrTx,
	actor: ServiceActor,
	id: string,
	enabled: boolean,
	context: AdminContext = {}
): Promise<boolean> {
	return db.transaction(async (tx) => {
		const updated = await updateIdentityProvider(tx, actor, id, { enabled });
		if (!updated) return false;
		const action = enabled ? 'identity_provider.enable' : 'identity_provider.disable';
		await audit(tx, actor, context, action, id, { type: updated.type });
		return true;
	});
}

/**
 * Removes a provider together with the sign-in links recorded for it. Admin
 * only. Members who signed in through it keep their accounts and every other
 * way to sign in.
 *
 * @returns false when the provider is not one of the team's.
 */
export async function removeIdentityProvider(
	db: DbOrTx,
	actor: ServiceActor,
	id: string,
	context: AdminContext = {}
): Promise<boolean> {
	requireAdmin(actor);
	return db.transaction(async (tx) => {
		const [row] = await tx
			.select({ type: identityProviders.type })
			.from(identityProviders)
			.where(and(eq(identityProviders.id, id), eq(identityProviders.teamId, actor.teamId)))
			.limit(1);
		if (!row) return false;
		const linksRemoved = await userIdentityRepository.deleteAllForIssuer(
			tx,
			issuerKeys.teamProvider(id)
		);
		if (!(await deleteIdentityProvider(tx, actor, id))) return false;
		await audit(
			tx,
			actor,
			context,
			'identity_provider.delete',
			id,
			{ type: row.type, linksRemoved },
			'warning'
		);
		return true;
	});
}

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
	edit: IdentityProviderEdit,
	context: AdminContext = {}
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
		await audit(
			tx,
			actor,
			context,
			'identity_provider.update',
			id,
			{ issuerChanged, linksRemoved },
			issuerChanged ? 'warning' : 'info'
		);
		return updated;
	});
}
