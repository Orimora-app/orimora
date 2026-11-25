import { describe, it, expect } from 'vitest';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { identityProviders, teams } from '#lib/server/db/schema/index.ts';
import { eq } from 'drizzle-orm';
import type { ServiceActor } from './access-control';
import { AccessDeniedError } from './access-control';
import {
	createIdentityProvider,
	listIdentityProviders,
	updateIdentityProvider,
	deleteIdentityProvider,
	getEnabledProvider,
	resolveOidcLoginProvider,
	resolveOidcLoginProviderBySlug,
	resolveOidcLoginProviderByEmail,
	resolveSamlLoginProvider,
	resolveSamlLoginProviderBySlug,
	type OidcProviderConfig,
	type SamlProviderConfig,
} from './identity-providers';
import { IdentityProviderError } from './identity-provider-validation';

const SAML: SamlProviderConfig = {
	idpEntityId: 'https://idp.example.com/entity',
	idpSsoUrl: 'https://idp.example.com/sso',
	idpCertPem: '-----BEGIN CERTIFICATE-----\nMIIB...fake...\n-----END CERTIFICATE-----',
	nameIdFormat: 'emailAddress',
};

const OIDC: OidcProviderConfig = {
	issuer: 'https://idp.example.com',
	clientId: 'client-123',
	clientSecret: 'super-secret-value',
	scope: 'openid email profile',
};

describe('identity-providers service (E2.1)', () => {
	const { getDb } = useTestTransaction();

	async function setup(seed: string) {
		const db = getDb();
		const { team, user } = await seedTestTeam('idp-' + seed, db);
		const admin: ServiceActor = {
			userId: user.id,
			teamId: team.id,
			isSystemAdmin: true,
			capabilities: new Set(),
		};
		const nonAdmin: ServiceActor = { ...admin, isSystemAdmin: false };
		return { db, team, admin, nonAdmin };
	}

	it('creates an OIDC provider, encrypts the config, and round-trips it', async () => {
		const { db, team, admin } = await setup('rt');
		const created = await createIdentityProvider(db, admin, {
			type: 'oidc',
			displayName: 'Acme Okta',
			config: OIDC,
			enabled: true,
			allowedDomains: ['rt.idp.example'],
		});
		expect(created.type).toBe('oidc');
		expect(created.displayName).toBe('Acme Okta');

		// The stored ciphertext must NOT contain the plaintext secret.
		const [row] = await db
			.select()
			.from(identityProviders)
			.where(eq(identityProviders.teamId, team.id));
		expect(row!.configEncrypted).not.toContain('super-secret-value');
		expect(row!.configEncrypted.split(':')).toHaveLength(3); // iv:tag:ct

		// getEnabledProvider decrypts it back.
		const provider = await getEnabledProvider(db, team.id, 'oidc');
		expect(provider).not.toBeNull();
		expect((provider!.config as OidcProviderConfig).clientSecret).toBe('super-secret-value');
		expect((provider!.config as OidcProviderConfig).issuer).toBe('https://idp.example.com');
	});

	it('list returns metadata only (no secrets)', async () => {
		const { db, admin } = await setup('list');
		await createIdentityProvider(db, admin, {
			type: 'oidc',
			displayName: 'Okta',
			config: OIDC,
			enabled: true,
			allowedDomains: ['list.idp.example'],
		});
		const list = await listIdentityProviders(db, admin.teamId);
		expect(list).toHaveLength(1);
		expect(JSON.stringify(list)).not.toContain('super-secret-value');
		expect(list[0]).not.toHaveProperty('configEncrypted');
	});

	it('blocks non-system-admins from create/update/delete', async () => {
		const { db, admin, nonAdmin } = await setup('policy');
		await expect(
			createIdentityProvider(db, nonAdmin, { type: 'oidc', displayName: 'X', config: OIDC })
		).rejects.toBeInstanceOf(AccessDeniedError);

		const created = await createIdentityProvider(db, admin, {
			type: 'oidc',
			displayName: 'X',
			config: OIDC,
		});
		await expect(
			updateIdentityProvider(db, nonAdmin, created.id, { enabled: true })
		).rejects.toBeInstanceOf(AccessDeniedError);
		await expect(deleteIdentityProvider(db, nonAdmin, created.id)).rejects.toBeInstanceOf(
			AccessDeniedError
		);
	});

	it('rejects an OIDC config missing required fields', async () => {
		const { db, admin } = await setup('validate');
		await expect(
			createIdentityProvider(db, admin, {
				type: 'oidc',
				displayName: 'Bad',
				config: { issuer: 'https://x', clientId: 'c' } as OidcProviderConfig,
			})
		).rejects.toBeInstanceOf(IdentityProviderError);
	});

	it('should refuse a shared Microsoft Entra endpoint as OIDC issuer', async () => {
		const { db, admin } = await setup('issuer-common');
		await expect(
			createIdentityProvider(db, admin, {
				type: 'oidc',
				displayName: 'Any tenant',
				config: { ...OIDC, issuer: 'https://login.microsoftonline.com/organizations/v2.0' },
			})
		).rejects.toThrow(/single Microsoft Entra tenant/);
	});

	describe('OIDC issuer SSRF gate (A3-M-28)', () => {
		it('rejects an issuer on a private literal IP', async () => {
			const { db, admin } = await setup('issuer-priv');
			await expect(
				createIdentityProvider(db, admin, {
					type: 'oidc',
					displayName: 'Internal',
					config: { ...OIDC, issuer: 'https://10.0.0.5' },
				})
			).rejects.toBeInstanceOf(IdentityProviderError);
		});

		it('rejects a plaintext-http issuer', async () => {
			const { db, admin } = await setup('issuer-http');
			await expect(
				createIdentityProvider(db, admin, {
					type: 'oidc',
					displayName: 'Insecure',
					config: { ...OIDC, issuer: 'http://idp.example.com' },
				})
			).rejects.toBeInstanceOf(IdentityProviderError);
		});

		it('rejects an issuer with embedded credentials', async () => {
			const { db, admin } = await setup('issuer-creds');
			await expect(
				createIdentityProvider(db, admin, {
					type: 'oidc',
					displayName: 'Creds',
					config: { ...OIDC, issuer: 'https://user:pass@idp.example.com' },
				})
			).rejects.toBeInstanceOf(IdentityProviderError);
		});

		it('accepts a public HTTPS issuer', async () => {
			const { db, admin } = await setup('issuer-ok');
			const created = await createIdentityProvider(db, admin, {
				type: 'oidc',
				displayName: 'Good',
				config: { ...OIDC, issuer: 'https://login.example.org' },
			});
			expect(created.type).toBe('oidc');
		});

		it('also gates the issuer on update', async () => {
			const { db, admin } = await setup('issuer-update');
			const created = await createIdentityProvider(db, admin, {
				type: 'oidc',
				displayName: 'Okta',
				config: OIDC,
			});
			await expect(
				updateIdentityProvider(db, admin, created.id, {
					type: 'oidc',
					config: { ...OIDC, issuer: 'https://169.254.169.254' },
				})
			).rejects.toBeInstanceOf(IdentityProviderError);
		});
	});

	it('getEnabledProvider returns null when disabled, and reflects updates', async () => {
		const { db, team, admin } = await setup('toggle');
		const created = await createIdentityProvider(db, admin, {
			type: 'oidc',
			displayName: 'Okta',
			config: OIDC,
			enabled: false,
			allowedDomains: ['toggle.idp.example'],
		});
		expect(await getEnabledProvider(db, team.id, 'oidc')).toBeNull();

		await updateIdentityProvider(db, admin, created.id, { enabled: true });
		expect(await getEnabledProvider(db, team.id, 'oidc')).not.toBeNull();

		// Re-encrypt with a new secret.
		await updateIdentityProvider(db, admin, created.id, {
			config: { ...OIDC, clientSecret: 'rotated-secret' },
		});
		const p = await getEnabledProvider(db, team.id, 'oidc');
		expect((p!.config as OidcProviderConfig).clientSecret).toBe('rotated-secret');
	});

	it('deletes a provider', async () => {
		const { db, team, admin } = await setup('delete');
		const created = await createIdentityProvider(db, admin, {
			type: 'oidc',
			displayName: 'Okta',
			config: OIDC,
		});
		expect(await deleteIdentityProvider(db, admin, created.id)).toBe(true);
		expect(await listIdentityProviders(db, team.id)).toHaveLength(0);
	});

	describe('login-time resolution (Per-Team-OIDC)', () => {
		it('resolves an enabled provider by team slug (fallback path)', async () => {
			const { db, team, admin } = await setup('slug');
			await createIdentityProvider(db, admin, {
				type: 'oidc',
				displayName: 'Okta',
				config: OIDC,
				enabled: true,
				allowedDomains: ['slug.idp.example'],
			});
			const slug = `test-team-idp-slug`;
			const resolved = await resolveOidcLoginProviderBySlug(db, slug);
			expect(resolved).not.toBeNull();
			expect(resolved!.teamId).toBe(team.id);
			expect(resolved!.config.clientSecret).toBe('super-secret-value');

			// Disabled providers are not resolvable.
			await db
				.update(identityProviders)
				.set({ enabled: false })
				.where(eq(identityProviders.teamId, team.id));
			expect(await resolveOidcLoginProviderBySlug(db, slug)).toBeNull();
			expect(await resolveOidcLoginProviderBySlug(db, 'no-such-team')).toBeNull();
		});

		it('resolves by email domain via team allowed_domains (primary path)', async () => {
			const { db, team, admin } = await setup('domain');
			await db
				.update(teams)
				.set({ allowedDomains: 'Acme.com, acme.de' })
				.where(eq(teams.id, team.id));
			await createIdentityProvider(db, admin, {
				type: 'oidc',
				displayName: 'Okta',
				config: OIDC,
				enabled: true,
			});
			const r = await resolveOidcLoginProviderByEmail(db, 'jane@ACME.com');
			expect(r).not.toBeNull();
			expect(r!.teamId).toBe(team.id);
			expect(r!.allowedDomains).toContain('acme.com');
			// Unknown domain → no match.
			expect(await resolveOidcLoginProviderByEmail(db, 'bob@other.org')).toBeNull();
		});

		it('uses the provider-level allowedDomains override for discovery', async () => {
			const { db, team, admin } = await setup('override');
			// Team has no domains; the provider override carries them.
			await createIdentityProvider(db, admin, {
				type: 'oidc',
				displayName: 'Okta',
				config: OIDC,
				enabled: true,
				allowedDomains: ['contractor.example'],
			});
			const r = await resolveOidcLoginProviderByEmail(db, 'x@contractor.example');
			expect(r).not.toBeNull();
			expect(r!.teamId).toBe(team.id);
		});

		it('should refuse to enable a provider that has no allowed domains anywhere', async () => {
			const { db, admin } = await setup('nodomain');

			await expect(
				createIdentityProvider(db, admin, {
					type: 'oidc',
					displayName: 'Okta',
					config: OIDC,
					enabled: true,
				})
			).rejects.toThrow(/needs allowed email domains/);

			// Saved disabled it is fine, but switching it on is refused the same way.
			const draft = await createIdentityProvider(db, admin, {
				type: 'oidc',
				displayName: 'Okta',
				config: OIDC,
			});
			await expect(
				updateIdentityProvider(db, admin, draft.id, { enabled: true })
			).rejects.toThrow(/needs allowed email domains/);
			expect(await resolveOidcLoginProviderByEmail(db, 'a@anything.com')).toBeNull();
		});

		it('should accept the team’s domains in place of the provider’s own', async () => {
			const { db, team, admin } = await setup('teamdomain');
			await db
				.update(teams)
				.set({ allowedDomains: 'teamdomain.idp.example' })
				.where(eq(teams.id, team.id));

			const created = await createIdentityProvider(db, admin, {
				type: 'oidc',
				displayName: 'Okta',
				config: OIDC,
				enabled: true,
			});

			expect(created.enabled).toBe(true);
		});

		it('should refuse to drop the domains of an enabled provider', async () => {
			const { db, admin } = await setup('dropdomain');
			const created = await createIdentityProvider(db, admin, {
				type: 'oidc',
				displayName: 'Okta',
				config: OIDC,
				enabled: true,
				allowedDomains: ['dropdomain.idp.example'],
			});

			await expect(
				updateIdentityProvider(db, admin, created.id, { allowedDomains: null })
			).rejects.toThrow(/needs allowed email domains/);
		});

		it('should store account creation and the default group, and refuse Admins', async () => {
			const { db, admin } = await setup('provisioning');
			const created = await createIdentityProvider(db, admin, {
				type: 'oidc',
				displayName: 'Okta',
				config: OIDC,
				autoProvision: true,
				defaultGroup: 'Members',
			});
			expect(created).toMatchObject({ autoProvision: true, defaultGroup: 'Members' });

			const plain = await createIdentityProvider(db, admin, {
				type: 'oidc',
				displayName: 'Plain',
				config: OIDC,
			});
			expect(plain).toMatchObject({ autoProvision: false, defaultGroup: 'Viewers' });

			await expect(
				createIdentityProvider(db, admin, {
					type: 'oidc',
					displayName: 'Too much',
					config: OIDC,
					defaultGroup: 'Admins' as never,
				})
			).rejects.toThrow(/defaultGroup must be one of/);
		});

		it('prioritises email-domain match over slug', async () => {
			const { db, team, admin } = await setup('priority');
			await db
				.update(teams)
				.set({ allowedDomains: 'match.example' })
				.where(eq(teams.id, team.id));
			await createIdentityProvider(db, admin, {
				type: 'oidc',
				displayName: 'Okta',
				config: OIDC,
				enabled: true,
			});
			const r = await resolveOidcLoginProvider(db, {
				email: 'u@match.example',
				teamSlug: 'no-such-team',
			});
			expect(r).not.toBeNull();
			expect(r!.teamId).toBe(team.id);
		});
	});

	describe('SAML provider config (E2.2)', () => {
		it('creates a SAML provider and round-trips the encrypted config', async () => {
			const { db, team, admin } = await setup('saml');
			const created = await createIdentityProvider(db, admin, {
				type: 'saml',
				displayName: 'Acme SAML',
				config: SAML,
				enabled: true,
				allowedDomains: ['samlrt.idp.example'],
			});
			expect(created.type).toBe('saml');

			const provider = await getEnabledProvider(db, team.id, 'saml');
			expect(provider).not.toBeNull();
			const cfg = provider!.config as SamlProviderConfig;
			expect(cfg.idpEntityId).toBe('https://idp.example.com/entity');
			expect(cfg.idpSsoUrl).toBe('https://idp.example.com/sso');
			expect(cfg.idpCertPem).toContain('BEGIN CERTIFICATE');
		});

		it('rejects a SAML config missing required fields', async () => {
			const { db, admin } = await setup('saml-bad');
			await expect(
				createIdentityProvider(db, admin, {
					type: 'saml',
					displayName: 'Bad SAML',
					config: { idpEntityId: 'x' } as SamlProviderConfig,
				})
			).rejects.toBeInstanceOf(IdentityProviderError);
		});

		it('A3-L-8: refuses wantAssertionsSigned=false', async () => {
			const { db, admin } = await setup('saml-unsigned');
			await expect(
				createIdentityProvider(db, admin, {
					type: 'saml',
					displayName: 'Unsigned SAML',
					config: { ...SAML, wantAssertionsSigned: false },
				})
			).rejects.toBeInstanceOf(IdentityProviderError);

			// undefined (the UI default) is still accepted.
			const ok = await createIdentityProvider(db, admin, {
				type: 'saml',
				displayName: 'Signed SAML',
				config: SAML,
			});
			expect(ok.type).toBe('saml');
		});

		it('resolves a SAML provider by slug and by email domain', async () => {
			const { db, team, admin } = await setup('saml-resolve');
			await db
				.update(teams)
				.set({ allowedDomains: 'saml.example' })
				.where(eq(teams.id, team.id));
			await createIdentityProvider(db, admin, {
				type: 'saml',
				displayName: 'Acme SAML',
				config: SAML,
				enabled: true,
			});

			const bySlug = await resolveSamlLoginProviderBySlug(db, 'test-team-idp-saml-resolve');
			expect(bySlug).not.toBeNull();
			expect(bySlug!.teamId).toBe(team.id);
			expect(bySlug!.config.idpSsoUrl).toBe('https://idp.example.com/sso');

			const byEmail = await resolveSamlLoginProvider(db, { email: 'u@saml.example' });
			expect(byEmail).not.toBeNull();
			expect(byEmail!.teamId).toBe(team.id);

			// An OIDC resolver must NOT pick up the SAML provider.
			expect(
				await resolveOidcLoginProviderBySlug(db, 'test-team-idp-saml-resolve')
			).toBeNull();
		});
	});

	describe('cross-team domain conflict (A3-H-2)', () => {
		it('refuses to claim an SSO domain another team already claims', async () => {
			const a = await setup('conflict-a');
			const b = await setup('conflict-b');
			const db = a.db;

			// Use a domain not claimed by any other test (this file shares one
			// transaction across all tests, so reuse of e.g. acme.com would clash).
			const claimed = `claim-${Date.now()}.example`;

			// Team A claims the domain.
			await createIdentityProvider(db, a.admin, {
				type: 'oidc',
				displayName: 'A',
				config: OIDC,
				allowedDomains: [claimed],
			});

			// Team B cannot claim the same domain (case-insensitive).
			await expect(
				createIdentityProvider(db, b.admin, {
					type: 'oidc',
					displayName: 'B',
					config: OIDC,
					allowedDomains: [claimed.toUpperCase()],
				})
			).rejects.toThrow(IdentityProviderError);

			// Team B can still claim a different domain.
			const ok = await createIdentityProvider(db, b.admin, {
				type: 'oidc',
				displayName: 'B',
				config: OIDC,
				allowedDomains: [`other-${Date.now()}.example`],
			});
			expect(ok.id).toBeTruthy();
		});
	});
});
