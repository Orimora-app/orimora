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

/**
 * How long a request waits for Redis here. The shared client has no command
 * timeout, and a stalled socket must not hold up an action that is done.
 */
const REDIS_WAIT_MS = 500;

/** `work`, or a rejection once {@link REDIS_WAIT_MS} have passed. */
async function withinRedisWait<T>(work: Promise<T>): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error('Redis did not answer in time')), REDIS_WAIT_MS);
	});
	try {
		return await Promise.race([work, timeout]);
	} finally {
		clearTimeout(timer);
	}
}

/** Drizzle's query errors start like this and carry the query's parameters. */
const QUERY_ERROR_PREFIX = 'Failed query';

/** The message of an error that cannot hold query parameters, else `undefined`. */
function safeMessage(err: unknown): string | undefined {
	if (!(err instanceof Error) || dbErrorCode(err) !== null) return undefined;
	return err.message.startsWith(QUERY_ERROR_PREFIX) ? undefined : err.message;
}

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
 * A database error is logged by code only. Drizzle puts the query's
 * parameters into the message, here the event's metadata, IP address and user
 * agent (M-7). Any other error is logged with its message.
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
		errorMessage: safeMessage(err),
	});
	recordAuditWriteFailureMetric(action);
	try {
		const key = keyOf(teamId);
		const now = new Date().toISOString();
		await withinRedisWait(
			getRedis()
				.multi()
				.hincrby(key, 'count', 1)
				.hsetnx(key, 'firstAt', now)
				.hset(key, 'lastAt', now)
				.expire(key, AUDIT_WRITE_FAILURE_RETENTION_DAYS * SECONDS_PER_DAY)
				.exec()
		);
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
		const stored = await withinRedisWait(getRedis().hgetall(keyOf(teamId)));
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
