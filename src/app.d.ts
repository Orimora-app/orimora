import type { DB } from '$lib/server/db';
import type { SessionUser } from '$lib/server/auth/session';
import type { ValidatedApiKey } from '$lib/server/services/api-keys';
import type { ValidatedScimToken } from '$lib/server/services/scim-tokens';
import type { Capability } from '$lib/server/policies/capabilities';

declare global {
	namespace App {
		interface Locals {
			db: DB;
			user: SessionUser | null;
			session: { id: string; userId: string; authMethod: string | null } | null;
			locale: string;
			/** Set when request is authenticated via Bearer API key (v1 routes only) */
			apiKey: ValidatedApiKey | null;
			/** Set when request is authenticated via Bearer SCIM token (/scim/v2 only) */
			scimToken: ValidatedScimToken | null;
			/**
			 * Effective capabilities for the authenticated user (union of all group caps).
			 * Loaded once per request by the auth hook; empty Set for unauthenticated users.
			 * System admins get a special '*' sentinel so canClient() can detect the bypass.
			 */
			capabilities: Set<Capability>;
			/**
			 * Origin (scheme+host) of the VALIDATED OAuth redirect_uri, set by the
			 * /oauth/authorize consent page so `securityHandle` can widen the CSP
			 * `form-action` to permit the post-consent redirect to that exact origin
			 * (e.g. https://claude.ai). Bounded to validated input — never the raw
			 * query param.
			 */
			oauthFormActionOrigin?: string;
		}
		interface Error {
			code?: string;
			/** Optional structured payload for typed client-side handling (e.g. rate-limit caps). */
			max?: number;
			windowSeconds?: number;
			/** Correlation id for unexpected 500s (L-12) — matches the server log entry. */
			id?: string;
		}
		// interface PageData {}
		// interface Platform {}
	}
}

export {};
