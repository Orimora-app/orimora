/**
 * Settings → Identity: the `update` action that edits an existing provider.
 * Runs against the real schema.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('#lib/server/auth/step-up.ts', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/auth/step-up.ts')>()),
	stepUpChallenge: vi.fn(async () => null),
}));

import { actions } from './+page.server';
import { stepUpChallenge } from '#lib/server/auth/step-up.ts';
import { seedTestTeam, useTestTransaction } from '../../../../../tests/helpers/db';
import {
	createIdentityProvider,
	getEnabledProviderById,
	listIdentityProviders,
} from '#lib/server/services/identity-providers.ts';
import { auditEvents } from '#lib/server/db/schema/index.ts';
import { eq } from 'drizzle-orm';
import type { Capability } from '#lib/server/policies/capabilities.ts';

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
		capabilities: Capability[] = ['settings.team_edit'],
		action: 'update' | 'toggle' | 'delete' | 'createOidc' = 'update'
	) {
		const body = new FormData();
		for (const [name, value] of Object.entries(fields)) body.set(name, value);
		return actions[action]!({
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
		} as never);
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
		const challenge = {
			stepUpRequired: true as const,
			stepUpFactors: { totp: false, passkey: true },
		};
		vi.mocked(stepUpChallenge).mockResolvedValueOnce(challenge);

		const result = await submit(ctx, { id: ctx.provider.id, displayName: 'After' });

		// A failure, so the form keeps its values for the retry, with the factors
		// the page may offer.
		expect(result).toMatchObject({ status: 403, data: challenge });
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

	it('should leave an audit entry for adding, switching and removing a provider', async () => {
		const ctx = await seed();
		const caps: Capability[] = ['settings.team_edit'];

		expect(
			await submit(
				ctx,
				{
					displayName: 'Second',
					issuer: 'https://second-idp.example.com',
					clientId: 'client-2',
					clientSecret: 'secret-2',
					allowedDomains: `second-${ctx.domain}`,
				},
				caps,
				'createOidc'
			)
		).toEqual({ created: true });
		expect(
			await submit(ctx, { id: ctx.provider.id, enabled: 'false' }, caps, 'toggle')
		).toEqual({ toggled: true });
		expect(await submit(ctx, { id: ctx.provider.id }, caps, 'delete')).toEqual({
			deleted: true,
		});

		const trail = await ctx.db
			.select({
				action: auditEvents.action,
				ip: auditEvents.ipAddress,
				actor: auditEvents.actorId,
			})
			.from(auditEvents)
			.where(eq(auditEvents.teamId, ctx.team.id))
			// `created_at` is the start of the transaction, which is the same for
			// all three rows inside a test; `seq` is the order they were written in.
			.orderBy(auditEvents.seq);
		expect(trail.map((entry) => entry.action)).toEqual([
			'identity_provider.create',
			'identity_provider.disable',
			'identity_provider.delete',
		]);
		expect(
			trail.every((entry) => entry.ip === '203.0.113.40' && entry.actor === ctx.user.id)
		).toBe(true);
	});
});
