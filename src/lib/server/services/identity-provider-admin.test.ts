import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
	addIdentityProvider,
	editIdentityProvider,
	removeIdentityProvider,
	setIdentityProviderEnabled,
} from './identity-provider-admin';
import {
	createIdentityProvider,
	deleteIdentityProvider,
	getEnabledProviderById,
	listIdentityProviders,
	type OidcProviderConfig,
	type SamlProviderConfig,
} from './identity-providers';
import { IdentityProviderError } from './identity-provider-validation';
import { AccessDeniedError, type ServiceActor } from './access-control';
import { auditEvents, userIdentities } from '#lib/server/db/schema/index.ts';
import { userIdentityRepository } from '#lib/server/repositories/userIdentityRepository.ts';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';

const OIDC: OidcProviderConfig = {
	issuer: 'https://idp.example.com',
	clientId: 'client-abc',
	clientSecret: 'super-secret-value',
	scope: 'openid email',
};
const SAML: SamlProviderConfig = {
	idpEntityId: 'https://idp.example.com/entity',
	idpSsoUrl: 'https://idp.example.com/sso',
	idpCertPem: '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----',
	spEntityId: 'https://sp.example.com/custom',
	nameIdFormat: 'persistent',
};

let counter = 0;

describe('editIdentityProvider', () => {
	const { getDb } = useTestTransaction();

	/** A team with an enabled provider and one member linked to it. */
	async function setup(label: string, type: 'oidc' | 'saml' = 'oidc') {
		const db = getDb();
		const domain = `${label}-${++counter}.edit.example`;
		const { team, user } = await seedTestTeam(`idp-edit-${label}-${counter}`, db);
		const admin: ServiceActor = {
			userId: user.id,
			teamId: team.id,
			isSystemAdmin: true,
			capabilities: new Set(),
		};
		const provider = await createIdentityProvider(db, admin, {
			type,
			displayName: 'Before',
			config: type === 'oidc' ? OIDC : SAML,
			enabled: true,
			allowedDomains: [domain],
		});
		await userIdentityRepository.link(db, {
			userId: user.id,
			issuerKey: `idp:${provider.id}`,
			subject: 'subject-1',
			emailAtLink: user.email,
		});
		return { db, team, admin, provider, domain };
	}

	async function linkCount(providerId: string): Promise<number> {
		const rows = await getDb()
			.select()
			.from(userIdentities)
			.where(eq(userIdentities.issuerKey, `idp:${providerId}`));
		return rows.length;
	}

	async function storedOidc(providerId: string): Promise<OidcProviderConfig> {
		const stored = await getEnabledProviderById(getDb(), providerId, 'oidc');
		return stored!.config as OidcProviderConfig;
	}

	it('should change the access settings and leave the connection alone', async () => {
		const { db, admin, provider, domain } = await setup('access');

		const updated = await editIdentityProvider(db, admin, provider.id, {
			displayName: 'After',
			allowedDomains: [domain, `second-${domain}`],
			autoProvision: true,
			defaultGroup: 'Editors',
		});

		expect(updated).toMatchObject({
			displayName: 'After',
			allowedDomains: [domain, `second-${domain}`],
			autoProvision: true,
			defaultGroup: 'Editors',
			enabled: true,
		});
		expect(await storedOidc(provider.id)).toEqual(OIDC);
		expect(await linkCount(provider.id)).toBe(1);
	});

	it('should keep the stored client secret when the form sends none', async () => {
		const { db, admin, provider } = await setup('keep-secret');

		await editIdentityProvider(db, admin, provider.id, {
			config: {
				issuer: OIDC.issuer,
				clientId: 'client-new',
				scope: 'openid',
				clientSecret: '',
			},
		});

		expect(await storedOidc(provider.id)).toEqual({
			issuer: OIDC.issuer,
			clientId: 'client-new',
			clientSecret: 'super-secret-value',
			scope: 'openid',
		});
		expect(await linkCount(provider.id)).toBe(1);
	});

	it('should replace the client secret when a new one is given', async () => {
		const { db, admin, provider } = await setup('new-secret');

		await editIdentityProvider(db, admin, provider.id, {
			config: { issuer: OIDC.issuer, clientId: OIDC.clientId, clientSecret: 'rotated' },
		});

		expect((await storedOidc(provider.id)).clientSecret).toBe('rotated');
	});

	it('should never hand the client secret to the admin UI', async () => {
		const { db, admin, provider } = await setup('redacted');

		const updated = await editIdentityProvider(db, admin, provider.id, {
			config: { issuer: OIDC.issuer, clientId: OIDC.clientId, clientSecret: 'rotated' },
		});
		const listed = await listIdentityProviders(db, admin.teamId);

		expect(JSON.stringify([updated, listed])).not.toMatch(/rotated|super-secret-value/);
		expect(listed[0]?.config).toEqual({
			issuer: OIDC.issuer,
			clientId: OIDC.clientId,
			scope: 'openid email',
		});
	});

	it('should drop the sign-in links when the provider points at another issuer', async () => {
		const { db, team, admin, provider } = await setup('issuer');

		await editIdentityProvider(db, admin, provider.id, {
			config: { issuer: 'https://other-idp.example.com', clientId: OIDC.clientId },
		});

		// Under another issuer `subject-1` is someone else.
		expect(await linkCount(provider.id)).toBe(0);
		const [entry] = await db.select().from(auditEvents).where(eq(auditEvents.teamId, team.id));
		expect(entry).toMatchObject({
			action: 'identity_provider.update',
			actorId: admin.userId,
			resourceId: provider.id,
			metadata: { issuerChanged: true, linksRemoved: 1 },
		});
	});

	it('should treat a trailing slash on the issuer as the same provider', async () => {
		const { db, admin, provider } = await setup('slash');

		await editIdentityProvider(db, admin, provider.id, {
			config: { issuer: `${OIDC.issuer}/`, clientId: OIDC.clientId },
		});

		expect(await linkCount(provider.id)).toBe(1);
	});

	it('should keep SAML links through a certificate rotation, not through another entity', async () => {
		const { db, admin, provider } = await setup('saml', 'saml');
		const rotated = '-----BEGIN CERTIFICATE-----\nBBBB\n-----END CERTIFICATE-----';

		await editIdentityProvider(db, admin, provider.id, {
			config: { ...SAML, idpCertPem: rotated },
		});
		expect(await linkCount(provider.id)).toBe(1);
		const stored = await getEnabledProviderById(db, provider.id, 'saml');
		expect(stored!.config).toMatchObject({
			idpCertPem: rotated,
			// A field the form does not know survives the edit.
			spEntityId: 'https://sp.example.com/custom',
		});

		await editIdentityProvider(db, admin, provider.id, {
			config: { ...SAML, idpEntityId: 'https://other-idp.example.com/entity' },
		});
		expect(await linkCount(provider.id)).toBe(0);
	});

	it('should refuse an edit that breaks a rule, and change nothing', async () => {
		const { db, admin, provider } = await setup('rules');

		await expect(
			editIdentityProvider(db, admin, provider.id, {
				config: {
					issuer: 'https://login.microsoftonline.com/common/v2.0',
					clientId: OIDC.clientId,
				},
			})
		).rejects.toThrow(/single Microsoft Entra tenant/);
		await expect(
			editIdentityProvider(db, admin, provider.id, { allowedDomains: null })
		).rejects.toThrow(/needs allowed email domains/);
		await expect(
			editIdentityProvider(db, admin, provider.id, { defaultGroup: 'Admins' as never })
		).rejects.toBeInstanceOf(IdentityProviderError);
		await expect(
			editIdentityProvider(db, admin, provider.id, { displayName: '  ' })
		).rejects.toBeInstanceOf(IdentityProviderError);

		expect(await storedOidc(provider.id)).toEqual(OIDC);
		expect(await linkCount(provider.id)).toBe(1);
	});

	it('should not reach a provider of another team, nor let a non-admin edit', async () => {
		const mine = await setup('mine');
		const theirs = await setup('theirs');

		expect(
			await editIdentityProvider(mine.db, mine.admin, theirs.provider.id, {
				displayName: 'x',
			})
		).toBeNull();
		await expect(
			editIdentityProvider(
				mine.db,
				{ ...mine.admin, isSystemAdmin: false },
				mine.provider.id,
				{ displayName: 'x' }
			)
		).rejects.toBeInstanceOf(AccessDeniedError);
	});

	it('should remove the sign-in links together with a deleted provider', async () => {
		const { db, admin, provider } = await setup('delete');

		expect(await deleteIdentityProvider(db, admin, provider.id)).toBe(true);

		expect(await linkCount(provider.id)).toBe(0);
	});

	describe('audit trail', () => {
		async function entries(teamId: string) {
			const rows = await getDb()
				.select()
				.from(auditEvents)
				.where(eq(auditEvents.teamId, teamId))
				// Written order: `created_at` is the same for every row of one test.
				.orderBy(auditEvents.seq);
			return rows.map((row) => ({
				action: row.action,
				resourceId: row.resourceId,
				actorId: row.actorId,
				ipAddress: row.ipAddress,
				metadata: row.metadata,
			}));
		}

		async function admin(label: string) {
			const { team, user } = await seedTestTeam(`idp-audit-${label}-${++counter}`, getDb());
			const actor: ServiceActor = {
				userId: user.id,
				teamId: team.id,
				isSystemAdmin: true,
				capabilities: new Set(),
			};
			return { team, actor, domain: `audit-${label}-${counter}.edit.example` };
		}

		it('should record who added a provider, from where, and of which kind', async () => {
			const { team, actor, domain } = await admin('add');

			const created = await addIdentityProvider(
				getDb(),
				actor,
				{ type: 'oidc', displayName: 'New', config: OIDC, allowedDomains: [domain] },
				{ ipAddress: '203.0.113.50' }
			);

			expect(await entries(team.id)).toEqual([
				{
					action: 'identity_provider.create',
					resourceId: created.id,
					actorId: actor.userId,
					ipAddress: '203.0.113.50',
					metadata: { type: 'oidc', enabled: false, autoProvision: false },
				},
			]);
		});

		it('should record switching a provider on and off', async () => {
			const { team, actor, domain } = await admin('toggle');
			const created = await addIdentityProvider(getDb(), actor, {
				type: 'oidc',
				displayName: 'Toggle',
				config: OIDC,
				allowedDomains: [domain],
			});

			await setIdentityProviderEnabled(getDb(), actor, created.id, true);
			await setIdentityProviderEnabled(getDb(), actor, created.id, false);

			expect((await entries(team.id)).map((entry) => entry.action)).toEqual([
				'identity_provider.create',
				'identity_provider.enable',
				'identity_provider.disable',
			]);
		});

		it('should record a removal with the number of sign-in links that went with it', async () => {
			const { team, actor, domain } = await admin('remove');
			const created = await addIdentityProvider(getDb(), actor, {
				type: 'oidc',
				displayName: 'Remove',
				config: OIDC,
				allowedDomains: [domain],
			});
			await userIdentityRepository.link(getDb(), {
				userId: actor.userId,
				issuerKey: `idp:${created.id}`,
				subject: 'subject-1',
				emailAtLink: 'someone@example.com',
			});

			expect(await removeIdentityProvider(getDb(), actor, created.id)).toBe(true);

			const last = (await entries(team.id)).at(-1);
			expect(last).toMatchObject({
				action: 'identity_provider.delete',
				resourceId: created.id,
				metadata: { type: 'oidc', linksRemoved: 1 },
			});
			expect(await linkCount(created.id)).toBe(0);
		});

		it('should record nothing when the change was refused or hit nothing', async () => {
			const { team, actor } = await admin('nothing');
			const other = await setup('other-team');

			// No allowed domains anywhere: enabling is refused.
			const draft = await addIdentityProvider(getDb(), actor, {
				type: 'oidc',
				displayName: 'Draft',
				config: OIDC,
			});
			await expect(
				setIdentityProviderEnabled(getDb(), actor, draft.id, true)
			).rejects.toBeInstanceOf(IdentityProviderError);
			// Another team's provider is out of reach.
			expect(await setIdentityProviderEnabled(getDb(), actor, other.provider.id, false)).toBe(
				false
			);
			expect(await removeIdentityProvider(getDb(), actor, other.provider.id)).toBe(false);
			await expect(
				addIdentityProvider(
					getDb(),
					{ ...actor, isSystemAdmin: false },
					{
						type: 'oidc',
						displayName: 'Nope',
						config: OIDC,
					}
				)
			).rejects.toBeInstanceOf(AccessDeniedError);

			expect((await entries(team.id)).map((entry) => entry.action)).toEqual([
				'identity_provider.create',
			]);
		});
	});
});
