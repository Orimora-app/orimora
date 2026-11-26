import { and, asc, eq, gt, sql } from 'drizzle-orm';
import { createHmac, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { open } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import dgram from 'node:dgram';
import net from 'node:net';
import type postgres from 'postgres';
import type { DbOrTx, DB } from '#lib/server/db/index.ts';
import { auditEvents, auditExportCursor, type AuditEvent } from '#lib/server/db/schema/index.ts';
import { config } from '#lib/server/config.ts';
import { logger } from '#lib/server/logger.ts';
import { safeOutboundFetch } from '#lib/server/utils/safe-outbound-fetch.ts';

/**
 * E3.2 — Audit SIEM export. Streams new audit events to the configured sinks with
 * at-least-once delivery and a persisted cursor (see internal/audit-siem-export-design-e3.2.md).
 *
 * A3-I-3 (erasure limitation, by design): once an event is delivered to an
 * external sink it lives in the Controller's own infrastructure and is beyond
 * our reach. In-Service account deletion / data-subject erasure does NOT
 * propagate to already-exported copies — that is the Controller's responsibility
 * under their own retention policy. Documented in the DPA template (§9).
 */

const DEFAULT_STREAM = 'default';
const MAX_BATCHES_PER_RUN = 50;
// Postgres advisory-lock key (arbitrary, app-unique) so only one instance drains.
const ADVISORY_LOCK_KEY = 0x0a0d17e2;

// ── Cursor ──────────────────────────────────────────────────────────────────

export async function getCursor(db: DbOrTx, stream = DEFAULT_STREAM): Promise<number> {
	const [row] = await db
		.select({ lastSeq: auditExportCursor.lastSeq })
		.from(auditExportCursor)
		.where(eq(auditExportCursor.stream, stream))
		.limit(1);
	// bigint can surface as a string depending on the driver path — normalise.
	return Number(row?.lastSeq ?? 0);
}

export async function bumpCursor(db: DbOrTx, seq: number, stream = DEFAULT_STREAM): Promise<void> {
	await db
		.insert(auditExportCursor)
		.values({ stream, lastSeq: seq, updatedAt: new Date() })
		.onConflictDoUpdate({
			target: auditExportCursor.stream,
			set: { lastSeq: seq, updatedAt: new Date() },
		});
}

/**
 * New events after `afterSeq`, seq-ordered. A visibility lag excludes very recent
 * rows so a transaction that was assigned a lower seq but committed late isn't
 * skipped by the cursor.
 *
 * KNOWN RESIDUAL (audit F4): `seq` (bigserial) and `created_at` (defaultNow =
 * transaction-start time) are both stamped at INSERT, not at COMMIT. A transaction
 * that inserts an audit row and then stays open LONGER than `lagSeconds` can have
 * that row's seq fall below an already-advanced cursor and be skipped. This is safe
 * for this app because audit events are written either after the response
 * (`logAuditFromEvent`) or inside short service transactions — never inside a
 * transaction held open longer than the lag. **Constraint: do not write audit
 * events inside long-running transactions.** A fully commit-ordered exporter would
 * require WAL/logical decoding (a watermark on the snapshot xmin) — deferred; see
 * internal/audit-siem-export-design-e3.2.md.
 */
export async function readBatch(
	db: DbOrTx,
	afterSeq: number,
	limit: number,
	lagSeconds: number
): Promise<AuditEvent[]> {
	return db
		.select()
		.from(auditEvents)
		.where(
			and(
				gt(auditEvents.seq, afterSeq),
				sql`${auditEvents.createdAt} < now() - (${lagSeconds} * interval '1 second')`
			)
		)
		.orderBy(asc(auditEvents.seq))
		.limit(limit);
}

/** Backlog: events still beyond the cursor (for the admin status view). */
export async function countBacklog(db: DbOrTx, stream = DEFAULT_STREAM): Promise<number> {
	const cursor = await getCursor(db, stream);
	const [row] = await db
		.select({ n: sql<number>`count(*)::int` })
		.from(auditEvents)
		.where(gt(auditEvents.seq, cursor));
	return row?.n ?? 0;
}

// ── Formatting (pure) ─────────────────────────────────────────────────────────

export function eventToJson(e: AuditEvent): Record<string, unknown> {
	return {
		id: e.id,
		seq: e.seq,
		timestamp: e.createdAt.toISOString(),
		teamId: e.teamId,
		actorId: e.actorId,
		action: e.action,
		resourceType: e.resourceType,
		resourceId: e.resourceId,
		outcome: e.outcome,
		severity: e.severity,
		ip: e.ipAddress,
		userAgent: e.userAgent,
		correlationId: e.correlationId,
		metadata: e.metadata,
	};
}

const SYSLOG_FACILITY = 16; // local0
const SEVERITY_TO_SYSLOG: Record<string, number> = { info: 6, warning: 4, critical: 2 };

/** One RFC 5424 line for an event. MSG is the event JSON; STRUCTURED-DATA is nil. */
export function formatSyslog(e: AuditEvent, host: string, app = 'orimora'): string {
	const sev = SEVERITY_TO_SYSLOG[e.severity] ?? 6;
	const pri = SYSLOG_FACILITY * 8 + sev;
	const ts = e.createdAt.toISOString();
	const msgId = e.action.replace(/\s+/g, '_');
	return `<${pri}>1 ${ts} ${host} ${app} - ${msgId} - ${JSON.stringify(eventToJson(e))}`;
}

// ── Sinks ──────────────────────────────────────────────────────────────────

// F8 (audit 2026-06-01): order matters. The **file** sink (non-idempotent append)
// MUST be last, so a failure in an earlier sink throws before the append runs and
// the batch is never appended twice on the cursor-driven retry. Network sinks
// (http/syslog) may see retried duplicates — downstream must dedupe on event `id`.
function activeSinks(): string[] {
	const s: string[] = [];
	if (config.auditExport.httpUrl) s.push('http');
	if (config.auditExport.syslogHost) s.push('syslog');
	if (config.auditExport.filePath) s.push('file'); // keep last (see above)
	return s;
}

export function isAuditExportEnabled(): boolean {
	return activeSinks().length > 0;
}

async function sendHttp(events: AuditEvent[]): Promise<void> {
	const body = JSON.stringify({ events: events.map(eventToJson) });
	const headers: Record<string, string> = { 'content-type': 'application/json' };
	if (config.auditExport.httpSecret) {
		// A3-L-13: sign `${timestamp}.${body}` and emit `t=,v=` (the same
		// anti-replay scheme as the webhook subsystem) instead of signing the body
		// alone — a body-only signature is replayable. The receiver verifies the
		// HMAC AND that `t` is recent.
		const timestamp = Math.floor(Date.now() / 1000);
		const sig = createHmac('sha256', config.auditExport.httpSecret)
			.update(`${timestamp}.${body}`)
			.digest('hex');
		headers['x-orimora-signature'] = `t=${timestamp},v=${sig}`;
		headers['x-orimora-timestamp'] = String(timestamp);
	}
	const { response } = await safeOutboundFetch(config.auditExport.httpUrl, {
		init: { method: 'POST', headers, body },
		timeoutMs: 10000,
	});
	if (!response.ok) throw new Error(`audit-export http sink: HTTP ${response.status}`);
}

async function sendSyslog(events: AuditEvent[]): Promise<void> {
	const host = hostname();
	const lines = events.map((e) => formatSyslog(e, host));
	const { syslogHost, syslogPort, syslogProtocol } = config.auditExport;

	if (syslogProtocol === 'tcp') {
		await new Promise<void>((resolve, reject) => {
			const socket = net.connect(syslogPort, syslogHost);
			socket.setTimeout(10000);
			socket.on('error', reject);
			socket.on('timeout', () => socket.destroy(new Error('syslog tcp timeout')));
			socket.on('connect', () => {
				// Octet-counting framing would be stricter; newline framing is widely accepted.
				socket.end(lines.map((l) => l + '\n').join(''), () => resolve());
			});
		});
		return;
	}

	// UDP: one datagram per line.
	await new Promise<void>((resolve, reject) => {
		const socket = dgram.createSocket('udp4');
		let remaining = lines.length;
		if (remaining === 0) {
			socket.close();
			resolve();
			return;
		}
		const done = (err?: Error | null) => {
			if (err) {
				socket.close();
				reject(err);
				return;
			}
			if (--remaining === 0) {
				socket.close();
				resolve();
			}
		};
		for (const line of lines) {
			const buf = Buffer.from(line);
			socket.send(buf, 0, buf.length, syslogPort, syslogHost, done);
		}
	});
}

async function sendFile(events: AuditEvent[]): Promise<void> {
	const ndjson = events.map((e) => JSON.stringify(eventToJson(e))).join('\n') + '\n';
	// A3-I-2: harden the local PII sink. The file path is operator-configured
	// (ENV, no remote surface), but a symlink planted at filePath would otherwise
	// redirect the audit trail or be abused to append to an arbitrary file.
	//   - O_NOFOLLOW: refuse to open if the final path component is a symlink (ELOOP).
	//   - O_APPEND:   atomic appends, never truncate an existing trail.
	//   - mode 0o600: a freshly created trail is owner-only, not world-readable
	//                 via a permissive umask (PII at rest).
	const handle = await open(
		config.auditExport.filePath,
		fsConstants.O_WRONLY | fsConstants.O_APPEND | fsConstants.O_CREAT | fsConstants.O_NOFOLLOW,
		0o600
	);
	try {
		await handle.appendFile(ndjson, 'utf-8');
	} finally {
		await handle.close();
	}
}

/** Status for the admin page: which sinks, cursor position, and backlog. */
export interface AuditExportStatus {
	enabled: boolean;
	sinks: string[];
	lastSeq: number;
	backlog: number;
	lastUpdatedAt: string | null;
	flushIntervalSeconds: number;
}

export async function getAuditExportStatus(db: DbOrTx): Promise<AuditExportStatus> {
	const [row] = await db
		.select({ updatedAt: auditExportCursor.updatedAt })
		.from(auditExportCursor)
		.where(eq(auditExportCursor.stream, DEFAULT_STREAM))
		.limit(1);
	return {
		enabled: isAuditExportEnabled(),
		sinks: activeSinks(),
		lastSeq: await getCursor(db),
		backlog: await countBacklog(db),
		lastUpdatedAt: row?.updatedAt ? row.updatedAt.toISOString() : null,
		flushIntervalSeconds: config.auditExport.flushIntervalSeconds,
	};
}

/**
 * Deliver a synthetic event to the configured sinks (admin "Test" button). Not
 * persisted to the audit log — it only exercises the transport/format.
 */
export async function sendTestEvent(): Promise<void> {
	const event = {
		id: randomUUID(),
		teamId: '00000000-0000-0000-0000-000000000000',
		actorId: null,
		action: 'audit.export_test',
		resourceType: 'system',
		resourceId: null,
		metadata: { test: true },
		ipAddress: null,
		userAgent: null,
		correlationId: null,
		outcome: 'success',
		severity: 'info',
		createdAt: new Date(),
		seq: 0,
	} as AuditEvent;
	await deliverToSinks([event]);
}

/** Fan out a batch to every configured sink. Throws if ANY sink fails (→ no cursor advance). */
export async function deliverToSinks(events: AuditEvent[]): Promise<void> {
	const sinks = activeSinks();
	for (const sink of sinks) {
		if (sink === 'http') await sendHttp(events);
		else if (sink === 'syslog') await sendSyslog(events);
		else if (sink === 'file') await sendFile(events);
	}
}

// ── Drain loop ────────────────────────────────────────────────────────────────

export type DeliverFn = (events: AuditEvent[]) => Promise<void>;

/**
 * Drain new events to `deliver` in seq order, advancing the cursor only after a
 * batch is delivered. If `deliver` throws, the cursor is NOT advanced — the same
 * batch is re-read next run (at-least-once; downstream dedups on event id).
 * Pure of config gating / locking so it's directly testable.
 */
export async function drainOnce(
	db: DbOrTx,
	deliver: DeliverFn,
	opts: { batchSize: number; lagSeconds: number; maxBatches?: number; stream?: string }
): Promise<{ exported: number; batches: number }> {
	const stream = opts.stream ?? DEFAULT_STREAM;
	const maxBatches = opts.maxBatches ?? MAX_BATCHES_PER_RUN;
	let cursor = await getCursor(db, stream);
	let exported = 0;
	let batches = 0;

	for (let i = 0; i < maxBatches; i++) {
		const rows = await readBatch(db, cursor, opts.batchSize, opts.lagSeconds);
		if (rows.length === 0) break;
		await deliver(rows); // throws on sink failure → cursor stays put (replay)
		cursor = Number(rows[rows.length - 1]!.seq);
		await bumpCursor(db, cursor, stream);
		exported += rows.length;
		batches++;
	}
	return { exported, batches };
}

/** SQLSTATE `admin_shutdown`: what a connection gets back when it ends its own backend. */
const OWN_BACKEND_TERMINATED = '57P01';

/**
 * Ends a reserved connection for good, so Postgres drops every session-level
 * lock it still holds. A reserved connection has no `end()` of its own, and
 * releasing it would hand the next query a connection that still holds the lock.
 * So the connection ends its own backend; the pool opens a fresh one on demand.
 */
export async function terminateReservedConnection(reserved: postgres.ReservedSql): Promise<void> {
	try {
		await reserved`select pg_terminate_backend(pg_backend_pid())`;
	} catch (err) {
		// Ending its own backend fails the query that asked for it. Anything else
		// means the connection may live on with the lock: say so.
		if ((err as { code?: string }).code !== OWN_BACKEND_TERMINATED) {
			logger.error('audit-export could not end its locked connection', {
				error: err instanceof Error ? err.message : String(err),
			});
		}
	} finally {
		reserved.release();
	}
}

/**
 * Production entry point: gated on configured sinks, guarded by a Postgres
 * **session** advisory lock so only one instance drains at a time.
 *
 * Audit F3: the lock is a session-level lock, so acquire/drain/release MUST run on
 * the SAME backend connection — otherwise the unlock hits a different pooled
 * connection (no-op) and the lock leaks, silently halting all future exports.
 * We pin one connection via postgres-js `reserve()` for the whole run and release
 * it in `finally`. (We deliberately do NOT wrap the drain in a transaction: sink
 * delivery is network I/O and must not hold a DB transaction open.)
 */
export async function runAuditExport(db: DB): Promise<{ exported: number; batches: number }> {
	if (!isAuditExportEnabled()) return { exported: 0, batches: 0 };

	// Hold the lock on ONE reserved connection for the whole run; the drain itself
	// runs on the pooled `db` while this instance holds it. Acquire and release on
	// the same `reserved` connection → the unlock can't miss (no leak); a second
	// instance's pg_try_advisory_lock on the same key returns false and skips.
	const reserved = await db.$client.reserve();
	let lockHeld = false;
	let unlockFailed = false;
	try {
		const [row] = await reserved<
			{ locked: boolean }[]
		>`select pg_try_advisory_lock(${ADVISORY_LOCK_KEY}) as locked`;
		if (!row?.locked) return { exported: 0, batches: 0 };
		lockHeld = true;

		try {
			return await drainOnce(db, deliverToSinks, {
				batchSize: config.auditExport.batchSize,
				lagSeconds: config.auditExport.visibilityLagSeconds,
			});
		} catch (err) {
			logger.error('audit-export run failed', {
				error: err instanceof Error ? err.message : String(err),
			});
			return { exported: 0, batches: 0 };
		} finally {
			// A3-L-14: a throwing unlock must not let the connection return to the
			// pool with the session lock still held (that would silently stall all
			// future exports). Capture the failure and destroy the connection below.
			try {
				await reserved`select pg_advisory_unlock(${ADVISORY_LOCK_KEY})`;
			} catch (unlockErr) {
				unlockFailed = true;
				logger.error('audit-export advisory-unlock failed — destroying connection', {
					error: unlockErr instanceof Error ? unlockErr.message : String(unlockErr),
				});
			}
		}
	} finally {
		if (lockHeld && unlockFailed) {
			// End the connection so Postgres drops its session-level advisory lock
			// — `release()` alone would pool it WITH the still-held lock.
			await terminateReservedConnection(reserved);
		} else {
			reserved.release();
		}
	}
}
