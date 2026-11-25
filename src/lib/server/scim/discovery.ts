import { appBaseUrl } from '#lib/server/auth/oauth-helpers.ts';
import { SCIM_USER_SCHEMA, SCIM_GROUP_SCHEMA } from './http';

/** SCIM base URL, e.g. `https://app.example.com/scim/v2`. */
export function scimBaseUrl(): string {
	return `${appBaseUrl()}/scim/v2`;
}

/** ServiceProviderConfig (RFC 7643 §5) — advertises supported features. */
export function serviceProviderConfig(): Record<string, unknown> {
	return {
		schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
		documentationUri: `${appBaseUrl()}/docs`,
		patch: { supported: true },
		bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
		filter: { supported: true, maxResults: 100 },
		changePassword: { supported: false },
		sort: { supported: false },
		etag: { supported: true },
		authenticationSchemes: [
			{
				type: 'oauthbearertoken',
				name: 'OAuth Bearer Token',
				description: 'Authentication via a per-team SCIM bearer token.',
				primary: true,
			},
		],
		meta: {
			resourceType: 'ServiceProviderConfig',
			location: `${scimBaseUrl()}/ServiceProviderConfig`,
		},
	};
}

/** ResourceTypes (RFC 7643 §6) — the User and Group resource types. */
export function resourceTypes(): Record<string, unknown>[] {
	const base = scimBaseUrl();
	return [
		{
			schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'],
			id: 'User',
			name: 'User',
			endpoint: '/Users',
			schema: SCIM_USER_SCHEMA,
			meta: { resourceType: 'ResourceType', location: `${base}/ResourceTypes/User` },
		},
		{
			schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'],
			id: 'Group',
			name: 'Group',
			endpoint: '/Groups',
			schema: SCIM_GROUP_SCHEMA,
			meta: { resourceType: 'ResourceType', location: `${base}/ResourceTypes/Group` },
		},
	];
}

/** Schemas (RFC 7643 §7) — core User + Group attribute definitions. */
export function schemas(): Record<string, unknown>[] {
	const attr = (
		name: string,
		type = 'string',
		extra: Record<string, unknown> = {}
	): Record<string, unknown> => ({
		name,
		type,
		multiValued: false,
		required: false,
		caseExact: false,
		mutability: 'readWrite',
		returned: 'default',
		uniqueness: 'none',
		...extra,
	});
	return [
		{
			id: SCIM_USER_SCHEMA,
			name: 'User',
			description: 'User Account',
			attributes: [
				attr('userName', 'string', { required: true, uniqueness: 'server' }),
				attr('displayName'),
				{
					...attr('name', 'complex'),
					subAttributes: [attr('givenName'), attr('familyName'), attr('formatted')],
				},
				{
					...attr('emails', 'complex', { multiValued: true }),
					subAttributes: [attr('value'), attr('primary', 'boolean')],
				},
				attr('active', 'boolean'),
				attr('externalId'),
			],
			meta: {
				resourceType: 'Schema',
				location: `${scimBaseUrl()}/Schemas/${SCIM_USER_SCHEMA}`,
			},
		},
		{
			id: SCIM_GROUP_SCHEMA,
			name: 'Group',
			description: 'Group',
			attributes: [
				attr('displayName', 'string', { required: true }),
				{
					...attr('members', 'complex', { multiValued: true }),
					subAttributes: [attr('value'), attr('display')],
				},
			],
			meta: {
				resourceType: 'Schema',
				location: `${scimBaseUrl()}/Schemas/${SCIM_GROUP_SCHEMA}`,
			},
		},
	];
}
