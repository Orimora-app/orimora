/**
 * Audit writes that failed and were swallowed (S0-7).
 *
 * Most audit writes are best-effort: the action they describe must not fail
 * because its audit row could not be written. That leaves a hole in the trail
 * nobody sees. Each such failure is counted here: as a Prometheus counter for
 * operators, and per team in Redis for the hint on the admin audit page.
 *
 * Redis, not Postgres: the usual reason an audit row cannot be written is the
 * database itself.
 */
import { logger } from '#lib/server/logger.ts';
import { getRedis } from '#lib/server/redis.ts';
import { recordAuditWriteFailureMetric } from '#lib/server/observability/metrics.ts';
import { dbErrorCode } from '#lib/server/collaboration/db-error.ts';

const SECONDS_PER_DAY = 86_400;
/** The hint disappears this long after the last failure. */
export const AUDIT_WRITE_FAILURE_RETENTION_DAYS = 30;

const keyOf = (teamId: string): string => `audit:write-failures:${teamId}`;

export interface AuditWriteFailures {
	count: number;
	firstAt: Date;
	lastAt: Date;
}

/**
 * Counts one audit event that was not written. Never throws: it runs where an
 * audit failure is being swallowed already.
 *
 * The error is logged by code only. Drizzle puts the query's parameters into
 * the message, here the event's metadata, IP address and user agent (M-7).
 */
export async function recordAuditWriteFailure(
	teamId: string,
	action: string,
	err: unknown,
	logContext?: Record<string, string | undefined>
): Promise<void> {
	logger.warn('Audit write failed; the event is missing from the audit trail', {
		...logContext,
		action,
		teamId,
		errorCode: dbErrorCode(err),
		errorName: err instanceof Error ? err.name : typeof err,
	});
	recordAuditWriteFailureMetric(action);
	try {
		const key = keyOf(teamId);
		const now = new Date().toISOString();
		await getRedis()
			.multi()
			.hincrby(key, 'count', 1)
			.hsetnx(key, 'firstAt', now)
			.hset(key, 'lastAt', now)
			.expire(key, AUDIT_WRITE_FAILURE_RETENTION_DAYS * SECONDS_PER_DAY)
			.exec();
	} catch (redisErr) {
		logger.warn('Could not count the failed audit write for the admin hint', {
			teamId,
			error: redisErr,
		});
	}
}

/**
 * What the admin audit page shows: how many audit events of this team were
 * not written in the retention window. `null` when none, or when Redis cannot
 * tell (logged; the page must still open).
 */
export async function getAuditWriteFailures(teamId: string): Promise<AuditWriteFailures | null> {
	try {
		const stored = await getRedis().hgetall(keyOf(teamId));
		const count = Number(stored.count);
		const firstAt = new Date(stored.firstAt ?? '');
		const lastAt = new Date(stored.lastAt ?? '');
		if (!Number.isInteger(count) || count < 1) return null;
		if (Number.isNaN(firstAt.getTime()) || Number.isNaN(lastAt.getTime())) return null;
		return { count, firstAt, lastAt };
	} catch (err) {
		logger.warn('Could not read the failed audit writes for the admin hint', {
			teamId,
			error: err,
		});
		return null;
	}
}
