import { redirect, error, fail } from '@sveltejs/kit';
import type { PageServerLoad, Actions } from './$types';
import { can } from '#lib/server/policies/index.ts';
import { capabilityUserFromLocals, toServiceActor, mapAppError } from '#lib/server/api-helpers.ts';
import {
	listIdentityProviders,
	type OidcProviderConfig,
	type SamlProviderConfig,
} from '#lib/server/services/identity-providers.ts';
import { IdentityProviderError } from '#lib/server/services/identity-provider-validation.ts';
import {
	addIdentityProvider,
	editIdentityProvider,
	removeIdentityProvider,
	setIdentityProviderEnabled,
	type AdminContext,
} from '#lib/server/services/identity-provider-admin.ts';
import {
	listScimTokens,
	createScimToken,
	revokeScimToken,
} from '#lib/server/services/scim-tokens.ts';
import { logAuditEvent } from '#lib/server/services/audit.ts';
import { scimBaseUrl } from '#lib/server/scim/discovery.ts';
import { stepUpChallenge } from '#lib/server/auth/step-up.ts';
import type { ProvisionableGroup } from '#lib/server/db/schema/index.ts';
import type { RequestEvent } from './$types';

/**
 * E2.6: `null` when the caller may proceed, otherwise the failure to return.
 * A failure (not a plain result) keeps the submitted form's values, so the page
 * can send the same form again once the user has re-verified.
 */
async function stepUpGuard(event: RequestEvent) {
	const challenge = await stepUpChallenge(event);
	return challenge ? fail(403, challenge) : null;
}

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user?.teamId) redirect(303, '/onboarding');
	const cu = capabilityUserFromLocals(locals);
	if (!can(cu, 'settings.team_edit')) error(403, 'Admin access required');

	return {
		providers: await listIdentityProviders(locals.db, locals.user.teamId),
		scimTokens: await listScimTokens(locals.db, locals.user.teamId),
		scimBaseUrl: scimBaseUrl(),
	};
};

function parseDomains(raw: string | null): string[] | null {
	if (!raw) return null;
	const list = raw
		.split(',')
		.map((d) => d.trim().toLowerCase())
		.filter(Boolean);
	return list.length > 0 ? list : null;
}

/** Where the request came from, for the audit entry of a provider change. */
function adminContext(event: RequestEvent): AdminContext {
	return { ipAddress: event.getClientAddress() };
}

function parseNameIdFormat(raw: string | undefined): SamlProviderConfig['nameIdFormat'] {
	return raw === 'persistent' || raw === 'unspecified' ? raw : 'emailAddress';
}

/** The fields of `ProviderAccessFields.svelte`; the service validates the group. */
function parseAccess(form: FormData) {
	return {
		enabled: form.get('enabled') === 'true',
		allowedDomains: parseDomains(form.get('allowedDomains') as string | null),
		autoProvision: form.get('autoProvision') === 'true',
		defaultGroup: (form.get('defaultGroup') as ProvisionableGroup | null) ?? undefined,
	};
}

export const actions: Actions = {
	createOidc: async (event) => {
		const { locals, request } = event;
		const cu = capabilityUserFromLocals(locals);
		if (!can(cu, 'settings.team_edit')) return { error: 'Insufficient permissions' };
		const stepUp = await stepUpGuard(event);
		if (stepUp) return stepUp;
		const form = await request.formData();
		const config: OidcProviderConfig = {
			issuer: (form.get('issuer') as string)?.trim() ?? '',
			clientId: (form.get('clientId') as string)?.trim() ?? '',
			clientSecret: (form.get('clientSecret') as string)?.trim() ?? '',
			scope: (form.get('scope') as string)?.trim() || undefined,
		};
		try {
			await addIdentityProvider(
				locals.db,
				toServiceActor(event),
				{
					type: 'oidc',
					displayName: (form.get('displayName') as string)?.trim() ?? '',
					config,
					...parseAccess(form),
				},
				adminContext(event)
			);
			return { created: true };
		} catch (err) {
			if (err instanceof IdentityProviderError) return { error: err.message };
			const denied = mapAppError(err, event);
			if (denied) return { error: denied.message };
			throw err;
		}
	},

	createSaml: async (event) => {
		const { locals, request } = event;
		const cu = capabilityUserFromLocals(locals);
		if (!can(cu, 'settings.team_edit')) return { error: 'Insufficient permissions' };
		const stepUp = await stepUpGuard(event);
		if (stepUp) return stepUp;
		const form = await request.formData();
		const config: SamlProviderConfig = {
			idpEntityId: (form.get('idpEntityId') as string)?.trim() ?? '',
			idpSsoUrl: (form.get('idpSsoUrl') as string)?.trim() ?? '',
			idpCertPem: (form.get('idpCertPem') as string)?.trim() ?? '',
			emailAttribute: (form.get('emailAttribute') as string)?.trim() || undefined,
			nameIdFormat: parseNameIdFormat((form.get('nameIdFormat') as string)?.trim()),
		};
		try {
			await addIdentityProvider(
				locals.db,
				toServiceActor(event),
				{
					type: 'saml',
					displayName: (form.get('displayName') as string)?.trim() ?? '',
					config,
					...parseAccess(form),
				},
				adminContext(event)
			);
			return { created: true };
		} catch (err) {
			if (err instanceof IdentityProviderError) return { error: err.message };
			const denied = mapAppError(err, event);
			if (denied) return { error: denied.message };
			throw err;
		}
	},

	toggle: async (event) => {
		const { locals, request } = event;
		const cu = capabilityUserFromLocals(locals);
		if (!can(cu, 'settings.team_edit')) return { error: 'Insufficient permissions' };
		const stepUp = await stepUpGuard(event);
		if (stepUp) return stepUp;
		const form = await request.formData();
		const id = form.get('id') as string;
		if (!id) return { error: 'Missing provider id' };
		try {
			const enabled = form.get('enabled') === 'true';
			const actor = toServiceActor(event);
			const found = await setIdentityProviderEnabled(
				locals.db,
				actor,
				id,
				enabled,
				adminContext(event)
			);
			return found ? { toggled: true } : { error: 'Provider not found' };
		} catch (err) {
			const denied = mapAppError(err, event);
			if (denied) return { error: denied.message };
			throw err;
		}
	},

	update: async (event) => {
		const { locals, request } = event;
		const cu = capabilityUserFromLocals(locals);
		if (!can(cu, 'settings.team_edit')) return { error: 'Insufficient permissions' };
		const stepUp = await stepUpGuard(event);
		if (stepUp) return stepUp;
		const form = await request.formData();
		const id = form.get('id') as string;
		if (!id) return { error: 'Missing provider id' };
		const text = (name: string) => ((form.get(name) as string | null) ?? '').trim();
		// Which connection fields the form carries tells the provider type; the
		// service merges them into the stored config and keeps what is not sent.
		const config = form.has('issuer')
			? {
					issuer: text('issuer'),
					clientId: text('clientId'),
					clientSecret: text('clientSecret'),
					scope: text('scope') || undefined,
				}
			: {
					idpEntityId: text('idpEntityId'),
					idpSsoUrl: text('idpSsoUrl'),
					idpCertPem: text('idpCertPem'),
					emailAttribute: text('emailAttribute') || undefined,
					nameIdFormat: parseNameIdFormat(text('nameIdFormat')),
				};
		const { enabled: _enabled, ...access } = parseAccess(form);
		try {
			const updated = await editIdentityProvider(
				locals.db,
				toServiceActor(event),
				id,
				{ displayName: text('displayName'), config, ...access },
				adminContext(event)
			);
			return updated ? { updated: true } : { error: 'Provider not found' };
		} catch (err) {
			const denied = mapAppError(err, event);
			if (denied) return { error: denied.message };
			throw err;
		}
	},

	delete: async (event) => {
		const { locals, request } = event;
		const cu = capabilityUserFromLocals(locals);
		if (!can(cu, 'settings.team_edit')) return { error: 'Insufficient permissions' };
		const stepUp = await stepUpGuard(event);
		if (stepUp) return stepUp;
		const form = await request.formData();
		const id = form.get('id') as string;
		if (!id) return { error: 'Missing provider id' };
		try {
			await removeIdentityProvider(locals.db, toServiceActor(event), id, adminContext(event));
			return { deleted: true };
		} catch (err) {
			const denied = mapAppError(err, event);
			if (denied) return { error: denied.message };
			throw err;
		}
	},

	createScimToken: async (event) => {
		const { locals, request } = event;
		const cu = capabilityUserFromLocals(locals);
		if (!can(cu, 'settings.team_edit') || !locals.user?.teamId) {
			return { error: 'Insufficient permissions' };
		}
		const stepUp = await stepUpGuard(event);
		if (stepUp) return stepUp;
		const form = await request.formData();
		const name = ((form.get('name') as string) ?? '').trim() || 'SCIM token';
		const created = await createScimToken(locals.db, locals.user.teamId, name, locals.user.id);
		// A3-M-11: token lifecycle is a human admin action — record the real actor.
		await logAuditEvent(locals.db, {
			teamId: locals.user.teamId,
			actorId: locals.user.id,
			action: 'scim.token.create',
			resourceType: 'scim_token',
			resourceId: created.id,
			metadata: { name: created.name, tokenPrefix: created.tokenPrefix },
			ipAddress: event.getClientAddress(),
			severity: 'warning',
		});
		// The raw token is returned ONCE for the admin to copy.
		return { scimTokenCreated: { name: created.name, token: created.token } };
	},

	revokeScimToken: async (event) => {
		const { locals, request } = event;
		const cu = capabilityUserFromLocals(locals);
		if (!can(cu, 'settings.team_edit') || !locals.user?.teamId) {
			return { error: 'Insufficient permissions' };
		}
		const stepUp = await stepUpGuard(event);
		if (stepUp) return stepUp;
		const form = await request.formData();
		const id = form.get('id') as string;
		if (!id) return { error: 'Missing token id' };
		await revokeScimToken(locals.db, locals.user.teamId, id);
		await logAuditEvent(locals.db, {
			teamId: locals.user.teamId,
			actorId: locals.user.id,
			action: 'scim.token.revoke',
			resourceType: 'scim_token',
			resourceId: id,
			ipAddress: event.getClientAddress(),
			severity: 'warning',
		});
		return { scimTokenRevoked: true };
	},
};
