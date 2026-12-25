import { error, redirect } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import type { SessionUser } from '#lib/server/auth/session.ts';
import { actorCan, toCapabilityUser, type CapabilityUser } from '#lib/server/policies/index.ts';
import type { Capability } from '#lib/server/policies/capabilities.ts';
import { hasScope, type ValidatedApiKey } from '#lib/server/services/api-keys.ts';
import type { ApiKeyScope } from '#lib/server/db/schema/index.ts';
import {
	AccessDeniedError,
	serviceActorForApiKey,
	type ServiceActor,
} from '#lib/server/services/access-control.ts';
import { AppError, InfrastructureError } from '#lib/server/errors.ts';
import { getErrorTracker } from '#lib/server/observability/error-tracker.ts';
import { auditBestEffort, credentialAuditMetadata } from '#lib/server/services/audit.ts';
import type { AuditOutcome, AuditSeverity } from '#lib/server/db/schema/index.ts';
import type { AuditAction } from '#lib/server/services/audit-actions.ts';
import { logger } from '#lib/server/logger.ts';
import { buildGamificationMeta, type AwardMeta } from '#lib/server/gamification/award-meta.ts';
import type { ZodType } from 'zod';

type AuthenticatedUser = SessionUser & { teamId: string };

/**
 * Asserts the request is authenticated and the user has a team.
 * Throws 401 if not logged in, 403 if onboarding incomplete.
 * Returns a narrowed type where teamId is guaranteed non-null.
 */
export function requireAuth(event: RequestEvent): {
	user: AuthenticatedUser;
	session: { id: string; userId: string };
} {
	const { user, session } = event.locals;
	if (!user || !session) {
		throw error(401, 'Unauthorized');
	}
	if (!user.teamId) {
		throw error(403, 'No workspace – complete onboarding first');
	}
	return { user: user as AuthenticatedUser, session };
}

/**
 * Page-load equivalent of `requireAuth`. Redirects (303) instead of throwing —
 * an unauthenticated `+page.server.ts` should produce a navigation, not an
 * error page.
 *
 * Closes F-13-001: a SvelteKit gotcha was producing 500s on `/home` for any
 * unauthenticated request. `+layout.server.ts` and `+page.server.ts` run in
 * parallel on the server — the layout's `redirect(303, '/login')` does not
 * synchronously abort a sibling page load that crashes first with
 * `Cannot read properties of undefined (reading 'teamId')`. Every page load
 * therefore needs its own guard. Centralising the pattern here makes the
 * contract explicit and prevents a future page from forgetting it.
 *
 *   - No session → `/login?next=<currentPath>` (preserves intent across login)
 *   - Session but no teamId → `/onboarding`
 *
 * @example
 *   export const load: PageServerLoad = async ({ locals, url }) => {
 *     const user = requirePageUser(locals, url);
 *     // user is AuthenticatedUser — teamId is non-null here
 *   };
 */
export function requirePageUser(locals: App.Locals, url: URL): AuthenticatedUser {
	if (!locals.user) {
		redirect(303, `/login?next=${encodeURIComponent(url.pathname + url.search)}`);
	}
	if (!locals.user.teamId) {
		redirect(303, '/onboarding');
	}
	return locals.user as AuthenticatedUser;
}

/**
 * Authenticated user with a team (cookie session or API key). Use for routes that must work with Bearer tokens.
 */
export function requireUser(event: RequestEvent): { user: AuthenticatedUser } {
	const { user } = event.locals;
	if (!user?.teamId) {
		throw error(401, 'Unauthorized');
	}
	return { user: user as AuthenticatedUser };
}

/**
 * Returns the CapabilityUser for the current request.
 * Requires an authenticated session (throws 401 otherwise).
 * Capabilities are pre-loaded per-request by the auth hook.
 */
export function requireCapabilityUser(event: RequestEvent): {
	user: AuthenticatedUser;
	capabilityUser: CapabilityUser;
} {
	const { user, session, capabilities } = event.locals;
	if (!user || !session) throw error(401, 'Unauthorized');
	if (!user.teamId) throw error(403, 'No workspace – complete onboarding first');
	return {
		user: user as AuthenticatedUser,
		capabilityUser: toCapabilityUser(user, capabilities),
	};
}

/**
 * Builds a CapabilityUser from SvelteKit `locals` (for use in +page.server.ts).
 * Returns null for unauthenticated requests.
 */
export function capabilityUserFromLocals(locals: App.Locals): CapabilityUser | null {
	if (!locals.user) return null;
	return toCapabilityUser(locals.user, locals.capabilities);
}

/**
 * Authorisation gate for `/api/v1/*` endpoints.
 *
 * Closes F-04-002: previously v1 routes used `requireUser` which authenticates
 * cookie sessions and API keys identically. Cookie-session callers were then
 * gated only by API-key scope checks (`hasScope(apiKey, ...)` is a no-op when
 * `apiKey` is null) — so a cookie-authenticated viewer could perform writes
 * via the v1 surface that the internal `/api/*` routes had locked down with
 * capability checks.
 *
 * This helper enforces both halves of the contract in one call:
 * - **API-key callers** must hold the requested coarse scope (`read` / `write`).
 *   Per-resource limits (collection / document allow-lists) still happen
 *   downstream via `loadReach` (services/api-key-reach.ts).
 * - **Cookie callers** must hold the requested capability, resolved from the
 *   per-request `CapabilityUser` (groups + memberships).
 *
 * Throws 401 if not authenticated, 403 if the gate fails.
 *
 * Always pass BOTH `capability` and `scope` — there is no "trusted callers"
 * carve-out. If a future endpoint legitimately should bypass the cookie check
 * (none today), introduce an explicit `cookie: 'allow-without-capability'`
 * option rather than passing `null` here.
 */
export async function requireApiOrCapability(
	event: RequestEvent,
	options: { capability: Capability; scope: ApiKeyScope }
): Promise<{
	user: AuthenticatedUser;
	apiKey: ValidatedApiKey | null;
	actor: ServiceActor;
}> {
	const { user } = requireUser(event);
	const apiKey = event.locals.apiKey ?? null;

	// Coarse credential gate: API keys must hold the requested scope.
	if (apiKey && !hasScope(apiKey, options.scope)) {
		throw error(403, `API key lacks ${options.scope} scope`);
	}

	// Domain gate (policies/CLAUDE.md L-4): enforce the capability against the
	// OWNER's CURRENT capabilities for API keys (loaded on demand — a key never
	// grants more than its owner), or the session caps for cookie callers
	// (F-04-002 stays closed). The returned actor carries those caps so the
	// downstream service authorizes identically — one load, no divergence.
	const actor = apiKey
		? await serviceActorForApiKey(event.locals.db, apiKey)
		: toServiceActor(event);
	if (!actorCan(actor, options.capability)) {
		throw error(403, 'Insufficient permissions');
	}
	return { user, apiKey, actor };
}

/**
 * Builds a `ServiceActor` for a `RequestEvent`. The actor is the request-scoped
 * identity that mutating service functions take instead of raw `(teamId, userId)`
 * pairs (ADR 0003). Throws 401 if not authenticated (consistent with `requireUser`).
 *
 * Capabilities are taken from `event.locals.capabilities` (loaded once per request
 * by the auth hook). For API-key callers without a loaded set, an empty Set is
 * used — capability gating happens at the route level via `requireApiOrCapability`,
 * not inside `assertResourceAccess`. The service-layer pre-check enforces team
 * isolation, owner bypass and per-resource ACL regardless.
 */
export function toServiceActor(event: RequestEvent): ServiceActor {
	const { user, capabilities } = event.locals;
	if (!user?.teamId) throw error(401, 'Unauthorized');
	return {
		userId: user.id,
		teamId: user.teamId,
		isSystemAdmin: user.isSystemAdmin ?? false,
		capabilities: capabilities ?? new Set(),
	};
}

/**
 * Maps an `AccessDeniedError` thrown by `assertResourceAccess` to a deterministic
 * HTTP status and writes a structured `access_denied` log entry for forensics
 * (ADR 0003 Section 8). Returns `null` if `err` is not an `AccessDeniedError` —
 * callers MUST rethrow in that case.
 *
 * Mapping (matches ADR 0003 Section 2):
 *   - `NOT_FOUND`     → 404 ("Not found") — no cross-team enumeration
 *   - `NO_PERMISSION` → 403 ("Access denied") — within-team ACL miss
 *   - `NO_CAPABILITY` → 403 ("Insufficient permissions") — global cap miss
 *
 * The log entry contains code, resourceKind, resourceId, actorId, teamId,
 * capability (if any), route, and HTTP method. PII (resource content, user
 * mail) is intentionally excluded.
 *
 * @example
 * try {
 *   await renameDocument(db, toServiceActor(event), id, title);
 * } catch (err) {
 *   const denied = mapAccessDeniedError(err, event);
 *   if (denied) return fail(denied.message, denied.status);
 *   throw err;
 * }
 */
export function mapAccessDeniedError(
	err: unknown,
	event?: RequestEvent
): { status: 403 | 404; message: string } | null {
	if (!(err instanceof AccessDeniedError)) return null;

	const mapping = (() => {
		if (err.code === 'NOT_FOUND') return { status: 404 as const, message: 'Not found' };
		if (err.code === 'NO_CAPABILITY')
			return { status: 403 as const, message: 'Insufficient permissions' };
		return { status: 403 as const, message: 'Access denied' };
	})();

	logger.warn('access_denied', {
		code: err.code,
		resourceKind: err.resource.kind,
		resourceId: err.resource.id,
		actorId: event?.locals.user?.id ?? null,
		teamId: event?.locals.user?.teamId ?? null,
		capability: err.capability,
		route: event?.route.id ?? null,
		method: event?.request.method ?? null,
		status: mapping.status,
	});

	return mapping;
}

/**
 * Maps any classified {@link AppError} to an HTTP `{ status, message }` — the
 * SINGLE error boundary for the request layer (audit M-2). A superset of
 * {@link mapAccessDeniedError}: it also escalates infrastructure failures to the
 * error tracker at `fatal` with a `subsystem` tag (H-1) and maps
 * domain/validation/authz errors by their `kind`. Returns `null` for unknown
 * errors — the caller MUST rethrow so `handleError` turns it into a tracked 500.
 *
 * Works for BOTH boundary shapes — the caller chooses return-vs-throw:
 *   - API routes (`+server.ts`): `return fail(mapped.message, mapped.status)`
 *   - page/load (`+page.server.ts`): `error(mapped.status, mapped.message)`
 * so there is exactly one classifier (no parallel `handleAppError` to drift).
 *
 * @example
 *   catch (err) {
 *     const mapped = mapAppError(err, event);
 *     if (mapped) return fail(mapped.message, mapped.status);
 *     throw err;
 *   }
 */
export function mapAppError(
	err: unknown,
	event?: RequestEvent
): { status: number; message: string } | null {
	// AccessDeniedError keeps its structured-code mapping + forensic audit log.
	const denied = mapAccessDeniedError(err, event);
	if (denied) return denied;

	if (!(err instanceof AppError)) return null;

	if (err.kind === 'infrastructure') {
		// Never swallow infra failures — escalate so a DB/Redis outage is visible (H-1).
		getErrorTracker().captureException(err, {
			level: 'fatal',
			transaction: event?.route.id ?? undefined,
			tags: err instanceof InfrastructureError ? { subsystem: err.subsystem } : undefined,
		});
		return { status: 503, message: 'Service temporarily unavailable' };
	}
	if (err.kind === 'validation') return { status: 422, message: err.message };
	if (err.kind === 'domain') return { status: 400, message: err.message };
	if (err.kind === 'authz') return { status: 403, message: 'Forbidden' };
	return null;
}

/**
 * The client address for an audit event. `getClientAddress` throws when the
 * adapter cannot determine it (address header configured but missing); the
 * event is then written without an address instead of being lost.
 */
export function auditClientAddress(
	event: Pick<RequestEvent, 'getClientAddress'>
): string | undefined {
	try {
		return event.getClientAddress();
	} catch (err) {
		logger.warn('Client address unavailable; audit event written without it', { error: err });
		return undefined;
	}
}

/**
 * Records an audit event derived from the request (E1.2). Fills actor/team from
 * the authenticated user and ip/userAgent from the request; correlationId is
 * auto-attached by `logAuditEvent`. Best-effort: never throws into the handler
 * (a failed audit write must not fail the user's action). No-op for
 * unauthenticated / team-less requests.
 */
export async function logAuditFromEvent(
	event: RequestEvent,
	params: {
		action: AuditAction;
		resourceType: string;
		resourceId?: string;
		metadata?: Record<string, unknown>;
		outcome?: AuditOutcome;
		severity?: AuditSeverity;
	}
): Promise<void> {
	const user = event.locals.user;
	if (!user?.teamId) return;
	await auditBestEffort(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: params.action,
		resourceType: params.resourceType,
		resourceId: params.resourceId,
		metadata: params.metadata,
		ipAddress: auditClientAddress(event),
		userAgent: event.request.headers.get('user-agent') ?? undefined,
		outcome: params.outcome,
		severity: params.severity,
	});
}

/**
 * {@link logAuditFromEvent} for the public REST API (`/api/v1`): adds the
 * surface and the credential (session or API key) to the metadata, so a change
 * made through a key can be told apart from one made in the browser.
 */
export async function logRestAudit(
	event: RequestEvent,
	params: Parameters<typeof logAuditFromEvent>[1]
): Promise<void> {
	await logAuditFromEvent(event, {
		...params,
		metadata: {
			...params.metadata,
			...credentialAuditMetadata(event.locals.apiKey ?? null),
			source: 'rest',
		},
	});
}

/** Parses and returns JSON body; throws 400 on invalid JSON. */
export async function parseBody<T = Record<string, unknown>>(event: RequestEvent): Promise<T> {
	try {
		return (await event.request.json()) as T;
	} catch {
		throw error(400, 'Invalid JSON body');
	}
}

export interface ApiMeta extends AwardMeta {
	/**
	 * F-03-021: surfaced exactly once per soft-limit breach window.
	 * The route the user just hit (`attachments.upload`,
	 * `users.uploadAvatar`, `teams.uploadLogo`) succeeded, but the
	 * upload pushed the user above their personal soft limit. The
	 * frontend shows a one-shot banner so the next attempt — which
	 * will block with 413 — doesn't surprise them.
	 */
	storageNotice?: { scope: 'user'; state: 'warn' };
}

export { buildGamificationMeta };

export const ok = (data: unknown, status = 200, meta?: ApiMeta) =>
	Response.json(
		{ ok: true, data, ...(meta && Object.keys(meta).length > 0 ? { meta } : {}) },
		{ status }
	);

export const fail = (message: string, status = 400, details?: Record<string, unknown>) =>
	Response.json({ ok: false, error: message, ...(details ? { details } : {}) }, { status });

/**
 * Validates URL search params against a Zod schema.
 * Converts searchParams to a plain object (empty strings → undefined for optional fields).
 * Throws 400 with validation details on failure.
 */
export function parseQuery<T>(event: RequestEvent, schema: ZodType<T>): T {
	const raw: Record<string, string> = {};
	for (const [key, value] of event.url.searchParams.entries()) {
		if (value !== '') raw[key] = value;
	}
	const result = schema.safeParse(raw);
	if (!result.success) {
		const msg = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
		throw error(400, `Invalid query parameters: ${msg}`);
	}
	return result.data;
}
