import type { RequestEvent } from '@sveltejs/kit';
import type { ValidatedScimToken } from '#lib/server/services/scim-tokens.ts';
import { logAuditEvent } from '#lib/server/services/audit.ts';
import type { AuditAction } from '#lib/server/services/audit-actions.ts';
import { logger } from '#lib/server/logger.ts';

/**
 * Shared SCIM 2.0 HTTP helpers (E2.3): the `application/scim+json` content type,
 * the SCIM `Error` schema, list-response shaping, and bearer-token auth.
 */
export const SCIM_CONTENT_TYPE = 'application/scim+json; charset=utf-8';

export const SCIM_ERROR_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:Error';
export const SCIM_LIST_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
export const SCIM_PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
export const SCIM_USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
export const SCIM_GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group';

/** Builds a SCIM JSON response with the correct content type. */
export function scimJson(
	body: unknown,
	status = 200,
	headers: Record<string, string> = {}
): Response {
	return new Response(status === 204 ? null : JSON.stringify(body), {
		status,
		headers: { 'Content-Type': SCIM_CONTENT_TYPE, ...headers },
	});
}

/** A SCIM error carrying its HTTP status + optional `scimType`. */
export class ScimError extends Error {
	constructor(
		public status: number,
		message: string,
		public scimType?: string
	) {
		super(message);
		this.name = 'ScimError';
	}
}

/** Maps a thrown `ScimError` to a response, or rethrows anything else. */
export function scimErrorResponse(err: unknown): Response {
	if (err instanceof ScimError) return scimError(err.status, err.message, err.scimType);
	throw err;
}

/** Builds a SCIM `Error` response (RFC 7644 §3.12). */
export function scimError(status: number, detail: string, scimType?: string): Response {
	const body: Record<string, unknown> = {
		schemas: [SCIM_ERROR_SCHEMA],
		status: String(status),
		detail,
	};
	if (scimType) body.scimType = scimType;
	return scimJson(body, status);
}

/** Wraps resources in a SCIM `ListResponse`. */
export function scimList(
	resources: unknown[],
	totalResults: number,
	startIndex: number,
	itemsPerPage: number
): Response {
	return scimJson({
		schemas: [SCIM_LIST_SCHEMA],
		totalResults,
		startIndex,
		itemsPerPage,
		Resources: resources,
	});
}

/**
 * Returns the validated SCIM token (with its team) for an authenticated request,
 * or null. The token is set on `locals` by the hooks Bearer branch.
 */
export function getScimAuth(event: RequestEvent): ValidatedScimToken | null {
	return event.locals.scimToken ?? null;
}

/**
 * A3-M-11: emit an audit event for a SCIM mutation. The actor is the SCIM token
 * (no human user), so `actorId` is null and the token id is recorded in
 * `metadata.scimTokenId`. Fire-and-forget: a failed audit write must never break
 * the provisioning response, so errors are logged, not thrown.
 */
export async function logScimMutation(
	event: RequestEvent,
	auth: ValidatedScimToken,
	params: {
		action: AuditAction;
		resourceType: string;
		resourceId?: string;
		metadata?: Record<string, unknown>;
	}
): Promise<void> {
	try {
		await logAuditEvent(event.locals.db, {
			teamId: auth.teamId,
			actorId: null,
			action: params.action,
			resourceType: params.resourceType,
			resourceId: params.resourceId,
			metadata: { scimTokenId: auth.id, ...params.metadata },
			ipAddress: event.getClientAddress(),
			userAgent: event.request.headers.get('user-agent') ?? undefined,
		});
	} catch (err) {
		logger.error('Failed to write SCIM audit event', {
			action: params.action,
			scimTokenId: auth.id,
			error: err,
		});
	}
}

/**
 * Optimistic-concurrency check (RFC 7644 §3.14): when the client sends
 * `If-Match`, the request only proceeds if it names the resource's current
 * version. Returns true (→ caller responds 412) on mismatch. `*` always matches;
 * weak-validator (`W/`) prefixes are ignored in the comparison.
 */
export function ifMatchMismatch(event: RequestEvent, version: string): boolean {
	const ifMatch = event.request.headers.get('If-Match');
	if (!ifMatch || ifMatch.trim() === '*') return false;
	const norm = (s: string) => s.replace(/^W\//i, '').replaceAll('"', '').trim();
	const wanted = norm(version);
	return !ifMatch.split(',').some((t) => norm(t) === wanted);
}

/** Parses `startIndex` (1-based) + `count` (capped) into offset/limit. */
export function parseScimPaging(url: URL, maxCount = 100): { startIndex: number; count: number } {
	const rawStart = parseInt(url.searchParams.get('startIndex') ?? '1', 10);
	const startIndex = Number.isFinite(rawStart) && rawStart >= 1 ? rawStart : 1;
	const rawCount = parseInt(url.searchParams.get('count') ?? String(maxCount), 10);
	const count = Number.isFinite(rawCount) ? Math.min(Math.max(rawCount, 0), maxCount) : maxCount;
	return { startIndex, count };
}
