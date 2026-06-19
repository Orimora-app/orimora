/**
 * Shared error taxonomy — Phase 1 foundation (audit M-1).
 *
 * A thin base hierarchy that classifies every error by *criticality* (`kind`)
 * and *retryability*, so the boundary (`mapAppError` in `api-helpers.ts`) can
 * derive HTTP status and alerting from the class alone instead of a 26-way
 * `instanceof` cascade.
 *
 * Taxonomy registry (Phase 4 — every custom error class is placed or
 * deliberately excluded; an unclassified error reaching `mapAppError` returns
 * `null` and bubbles to `handleError` as a tracked 500):
 *
 *   Under the taxonomy (classified by `kind`, flow through `mapAppError`):
 *     - InfrastructureError      → infrastructure
 *     - DomainError              ← MfaError, IdentityProviderError
 *     - ValidationError          ← ImageUploadError, AttachmentValidationError
 *     - AuthzError, AccessDeniedError (own structured-code mapping) → authz
 *
 *   Deliberately NOT under the taxonomy (each has a dedicated boundary that
 *   formats its own response — routing them through `mapAppError` would be
 *   wrong, not an omission):
 *     - OAuth: ClientRegistrationError / AuthorizeError / InvalidClientError /
 *       TokenError — RFC 6749/7591 error bodies, formatted by the OAuth endpoints.
 *     - SCIM: ScimError / ScimFilterError — RFC 7644 §3.12 error bodies
 *       (`scimErrorResponse`), carry their own HTTP status.
 *     - SsrfError / UnfurlError — outbound-request guards, caught by their
 *       callers and mapped to caller-specific results, never the request boundary.
 *     - GitMirrorError — background-queue internal (logged/retried), no request.
 *     - RowExpectedError — internal data-consistency invariant; SHOULD surface
 *       as a tracked 500 (it signals a bug, not a client-correctable condition).
 */

/** Criticality class of an error — drives both HTTP mapping and alerting. */
export type ErrorKind = 'infrastructure' | 'domain' | 'validation' | 'authz';

/**
 * Base class for all classified application errors. Abstract: throw a concrete
 * subclass (or one rehomed under it), never `AppError` directly.
 */
export abstract class AppError extends Error {
	/** Criticality class — see {@link ErrorKind}. */
	abstract readonly kind: ErrorKind;
	/** Whether retrying the same operation could plausibly succeed. */
	abstract readonly retryable: boolean;

	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		// Set once here so each subclass need not repeat `this.name = ...`.
		this.name = new.target.name;
	}
}

/** The dependency a failed infrastructure operation belongs to. */
export type InfrastructureSubsystem = 'db' | 'redis' | 'email' | 'storage' | 'external';

/**
 * A dependency Orimora relies on is unavailable or failed (DB, Redis, storage,
 * an external provider). At the boundary this ALWAYS escalates to the error
 * tracker and maps to 503 — it must never be silently swallowed (audit H-1).
 */
export class InfrastructureError extends AppError {
	readonly kind = 'infrastructure';
	readonly retryable = true;
	readonly subsystem: InfrastructureSubsystem;

	constructor(
		subsystem: InfrastructureSubsystem,
		options?: { cause?: unknown; message?: string }
	) {
		super(options?.message ?? `${subsystem} unavailable`, { cause: options?.cause });
		this.subsystem = subsystem;
	}
}

/** A business-rule violation (maps to 400). */
export class DomainError extends AppError {
	readonly kind = 'domain';
	readonly retryable = false;
}

/** The actor is not allowed to perform the action (maps to 403). */
export class AuthzError extends AppError {
	readonly kind = 'authz';
	readonly retryable = false;
}

/** Input failed semantic validation beyond schema parsing (maps to 422). */
export class ValidationError extends AppError {
	readonly kind = 'validation';
	readonly retryable = false;
}
