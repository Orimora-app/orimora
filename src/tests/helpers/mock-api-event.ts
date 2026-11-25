import type { RequestEvent } from '@sveltejs/kit';
import type { User } from '#lib/server/db/schema/index.ts';
import type { DbOrTx } from '#lib/server/db/index.ts';
import type { Capability } from '#lib/server/policies/capabilities.ts';
import { validateApiKey, type ValidatedApiKey } from '#lib/server/services/api-keys.ts';
import { loadUserCapabilities } from '#lib/server/services/capabilities.ts';

type Db = DbOrTx;

const noopCookies = {
	get: () => undefined,
	getAll: () => [] as { name: string; value: string }[],
	set: () => {},
	delete: () => {},
	serialize: () => '',
	parse: () => ({ name: '', value: '' }),
};

/**
 * Minimal RequestEvent for testing SvelteKit +server handlers without full app bootstrap.
 *
 * If `authBearer` is provided, the event is built synchronously WITHOUT
 * resolving the API-key — use `createApiRequestEventAsync` when you need
 * `locals.apiKey` populated (required for `requireApiOrCapability` tests).
 */
export function createApiRequestEvent(opts: {
	db: Db;
	user: User | null;
	method: string;
	path: string;
	/** A `string[]` value emits a repeated param (`?tag=a&tag=b`). */
	searchParams?: Record<string, string | string[]>;
	body?: unknown;
	params?: Record<string, string>;
	authBearer?: string;
	/** Pre-validated API key (mirrors what hooks.server.ts populates). */
	apiKey?: ValidatedApiKey | null;
	/** Pre-loaded capability set (mirrors what hooks.server.ts populates). */
	capabilities?: Set<Capability>;
	/**
	 * Set to false to leave `locals.session` undefined (default true).
	 * Required for routes that go through `requireCapabilityUser` /
	 * `requireAuth` which differentiate cookie sessions from
	 * API-key-only auth.
	 */
	withSession?: boolean;
}): RequestEvent {
	let qs = '';
	if (opts.searchParams && Object.keys(opts.searchParams).length > 0) {
		const usp = new URLSearchParams();
		for (const [k, v] of Object.entries(opts.searchParams)) {
			if (Array.isArray(v)) {
				for (const item of v) usp.append(k, item);
			} else {
				usp.append(k, v);
			}
		}
		qs = `?${usp.toString()}`;
	}
	const href = `http://localhost${opts.path}${qs}`;
	const url = new URL(href);

	const headers = new Headers();
	if (opts.authBearer) {
		headers.set('Authorization', `Bearer ${opts.authBearer}`);
	}
	if (opts.body !== undefined) {
		headers.set('Content-Type', 'application/json');
	}

	const request = new Request(href, {
		method: opts.method,
		headers,
		body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
	});

	// Mirror what hooks.server.ts does post Phase 1.1 (ADR 0004): the
	// user object carries its own `capabilities` Set so route handlers
	// don't need a separate `event.locals.capabilities` read. The empty
	// Set fallback matches the API-key path in production.
	const caps = opts.capabilities ?? new Set<Capability>();
	const userWithCaps = opts.user ? { ...opts.user, capabilities: caps } : undefined;

	// Default to populating a session object whenever the test provides
	// a user — this matches the cookie-session pathway that
	// `requireCapabilityUser` / `requireAuth` expect. Tests that want
	// to simulate an API-key-only request (no session) pass
	// `withSession: false` explicitly.
	const includeSession = opts.withSession !== false && opts.user !== null;
	const session = includeSession
		? { id: `test-session-${opts.user!.id}`, userId: opts.user!.id }
		: undefined;

	return {
		locals: {
			db: opts.db,
			user: userWithCaps,
			session,
			apiKey: opts.apiKey ?? null,
			capabilities: caps,
		},
		url,
		params: opts.params ?? {},
		request,
		cookies: noopCookies as RequestEvent['cookies'],
		fetch: globalThis.fetch.bind(globalThis),
		getClientAddress: () => '127.0.0.1',
		platform: undefined,
		route: { id: `/api${opts.path}` },
		setHeaders: () => {},
		isDataRequest: false,
		isSubRequest: false,
		depends: () => {},
	} as unknown as RequestEvent;
}

/**
 * Async variant that resolves a Bearer token to a `ValidatedApiKey` and
 * pre-loads the user's capability set — mirroring what `hooks.server.ts`
 * does in the real request pipeline. Use this whenever the route under test
 * goes through `requireApiOrCapability`.
 *
 * `loadUserCapabilities` is invoked sequentially (after `validateApiKey`)
 * to avoid contending the test DB connection pool (max=3 for postgres-js).
 */
export async function createApiRequestEventAsync(opts: {
	db: Db;
	user: User | null;
	method: string;
	path: string;
	searchParams?: Record<string, string | string[]>;
	body?: unknown;
	params?: Record<string, string>;
	authBearer?: string;
}): Promise<RequestEvent> {
	let apiKey: ValidatedApiKey | null = null;
	if (opts.authBearer) {
		apiKey = (await validateApiKey(opts.db, opts.authBearer)) ?? null;
	}

	let capabilities = new Set<Capability>();
	if (opts.user?.id && opts.user?.teamId) {
		capabilities = await loadUserCapabilities(opts.db, opts.user.id, opts.user.teamId);
	}

	return createApiRequestEvent({ ...opts, apiKey, capabilities });
}
