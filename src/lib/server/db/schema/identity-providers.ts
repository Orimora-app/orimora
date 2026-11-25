import { pgTable, uuid, text, boolean, timestamp, index, jsonb, check } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { teams } from './teams';

/**
 * Per-team identity-provider configuration (E2.1).
 *
 * Lets a team configure its own SSO provider (OIDC now, SAML in phase 2) instead
 * of relying solely on the process-wide env vars. The provider config — which
 * contains a client secret — is stored AES-256-GCM encrypted at rest
 * (`identityEncryptionKey`); only metadata (type, displayName, enabled) is
 * returned to the admin UI in clear. The env-based providers remain a fallback
 * when a team has no DB entry.
 */

export const IDENTITY_PROVIDER_TYPES = ['oidc', 'saml'] as const;
export type IdentityProviderType = (typeof IDENTITY_PROVIDER_TYPES)[number];

/**
 * System groups an account created through SSO may start in. `Admins` is left
 * out on purpose: administrator rights are granted by a person, not by a first
 * sign-in.
 */
export const PROVISIONABLE_GROUPS = ['Viewers', 'Members', 'Editors'] as const;
export type ProvisionableGroup = (typeof PROVISIONABLE_GROUPS)[number];

export const identityProviders = pgTable(
	'identity_providers',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		/** 'oidc' | 'saml' */
		type: text('type').notNull(),
		/** Human-readable name shown on the login button, e.g. "Acme Okta". */
		displayName: text('display_name').notNull(),
		/** AES-256-GCM ciphertext (iv:tag:ct) of the JSON provider config. */
		configEncrypted: text('config_encrypted').notNull(),
		enabled: boolean('enabled').notNull().default(false),
		/**
		 * Optional override of `teams.allowed_domains` for THIS provider. null =
		 * inherit the team setting. A non-empty list restricts which email domains
		 * may sign in through this IdP.
		 */
		allowedDomains: jsonb('allowed_domains').$type<string[]>(),
		/**
		 * The first sign-in of an unknown person through this provider creates
		 * their account in the team, also while registration is closed.
		 */
		autoProvision: boolean('auto_provision').notNull().default(false),
		/** System group for accounts that join the team through this provider. */
		defaultGroup: text('default_group')
			.$type<ProvisionableGroup>()
			.notNull()
			.default('Viewers'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		index('identity_providers_team_idx').on(t.teamId),
		check('identity_providers_type_check', sql`${t.type} in ('oidc', 'saml')`),
		check(
			'identity_providers_default_group_check',
			sql`${t.defaultGroup} in ('Viewers', 'Members', 'Editors')`
		),
	]
);

export type IdentityProvider = typeof identityProviders.$inferSelect;
