/**
 * Settings → Identity: the `update` action that edits an existing provider.
 * Runs against the real schema.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/server/auth/step-up', async (importActual) => ({
	...(await importActual<typeof import('$lib/server/auth/step-up')>()),
	stepUpSatisfied: vi.fn(async () => true),
}));

import { actions } from './+page.server';
import { stepUpSatisfied } from '$lib/server/auth/step-up';
import { seedTestTeam, useTestTransaction } from '../../../../../tests/helpers/db';
import {
	createIdentityProvider,
	getEnabledProviderById,
	listIdentityProviders,
} from '$lib/server/services/identity-providers';
import type { Capability } from '$lib/server/policies/capabilities';

let counter = 0;

describe('Settings → Identity: update action', () => {
	const { getDb } = useTestTransaction();

	async function seed(type: 'oidc' | 'saml' = 'oidc') {
		const db = getDb();
		const domain = `page-${++counter}.identity.example`;
		const { team, user } = await seedTestTeam(`idp-page-${counter}`, db);
		const provider = await createIdentityProvider(
			db,
			{ userId: user.id, teamId: team.id, isSystemAdmin: true, capabilities: new Set() },
			{
				type,
				displayName: 'Before',
				config:
					type === 'oidc'
						? {
								issuer: 'https://idp.example.com',
								clientId: 'client-1',
								clientSecret: 'stored',
							}
						: {
								idpEntityId: 'https://idp.example.com/entity',
								idpSsoUrl: 'https://idp.example.com/sso',
								idpCertPem:
									'-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----',
							},
				enabled: true,
				allowedDomains: [domain],
			}
		);
		return { db, team, user, provider, domain };
	}

	function submit(
		ctx: Awaited<ReturnType<typeof seed>>,
		fields: Record<string, string>,
		capabilities: Capability[] = ['settings.team_edit']
	) {
		const body = new FormData();
		for (const [name, value] of Object.entries(fields)) body.set(name, value);
		return actions.update!({
			request: new Request('http://localhost/settings/admin/identity', {
				method: 'POST',
				body,
			}),
			locals: {
				db: ctx.db,
				user: {
					id: ctx.user.id,
					teamId: ctx.team.id,
					email: ctx.user.email,
					isSystemAdmin: false,
				},
				session: { id: 'sess-identity', userId: ctx.user.id },
				capabilities: new Set<Capability>(capabilities),
			},
			cookies: { get: () => undefined },
			getClientAddress: () => '203.0.113.40',
		} as unknown as Parameters<NonNullable<typeof actions.update>>[0]);
	}

	it('should save an OIDC provider and keep the secret the form did not send', async () => {
		const ctx = await seed();

		const result = await submit(ctx, {
			id: ctx.provider.id,
			displayName: 'After',
			issuer: 'https://idp.example.com',
			clientId: 'client-2',
			clientSecret: '',
			scope: '',
			allowedDomains: `${ctx.domain}, extra-${ctx.domain}`,
			autoProvision: 'true',
			defaultGroup: 'Members',
		});

		expect(result).toEqual({ updated: true });
		const [listed] = await listIdentityProviders(ctx.db, ctx.team.id);
		expect(listed).toMatchObject({
			displayName: 'After',
			enabled: true,
			allowedDomains: [ctx.domain, `extra-${ctx.domain}`],
			autoProvision: true,
			defaultGroup: 'Members',
		});
		const stored = await getEnabledProviderById(ctx.db, ctx.provider.id, 'oidc');
		expect(stored!.config).toMatchObject({ clientId: 'client-2', clientSecret: 'stored' });
	});

	it('should save a SAML provider', async () => {
		const ctx = await seed('saml');

		const result = await submit(ctx, {
			id: ctx.provider.id,
			displayName: 'SAML after',
			idpEntityId: 'https://idp.example.com/entity',
			idpSsoUrl: 'https://idp.example.com/sso2',
			idpCertPem: '-----BEGIN CERTIFICATE-----\nBBBB\n-----END CERTIFICATE-----',
			nameIdFormat: 'persistent',
			emailAttribute: 'mail',
			allowedDomains: ctx.domain,
			autoProvision: 'false',
			defaultGroup: 'Viewers',
		});

		expect(result).toEqual({ updated: true });
		const stored = await getEnabledProviderById(ctx.db, ctx.provider.id, 'saml');
		expect(stored!.config).toMatchObject({
			idpSsoUrl: 'https://idp.example.com/sso2',
			nameIdFormat: 'persistent',
			emailAttribute: 'mail',
		});
	});

	it('should report a rule violation instead of saving', async () => {
		const ctx = await seed();

		const result = await submit(ctx, {
			id: ctx.provider.id,
			displayName: 'After',
			issuer: 'https://login.microsoftonline.com/common/v2.0',
			clientId: 'client-1',
			allowedDomains: ctx.domain,
		});

		expect(result).toMatchObject({
			error: expect.stringMatching(/single Microsoft Entra tenant/),
		});
		const [listed] = await listIdentityProviders(ctx.db, ctx.team.id);
		expect(listed?.displayName).toBe('Before');
	});

	it('should refuse a caller without the team settings capability', async () => {
		const ctx = await seed();

		const result = await submit(ctx, { id: ctx.provider.id, displayName: 'After' }, []);

		expect(result).toEqual({ error: 'Insufficient permissions' });
	});

	it('should ask for a step-up before saving', async () => {
		const ctx = await seed();
		vi.mocked(stepUpSatisfied).mockResolvedValueOnce(false);

		const result = await submit(ctx, { id: ctx.provider.id, displayName: 'After' });

		expect(result).toMatchObject({ stepUpRequired: true });
		const [listed] = await listIdentityProviders(ctx.db, ctx.team.id);
		expect(listed?.displayName).toBe('Before');
	});

	it('should read a checkbox the way the browser posts it', async () => {
		const ctx = await seed();
		const fields = {
			id: ctx.provider.id,
			displayName: 'After',
			issuer: 'https://idp.example.com',
			clientId: 'client-1',
			allowedDomains: ctx.domain,
			defaultGroup: 'Viewers',
		};

		// Checked: the field is sent with its value. Unchecked: it is not sent at all.
		expect(await submit(ctx, { ...fields, autoProvision: 'true' })).toEqual({ updated: true });
		expect((await listIdentityProviders(ctx.db, ctx.team.id))[0]?.autoProvision).toBe(true);

		expect(await submit(ctx, fields)).toEqual({ updated: true });
		expect((await listIdentityProviders(ctx.db, ctx.team.id))[0]?.autoProvision).toBe(false);
	});
});
