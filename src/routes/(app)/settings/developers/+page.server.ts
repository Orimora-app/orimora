import { fail, redirect } from '@sveltejs/kit';
import { z } from 'zod';
import type { PageServerLoad, Actions } from './$types';
import {
	createApiKey,
	listApiKeys,
	revokeApiKey,
	validateScopes,
} from '#lib/server/services/api-keys.ts';
import {
	createWebhook,
	updateWebhook,
	listWebhooks,
	deleteWebhook,
	toggleWebhook,
} from '#lib/server/services/webhooks.ts';
import { SsrfError } from '#lib/server/utils/ssrf.ts';
import { logAuditEvent } from '#lib/server/services/audit.ts';
import {
	isMcpEnabled,
	setMcpEnabled,
	getBrainCollections,
	setBrainCollections,
} from '#lib/server/services/teams.ts';
import { listCollectionsVisibleTo } from '#lib/server/services/collections.ts';
import { listTeamUsers } from '#lib/server/services/users.ts';
import { listOwnershipTransfers } from '#lib/server/services/api-key-ownership.ts';
import { listAuthorizedApps, revokeAuthorizedApp } from '#lib/server/auth/oauth/consents-admin.ts';
import { isMcpOAuthEnabled } from '#lib/server/config.ts';
import {
	WEBHOOK_EVENTS,
	API_KEY_SCOPES,
	API_KEY_ACCESS_LEVELS,
	type ApiKeyScope,
} from '#lib/server/db/schema/index.ts';
import { config } from '#lib/server/config.ts';
import { can } from '#lib/server/policies/index.ts';
import { capabilityUserFromLocals } from '#lib/server/api-helpers.ts';
import { stepUpChallenge } from '#lib/server/auth/step-up.ts';
import { createApiKeyWithCollectionAccess } from '#lib/server/services/api-key-grants.ts';

/** Form field prefix of the per-collection access selects: `collection:<uuid>`. */
const COLLECTION_FIELD = 'collection:';

const CreateKeySchema = z.object({
	name: z.string().trim().min(1).max(100),
	accessMode: z.enum(['all', 'selected']),
	collectionScopes: z
		.array(z.object({ collectionId: z.string().uuid(), access: z.enum(API_KEY_ACCESS_LEVELS) }))
		.max(1000),
});

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user?.teamId) redirect(303, '/onboarding');

	const cu = capabilityUserFromLocals(locals);
	const canWebhook = can(cu, 'developer.webhook');
	const canMcp = can(cu, 'developer.mcp');

	const ownershipActor = {
		userId: locals.user.id,
		teamId: locals.user.teamId,
		isSystemAdmin: locals.user.isSystemAdmin ?? false,
		capabilities: locals.capabilities ?? new Set(),
	};

	const oauthEnabled = isMcpOAuthEnabled();
	const [apiKeys, webhooks, mcpEnabled, brain, collections, authorizedApps, members, transfers] =
		await Promise.all([
			listApiKeys(locals.db, locals.user.id, locals.user.teamId),
			canWebhook ? listWebhooks(locals.db, locals.user.teamId) : Promise.resolve([]),
			canMcp ? isMcpEnabled(locals.db, locals.user.teamId) : Promise.resolve(false),
			canMcp
				? getBrainCollections(locals.db, locals.user.teamId)
				: Promise.resolve({ inboxCollectionId: null, journalCollectionId: null }),
			// Only what the user may see: the brain setup and the key's collection
			// access offer nothing else (a key cannot be given more, api-key-grants.ts).
			listCollectionsVisibleTo(locals.db, ownershipActor),
			canMcp && oauthEnabled
				? listAuthorizedApps(locals.db, locals.user.id)
				: Promise.resolve([] as Awaited<ReturnType<typeof listAuthorizedApps>>),
			listTeamUsers(locals.db, locals.user.teamId),
			listOwnershipTransfers(locals.db, ownershipActor),
		]);

	// E7: recipient picker — other team members (the service rejects self anyway).
	const teamMembers = members
		.filter((u) => u.id !== locals.user!.id)
		.map((u) => ({ id: u.id, name: u.name }));

	return {
		apiKeys,
		webhooks,
		webhookEvents: WEBHOOK_EVENTS,
		availableScopes: API_KEY_SCOPES,
		mcpEnabled,
		mcpEndpoint: `${config.appUrl}/api/mcp`,
		brainCollections: brain,
		availableCollections: canMcp
			? collections.map((c) => ({ id: c.id, name: c.name, icon: c.icon }))
			: [],
		grantableCollections: collections.map((c) => ({ id: c.id, name: c.name, icon: c.icon })),
		canWebhook,
		canMcp,
		oauthEnabled,
		authorizedApps,
		teamMembers,
		incomingTransfers: transfers.incoming,
		outgoingTransfers: transfers.outgoing,
	};
};

export const actions: Actions = {
	createApiKey: async (event) => {
		const { request, locals } = event;
		// F-10-007: capability gate — only users with developer.api_key may create keys.
		const cu = capabilityUserFromLocals(locals);
		const user = locals.user;
		if (!user?.teamId || !can(cu, 'developer.api_key')) {
			return fail(403, { apiKeyError: 'forbidden' as const });
		}
		// E2.6: creating a long-lived credential requires a recent step-up. A
		// failure (not a plain result) keeps what was typed, so the page can send
		// the same form again once the user has re-verified.
		const challenge = await stepUpChallenge(event);
		if (challenge) return fail(403, challenge);

		const formData = await request.formData();
		const parsed = CreateKeySchema.safeParse({
			name: formData.get('name') ?? '',
			accessMode: formData.get('accessMode') ?? 'all',
			collectionScopes: [...formData.entries()]
				.filter(([field]) => field.startsWith(COLLECTION_FIELD))
				.map(([field, access]) => ({
					collectionId: field.slice(COLLECTION_FIELD.length),
					access,
				})),
		});
		if (!parsed.success) {
			const nameInvalid = parsed.error.issues.some((issue) => issue.path[0] === 'name');
			return fail(400, {
				apiKeyError: nameInvalid ? ('name_required' as const) : ('invalid' as const),
			});
		}

		const rawScopes = formData.getAll('scopes') as string[];
		const scopes: ApiKeyScope[] =
			rawScopes.length > 0 && validateScopes(rawScopes) ? rawScopes : ['read', 'write'];
		const { name, accessMode } = parsed.data;

		let key;
		let collectionCount: number | null = null;
		if (accessMode === 'selected') {
			const grants = parsed.data.collectionScopes.filter((s) => s.access !== 'none');
			// A key limited to nothing reaches nothing: ask for a choice instead.
			if (grants.length === 0) return fail(400, { apiKeyError: 'no_collections' as const });
			const created = await createApiKeyWithCollectionAccess(
				locals.db,
				{
					userId: user.id,
					teamId: user.teamId,
					isSystemAdmin: user.isSystemAdmin ?? false,
				},
				{ name, scopes, collectionScopes: grants }
			);
			if (!created.ok) return fail(403, { apiKeyError: 'collection_not_allowed' as const });
			key = created.key;
			collectionCount = grants.length;
		} else {
			key = await createApiKey(locals.db, user.id, user.teamId, name, scopes);
		}

		// F-06-001: audit trail for the long-lived credential, as on the JSON route.
		// Never the token itself, only its non-sensitive prefix.
		await logAuditEvent(locals.db, {
			teamId: user.teamId,
			actorId: user.id,
			action: 'api_key.create',
			resourceType: 'api_key',
			resourceId: key.id,
			metadata: {
				name: key.name,
				scopes: key.scopes,
				keyPrefix: key.keyPrefix,
				restrictedMode: accessMode === 'selected',
				...(collectionCount !== null ? { collectionCount } : {}),
			},
			ipAddress: event.getClientAddress(),
		}).catch(() => {});

		return { apiKeySuccess: true, newToken: key.token, newKeyName: key.name };
	},

	revokeApiKey: async ({ request, locals }) => {
		// F-10-008: capability gate — only users with developer.api_key may revoke keys.
		const cu = capabilityUserFromLocals(locals);
		const teamId = locals.user?.teamId;
		if (!teamId || !can(cu, 'developer.api_key'))
			return { apiKeyError: 'Insufficient permissions' };
		const formData = await request.formData();
		const id = formData.get('id') as string;
		if (!id) return { apiKeyError: 'Missing key ID' };

		await revokeApiKey(locals.db, id, locals.user!.id, teamId);
		return { apiKeyRevoked: true };
	},

	createWebhook: async ({ request, locals }) => {
		const cu = capabilityUserFromLocals(locals);
		if (!can(cu, 'developer.webhook') || !locals.user?.teamId)
			return { webhookError: 'Insufficient permissions' };
		const formData = await request.formData();
		const name = (formData.get('name') as string)?.trim();
		const url = (formData.get('url') as string)?.trim();
		const events = formData.getAll('events') as string[];

		if (!name || !url) return { webhookError: 'Name and URL are required' };
		if (!URL.canParse?.(url) && !/^https?:\/\/.+/.test(url)) {
			return { webhookError: 'Invalid URL' };
		}
		if (events.length === 0) return { webhookError: 'Select at least one event' };

		let wh: Awaited<ReturnType<typeof createWebhook>>;
		try {
			wh = await createWebhook(locals.db, locals.user.teamId, locals.user.id, {
				name,
				url,
				events: events as (typeof WEBHOOK_EVENTS)[number][],
			});
		} catch (err) {
			if (err instanceof SsrfError) return { webhookError: `URL rejected: ${err.message}` };
			throw err;
		}

		// F-06-005: audit trail for webhook creation.
		await logAuditEvent(locals.db, {
			teamId: locals.user.teamId,
			actorId: locals.user.id,
			action: 'webhook.create',
			resourceType: 'webhook',
			resourceId: wh.id,
			metadata: { name: wh.name, url: wh.url },
		}).catch(() => {});

		return { webhookSuccess: true, webhookSecret: wh.secret, webhookName: wh.name };
	},

	updateWebhook: async ({ request, locals }) => {
		const cu = capabilityUserFromLocals(locals);
		if (!can(cu, 'developer.webhook') || !locals.user?.teamId)
			return { webhookError: 'Insufficient permissions' };
		const formData = await request.formData();
		const id = (formData.get('id') as string)?.trim();
		const name = (formData.get('name') as string | null)?.trim() || undefined;
		const url = (formData.get('url') as string | null)?.trim() || undefined;
		const eventsRaw = formData.getAll('events') as string[];
		const events = eventsRaw.length > 0 ? eventsRaw : undefined;

		if (!id) return { webhookError: 'Missing webhook ID' };
		if (url && !URL.canParse?.(url) && !/^https?:\/\/.+/.test(url)) {
			return { webhookError: 'Invalid URL' };
		}

		let updated: Awaited<ReturnType<typeof updateWebhook>>;
		try {
			updated = await updateWebhook(locals.db, id, locals.user.teamId, {
				name,
				url,
				events: events as (typeof WEBHOOK_EVENTS)[number][] | undefined,
			});
		} catch (err) {
			if (err instanceof SsrfError) return { webhookError: `URL rejected: ${err.message}` };
			throw err;
		}

		if (!updated) return { webhookError: 'Webhook not found' };

		// F-06-005: audit trail for webhook update.
		await logAuditEvent(locals.db, {
			teamId: locals.user.teamId,
			actorId: locals.user.id,
			action: 'webhook.update',
			resourceType: 'webhook',
			resourceId: id,
			metadata: {
				updatedFields: [name && 'name', url && 'url', events && 'events'].filter(Boolean),
			},
		}).catch(() => {});

		return { webhookUpdated: true };
	},

	deleteWebhook: async ({ request, locals }) => {
		const cu = capabilityUserFromLocals(locals);
		if (!can(cu, 'developer.webhook')) return { webhookError: 'Insufficient permissions' };
		const formData = await request.formData();
		const id = formData.get('id') as string;
		if (!id) return { webhookError: 'Missing webhook ID' };
		await deleteWebhook(locals.db, id, locals.user!.teamId!);

		// F-06-005: audit trail for webhook deletion.
		await logAuditEvent(locals.db, {
			teamId: locals.user!.teamId!,
			actorId: locals.user!.id,
			action: 'webhook.delete',
			resourceType: 'webhook',
			resourceId: id,
		}).catch(() => {});

		return { webhookDeleted: true };
	},

	toggleWebhook: async ({ request, locals }) => {
		const cu = capabilityUserFromLocals(locals);
		if (!can(cu, 'developer.webhook')) return { webhookError: 'Insufficient permissions' };
		const formData = await request.formData();
		const id = formData.get('id') as string;
		const enabled = formData.get('enabled') === 'true';
		if (!id) return { webhookError: 'Missing webhook ID' };
		await toggleWebhook(locals.db, id, locals.user!.teamId!, enabled);

		// F-06-005: audit trail for webhook toggle (enable/disable).
		await logAuditEvent(locals.db, {
			teamId: locals.user!.teamId!,
			actorId: locals.user!.id,
			action: 'webhook.toggle',
			resourceType: 'webhook',
			resourceId: id,
			metadata: { enabled },
		}).catch(() => {});

		return { webhookToggled: true };
	},

	toggleMcp: async ({ request, locals }) => {
		const cu = capabilityUserFromLocals(locals);
		if (!can(cu, 'developer.mcp') || !locals.user?.teamId)
			return { mcpError: 'Insufficient permissions' };
		const formData = await request.formData();
		const enabled = formData.get('enabled') === 'true';
		await setMcpEnabled(locals.db, locals.user.teamId, enabled);
		return { mcpToggled: true, mcpEnabled: enabled };
	},

	revokeAuthorizedApp: async ({ request, locals }) => {
		const cu = capabilityUserFromLocals(locals);
		if (!can(cu, 'developer.mcp') || !locals.user?.id)
			return { authorizedAppError: 'Insufficient permissions' };
		const formData = await request.formData();
		const clientId = (formData.get('clientId') as string)?.trim();
		if (!clientId) return { authorizedAppError: 'Missing client ID' };

		await revokeAuthorizedApp(locals.db, locals.user.id, clientId);
		await logAuditEvent(locals.db, {
			teamId: locals.user.teamId!,
			actorId: locals.user.id,
			action: 'oauth.app_revoked',
			resourceType: 'oauth_client',
			// resource_id is uuid-typed; OAuth client_id is a base64url string → metadata.
			metadata: { clientId },
		}).catch(() => {});
		return { authorizedAppRevoked: true };
	},

	updateBrainCollections: async ({ request, locals }) => {
		const cu = capabilityUserFromLocals(locals);
		if (!can(cu, 'developer.mcp') || !locals.user?.teamId)
			return { brainError: 'Insufficient permissions' };
		const formData = await request.formData();
		const inboxRaw = (formData.get('inboxCollectionId') as string | null) ?? '';
		const journalRaw = (formData.get('journalCollectionId') as string | null) ?? '';
		const next = await setBrainCollections(locals.db, locals.user.teamId, {
			inboxCollectionId: inboxRaw === '' ? null : inboxRaw,
			journalCollectionId: journalRaw === '' ? null : journalRaw,
		});
		return { brainSaved: true, brainCollections: next };
	},
};
