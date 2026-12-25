import { eq, desc, and, lt } from 'drizzle-orm';
import type { DbOrTx } from '../db';
import { auditEvents, type AuditOutcome, type AuditSeverity } from '../db/schema';
import { getCorrelationId } from '#lib/server/observability/request-context.ts';
import { recordAuditMetric } from '#lib/server/observability/metrics.ts';
import { recordAuditWriteFailure } from '#lib/server/services/audit-write-failures.ts';
import type { AuditAction } from './audit-actions';
import type { ValidatedApiKey } from './api-keys';

export interface LogEventParams {
	teamId: string;
	/**
	 * The human user who performed the action, or `null` for machine actors that
	 * have no user identity — e.g. SCIM provisioning, where the actor is the SCIM
	 * token (record its id in `metadata.scimTokenId`). A3-M-11. The `actor_id`
	 * column is nullable (FK SET NULL).
	 */
	actorId: string | null;
	/** E1.3 — must be a registered verb from `audit-actions.ts` (typo-proof). */
	action: AuditAction;
	resourceType: string;
	resourceId?: string;
	metadata?: Record<string, unknown>;
	ipAddress?: string;
	/** Client User-Agent (E3.1). */
	userAgent?: string;
	/**
	 * Per-request correlation id (E3.1). Defaults to the ambient request
	 * correlation id when omitted, so the event joins with the request's logs.
	 */
	correlationId?: string;
	/** Defaults to 'success' (E3.1). */
	outcome?: AuditOutcome;
	/** Defaults to 'info' (E3.1). */
	severity?: AuditSeverity;
}

/**
 * How the caller authenticated, as audit metadata: a browser session, an API
 * key (`apiKeyId`) or an MCP OAuth token (`oauthClientId` is stable,
 * `oauthTokenId` changes on every refresh). IDs only, never the credential.
 */
export function credentialAuditMetadata(
	credential: ValidatedApiKey | null
): Record<string, string> {
	if (!credential) return { authKind: 'session' };
	if (credential.oauthClientId !== undefined) {
		return {
			authKind: 'oauth',
			oauthClientId: credential.oauthClientId,
			oauthTokenId: credential.id,
		};
	}
	return { authKind: 'api_key', apiKeyId: credential.id };
}

/**
 * Records an audit event. Fire-and-forget safe.
 */
export async function logAuditEvent(db: DbOrTx, params: LogEventParams): Promise<void> {
	const outcome = params.outcome ?? 'success';
	await db.insert(auditEvents).values({
		teamId: params.teamId,
		actorId: params.actorId,
		action: params.action,
		resourceType: params.resourceType,
		resourceId: params.resourceId ?? null,
		metadata: params.metadata ?? null,
		ipAddress: params.ipAddress ?? null,
		userAgent: params.userAgent ?? null,
		correlationId: params.correlationId ?? getCorrelationId() ?? null,
		outcome,
		severity: params.severity ?? 'info',
	});
	recordAuditMetric(params.action, outcome);
}

/**
 * Best-effort audit write for the non-blocking path: records the event but
 * never lets an audit failure break the surrounding operation. Unlike a bare
 * `.catch(() => {})`, the failure stays visible: in the logs (no PII, the
 * action verb and ids only), as a metric and on the admin audit page
 * (`audit-write-failures.ts`). Use this instead of swallowing.
 */
export async function auditBestEffort(
	db: DbOrTx,
	params: LogEventParams,
	/** Ids worth having in the log if the row is lost. No PII, no content. */
	logContext?: Record<string, string | undefined>
): Promise<void> {
	try {
		await logAuditEvent(db, params);
	} catch (err) {
		await recordAuditWriteFailure(params.teamId, params.action, err, logContext);
	}
}

/**
 * Lists audit events for a team, newest first.
 */
export async function listAuditEvents(
	db: DbOrTx,
	teamId: string,
	opts?: { limit?: number; before?: Date }
) {
	const limit = opts?.limit ?? 50;
	const conditions = [eq(auditEvents.teamId, teamId)];
	if (opts?.before) {
		conditions.push(lt(auditEvents.createdAt, opts.before));
	}

	return db
		.select()
		.from(auditEvents)
		.where(and(...conditions))
		.orderBy(desc(auditEvents.createdAt))
		.limit(limit);
}

/**
 * Purges audit events older than the given number of days.
 */
export async function purgeOldAuditEvents(db: DbOrTx, retentionDays: number): Promise<number> {
	const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
	const result = await db
		.delete(auditEvents)
		.where(lt(auditEvents.createdAt, cutoff))
		.returning({ id: auditEvents.id });
	return result.length;
}
