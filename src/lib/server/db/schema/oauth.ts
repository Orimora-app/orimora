import {
	pgTable,
	uuid,
	text,
	timestamp,
	index,
	uniqueIndex,
	jsonb,
	check,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { users } from './users';
import { teams } from './teams';

/**
 * MCP OAuth 2.1 + Dynamic Client Registration data layer.
 *
 * Five tables back the authorization server that lets Claude mobile /
 * claude.ai Custom Connectors authorize against `/api/mcp`. All secrets
 * (auth codes, access + refresh tokens) are stored as HMAC-SHA256 hashes —
 * never plaintext — mirroring `api_keys.keyHash`. The existing `kb_…` API
 * keys are a separate, untouched auth path.
 */

/** OAuth scopes exposed for the MCP resource. */
export const OAUTH_SCOPES = ['mcp:read', 'mcp:write'] as const;
export type OAuthScope = (typeof OAUTH_SCOPES)[number];

/** Default scope string granted to a freshly registered client. */
export const OAUTH_DEFAULT_SCOPE = 'mcp:read mcp:write';

// ── Clients (Dynamic Client Registration, RFC 7591) ────────────────────────────
export const oauthClients = pgTable(
	'oauth_clients',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		/** Public client identifier handed out at registration (~32 byte random, base64url). */
		clientId: text('client_id').notNull().unique(),
		/** Human-readable name from the DCR request (escaped before display). */
		clientName: text('client_name').notNull(),
		/** Registered redirect URIs — exact-match only at /authorize (open-redirect guard). */
		redirectUris: jsonb('redirect_uris').$type<string[]>().notNull(),
		/** Space-separated granted scopes. */
		scope: text('scope').notNull().default(OAUTH_DEFAULT_SCOPE),
		/** Phase 1: public clients only (no client_secret). */
		tokenEndpointAuthMethod: text('token_endpoint_auth_method').notNull().default('none'),
		softwareId: text('software_id'),
		softwareVersion: text('software_version'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
	},
	(t) => [
		index('oauth_clients_created_idx').on(t.createdAt),
		check('oauth_clients_auth_method_check', sql`${t.tokenEndpointAuthMethod} = 'none'`),
	]
);

export type OAuthClient = typeof oauthClients.$inferSelect;

// ── Authorization codes (PKCE, RFC 6749 §4.1 + RFC 7636) ───────────────────────
export const oauthAuthorizationCodes = pgTable(
	'oauth_authorization_codes',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		/** SHA-256 HMAC of the raw code — never stored plain. */
		codeHash: text('code_hash').notNull().unique(),
		clientId: text('client_id')
			.notNull()
			.references(() => oauthClients.clientId, { onDelete: 'cascade' }),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		redirectUri: text('redirect_uri').notNull(),
		scope: text('scope').notNull(),
		codeChallenge: text('code_challenge').notNull(),
		codeChallengeMethod: text('code_challenge_method').notNull().default('S256'),
		expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
		/** Set on first redemption — single-use replay guard. */
		usedAt: timestamp('used_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		index('oauth_auth_codes_expires_idx').on(t.expiresAt),
		check('oauth_auth_codes_challenge_method_check', sql`${t.codeChallengeMethod} = 'S256'`),
	]
);

export type OAuthAuthorizationCode = typeof oauthAuthorizationCodes.$inferSelect;

// ── Access tokens ──────────────────────────────────────────────────────────────
export const oauthAccessTokens = pgTable(
	'oauth_access_tokens',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		/** SHA-256 HMAC of the raw `mcp_…` token. */
		tokenHash: text('token_hash').notNull().unique(),
		/** First chars of the raw token for display/audit, e.g. `mcp_abcd…`. */
		tokenPrefix: text('token_prefix').notNull(),
		clientId: text('client_id')
			.notNull()
			.references(() => oauthClients.clientId, { onDelete: 'cascade' }),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		scope: text('scope').notNull(),
		/** Audience binding against confused-deputy — pinned to 'mcp'. */
		audience: text('audience').notNull().default('mcp'),
		expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
		revokedAt: timestamp('revoked_at', { withTimezone: true }),
		lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		index('oauth_access_tokens_user_client_idx').on(t.userId, t.clientId),
		index('oauth_access_tokens_expires_idx').on(t.expiresAt),
	]
);

export type OAuthAccessToken = typeof oauthAccessTokens.$inferSelect;

// ── Refresh tokens (rotation + reuse-detection) ────────────────────────────────
export const oauthRefreshTokens = pgTable(
	'oauth_refresh_tokens',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		tokenHash: text('token_hash').notNull().unique(),
		clientId: text('client_id')
			.notNull()
			.references(() => oauthClients.clientId, { onDelete: 'cascade' }),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		scope: text('scope').notNull(),
		/**
		 * Set when this token is rotated out — points at the successor token's id.
		 * Presenting a token that has already been replaced (`revokedAt` set + a
		 * successor exists) trips reuse-detection in the token service. Plain uuid
		 * (no FK) so the cleanup cron can purge in any order.
		 */
		replacedByTokenId: uuid('replaced_by_token_id'),
		expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
		revokedAt: timestamp('revoked_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		index('oauth_refresh_tokens_user_client_idx').on(t.userId, t.clientId),
		index('oauth_refresh_tokens_expires_idx').on(t.expiresAt),
	]
);

export type OAuthRefreshToken = typeof oauthRefreshTokens.$inferSelect;

// ── Consents (skip re-prompt for same client + scope) ──────────────────────────
export const oauthConsents = pgTable(
	'oauth_consents',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		clientId: text('client_id')
			.notNull()
			.references(() => oauthClients.clientId, { onDelete: 'cascade' }),
		/** Canonical (sorted, deduped) granted scope string. */
		scope: text('scope').notNull(),
		grantedAt: timestamp('granted_at', { withTimezone: true }).notNull().defaultNow(),
		revokedAt: timestamp('revoked_at', { withTimezone: true }),
	},
	(t) => [uniqueIndex('oauth_consents_user_client_idx').on(t.userId, t.clientId)]
);

export type OAuthConsent = typeof oauthConsents.$inferSelect;
