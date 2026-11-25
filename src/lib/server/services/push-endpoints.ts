import { randomBytes, randomUUID } from 'node:crypto';
import { and, desc, eq, gte, isNull } from 'drizzle-orm';
import type { DbOrTx } from '#lib/server/db/index.ts';
import {
	pushEndpoints,
	pushAutoSends,
	pushDeliveries,
	collections,
	type PushDeliveryTrigger,
} from '#lib/server/db/schema/index.ts';
import { config } from '#lib/server/config.ts';
import { encrypt, decrypt } from '#lib/server/crypto.ts';
import { validateWebhookUrl } from '#lib/server/utils/ssrf.ts';
import { tiptapJsonToMarkdown } from '#lib/utils/markdown.ts';
import { slugify } from '#lib/utils/slug.ts';
import { logger } from '#lib/server/logger.ts';
import { assertResourceAccess, AccessDeniedError, type ServiceActor } from './access-control';
import { findDocument } from './document-queries';
import { signPayload, deliverWebhook } from './webhooks';
import { auditBestEffort } from './audit';

/**
 * "Senden an" (Mechanik B, internal/backlog/design-send-to.md): document-based push to
 * scopeless endpoints. Built ONLY on surviving neutral primitives
 * (safeOutboundFetch via deliverWebhook, signPayload, encrypt/decrypt) — never on
 * publishing-channels, which is slated for teardown.
 *
 * Authorization split (matches existing patterns):
 *   - Endpoint CRUD = `publishing.manage` — a resource-free capability checked at
 *     the ROUTE (like the publishing.channels routes); the service team-scopes.
 *   - Send / auto-send = resource-aware: `assertResourceAccess(document, 'read',
 *     {capability:'document.send'})` IN the service (sending egresses content).
 */

const SECRET_KEY = config.publishingEncryptionKey;
const SEND_GATE = { capability: 'document.send' as const };
const MIN_SECRET_LEN = 16;

export interface PushEndpointApi {
	id: string;
	label: string;
	url: string;
	enabled: boolean;
	lastDispatchedAt: Date | null;
	lastErrorAt: Date | null;
	lastErrorMessage: string | null;
	createdAt: Date;
}

/** Strips the encrypted secret — never leaves the server. */
function sanitizeEndpoint(row: {
	id: string;
	label: string;
	url: string;
	enabled: boolean;
	lastDispatchedAt: Date | null;
	lastErrorAt: Date | null;
	lastErrorMessage: string | null;
	createdAt: Date;
}): PushEndpointApi {
	return {
		id: row.id,
		label: row.label,
		url: row.url,
		enabled: row.enabled,
		lastDispatchedAt: row.lastDispatchedAt,
		lastErrorAt: row.lastErrorAt,
		lastErrorMessage: row.lastErrorMessage,
		createdAt: row.createdAt,
	};
}

const API_COLUMNS = {
	id: pushEndpoints.id,
	label: pushEndpoints.label,
	url: pushEndpoints.url,
	enabled: pushEndpoints.enabled,
	lastDispatchedAt: pushEndpoints.lastDispatchedAt,
	lastErrorAt: pushEndpoints.lastErrorAt,
	lastErrorMessage: pushEndpoints.lastErrorMessage,
	createdAt: pushEndpoints.createdAt,
} as const;

export interface CreatePushEndpointInput {
	label: string;
	url: string;
	/** Optional HMAC secret; generated (32 random bytes) when absent/too short. */
	secret?: string;
}

/**
 * Creates a push endpoint. SSRF-validates the URL and stores only the AES-256-GCM
 * ciphertext of the signing secret. Returns the raw secret ONCE.
 */
export async function createPushEndpoint(
	db: DbOrTx,
	teamId: string,
	createdById: string,
	input: CreatePushEndpointInput
): Promise<{ endpoint: PushEndpointApi; secret: string }> {
	await validateWebhookUrl(input.url);

	const secret =
		input.secret && input.secret.length >= MIN_SECRET_LEN
			? input.secret
			: randomBytes(32).toString('hex');
	const secretEncrypted = encrypt(secret, SECRET_KEY);

	const [row] = await db
		.insert(pushEndpoints)
		.values({ teamId, createdById, label: input.label, url: input.url, secretEncrypted })
		.returning(API_COLUMNS);

	await auditBestEffort(db, {
		teamId,
		actorId: createdById,
		action: 'push_endpoint.create',
		resourceType: 'push_endpoint',
		resourceId: row!.id,
		metadata: { label: row!.label, url: row!.url },
	});

	return { endpoint: sanitizeEndpoint(row!), secret };
}

export async function listPushEndpoints(db: DbOrTx, teamId: string): Promise<PushEndpointApi[]> {
	const rows = await db
		.select(API_COLUMNS)
		.from(pushEndpoints)
		.where(eq(pushEndpoints.teamId, teamId))
		.orderBy(desc(pushEndpoints.createdAt));
	return rows.map(sanitizeEndpoint);
}

export interface UpdatePushEndpointInput {
	label?: string;
	url?: string;
	/** When present + long enough, rotates the signing secret. */
	secret?: string;
	enabled?: boolean;
}

/** Team-scoped update. Returns null if no endpoint matches (id, team). */
export async function updatePushEndpoint(
	db: DbOrTx,
	teamId: string,
	id: string,
	actorId: string,
	input: UpdatePushEndpointInput
): Promise<PushEndpointApi | null> {
	if (input.url !== undefined) await validateWebhookUrl(input.url);

	const patch: Record<string, unknown> = { updatedAt: new Date() };
	if (input.label !== undefined) patch.label = input.label;
	if (input.url !== undefined) patch.url = input.url;
	if (input.enabled !== undefined) patch.enabled = input.enabled;
	if (input.secret !== undefined && input.secret.length >= MIN_SECRET_LEN) {
		patch.secretEncrypted = encrypt(input.secret, SECRET_KEY);
	}

	const [row] = await db
		.update(pushEndpoints)
		.set(patch)
		.where(and(eq(pushEndpoints.id, id), eq(pushEndpoints.teamId, teamId)))
		.returning(API_COLUMNS);
	if (!row) return null;

	await auditBestEffort(db, {
		teamId,
		actorId,
		action: 'push_endpoint.update',
		resourceType: 'push_endpoint',
		resourceId: id,
		metadata: { label: row.label },
	});

	return sanitizeEndpoint(row);
}

/** Team-scoped delete. Returns true if a row was removed. */
export async function deletePushEndpoint(
	db: DbOrTx,
	teamId: string,
	id: string,
	actorId: string
): Promise<boolean> {
	const deleted = await db
		.delete(pushEndpoints)
		.where(and(eq(pushEndpoints.id, id), eq(pushEndpoints.teamId, teamId)))
		.returning({ id: pushEndpoints.id });
	if (deleted.length === 0) return false;

	await auditBestEffort(db, {
		teamId,
		actorId,
		action: 'push_endpoint.delete',
		resourceType: 'push_endpoint',
		resourceId: id,
	});
	return true;
}

/**
 * Loads + decrypts an endpoint's signing secret at delivery time (A3-M-25: the
 * secret never sits in the Redis job payload). Returns null if the endpoint was
 * deleted between enqueue and delivery.
 */
export async function loadPushEndpointSecretById(
	db: DbOrTx,
	endpointId: string
): Promise<string | null> {
	const [row] = await db
		.select({ secretEncrypted: pushEndpoints.secretEncrypted })
		.from(pushEndpoints)
		.where(eq(pushEndpoints.id, endpointId))
		.limit(1);
	if (!row?.secretEncrypted) return null;
	return decrypt(row.secretEncrypted, SECRET_KEY);
}

/** Resolves a team-owned endpoint id, or throws NOT_FOUND (no enumeration). */
async function requireTeamEndpoint(
	db: DbOrTx,
	teamId: string,
	endpointId: string
): Promise<{ id: string; enabled: boolean }> {
	const [row] = await db
		.select({ id: pushEndpoints.id, enabled: pushEndpoints.enabled })
		.from(pushEndpoints)
		.where(and(eq(pushEndpoints.id, endpointId), eq(pushEndpoints.teamId, teamId)))
		.limit(1);
	if (!row) {
		throw new AccessDeniedError('NOT_FOUND', { kind: 'document', id: endpointId });
	}
	return row;
}

/**
 * Manually send a document to an endpoint. Two-level auth: `document.send`
 * capability + `read` on the document; the endpoint must belong to the team.
 * Enqueues the delivery (idempotent jobId) — does not block on the HTTP call.
 */
export async function sendDocumentToEndpoint(
	db: DbOrTx,
	actor: ServiceActor,
	documentId: string,
	endpointId: string
): Promise<void> {
	await assertResourceAccess(db, actor, { kind: 'document', id: documentId }, 'read', SEND_GATE);
	const endpoint = await requireTeamEndpoint(db, actor.teamId, endpointId);
	if (!endpoint.enabled) {
		throw new AccessDeniedError('NO_PERMISSION', { kind: 'document', id: endpointId });
	}

	const { queuePushDelivery } = await import('#lib/server/queues/index.ts');
	await queuePushDelivery({ endpointId, documentId, teamId: actor.teamId, trigger: 'manual' });

	await auditBestEffort(db, {
		teamId: actor.teamId,
		actorId: actor.userId,
		action: 'push.send',
		resourceType: 'document',
		resourceId: documentId,
		metadata: { endpointId, trigger: 'manual' },
	});
}

/**
 * Toggle the per-document auto-on-publish opt-in for an endpoint. Same two-level
 * auth as send. Upserts/deletes the `push_auto_sends` row idempotently.
 */
export async function toggleAutoSend(
	db: DbOrTx,
	actor: ServiceActor,
	documentId: string,
	endpointId: string,
	enabled: boolean
): Promise<void> {
	await assertResourceAccess(db, actor, { kind: 'document', id: documentId }, 'read', SEND_GATE);
	await requireTeamEndpoint(db, actor.teamId, endpointId);

	if (enabled) {
		await db
			.insert(pushAutoSends)
			.values({ teamId: actor.teamId, documentId, endpointId, createdById: actor.userId })
			.onConflictDoNothing({
				target: [pushAutoSends.documentId, pushAutoSends.endpointId],
			});
	} else {
		await db
			.delete(pushAutoSends)
			.where(
				and(
					eq(pushAutoSends.documentId, documentId),
					eq(pushAutoSends.endpointId, endpointId)
				)
			);
	}

	await auditBestEffort(db, {
		teamId: actor.teamId,
		actorId: actor.userId,
		action: 'push.auto_send.set',
		resourceType: 'document',
		resourceId: documentId,
		metadata: { endpointId, enabled },
	});
}

export interface PushDeliveryApi {
	id: string;
	endpointId: string | null;
	documentId: string | null;
	trigger: PushDeliveryTrigger;
	status: string;
	httpStatus: number | null;
	errorMessage: string | null;
	createdAt: Date;
	deliveredAt: Date | null;
}

/** Recent delivery history for a team, optionally filtered to one endpoint. */
export async function listPushDeliveries(
	db: DbOrTx,
	teamId: string,
	opts: { endpointId?: string; limit?: number } = {}
): Promise<PushDeliveryApi[]> {
	const where = opts.endpointId
		? and(eq(pushDeliveries.teamId, teamId), eq(pushDeliveries.endpointId, opts.endpointId))
		: eq(pushDeliveries.teamId, teamId);
	return db
		.select({
			id: pushDeliveries.id,
			endpointId: pushDeliveries.endpointId,
			documentId: pushDeliveries.documentId,
			trigger: pushDeliveries.trigger,
			status: pushDeliveries.status,
			httpStatus: pushDeliveries.httpStatus,
			errorMessage: pushDeliveries.errorMessage,
			createdAt: pushDeliveries.createdAt,
			deliveredAt: pushDeliveries.deliveredAt,
		})
		.from(pushDeliveries)
		.where(where)
		.orderBy(desc(pushDeliveries.createdAt))
		.limit(Math.min(opts.limit ?? 50, 200));
}

/**
 * Endpoint ids a document auto-sends to (for the UI toggles). Two-level auth:
 * `document.send` capability + `read` on the document — same gate as send/toggle,
 * so listing can't reveal a document's auto-send config without read access (IDOR).
 */
export async function listAutoSendEndpointIds(
	db: DbOrTx,
	actor: ServiceActor,
	documentId: string
): Promise<string[]> {
	await assertResourceAccess(db, actor, { kind: 'document', id: documentId }, 'read', SEND_GATE);
	const rows = await db
		.select({ endpointId: pushAutoSends.endpointId })
		.from(pushAutoSends)
		.where(
			and(eq(pushAutoSends.teamId, actor.teamId), eq(pushAutoSends.documentId, documentId))
		);
	return rows.map((r) => r.endpointId);
}

// ── Delivery (worker side) ─────────────────────────────────────────────────

export interface PushDeliveryJob {
	endpointId: string;
	documentId: string;
	teamId: string;
	trigger: PushDeliveryTrigger;
}

interface PushPayload {
	event: string;
	delivery_id: string;
	trigger: PushDeliveryTrigger;
	timestamp: string;
	document: {
		id: string;
		title: string | null;
		emoji: string | null;
		slug: string;
		collection_id: string | null;
		collection_name: string | null;
		collection_slug: string | null;
		published_at: string | null;
		updated_at: string;
		markdown: string;
	};
}

function buildPushHeaders(
	secret: string,
	event: string,
	deliveryId: string,
	body: string
): Record<string, string> {
	const timestamp = Math.floor(Date.now() / 1000);
	return {
		'Content-Type': 'application/json',
		'X-Orimora-Signature': signPayload(secret, timestamp, body),
		'X-Orimora-Event': event,
		'X-Orimora-Delivery-Id': deliveryId,
		'X-Orimora-Timestamp': String(timestamp),
		'User-Agent': 'Orimora-SendTo/1.0',
	};
}

/**
 * Auto-pause an endpoint when its recent failure rate exceeds the threshold —
 * mirrors the webhook auto-disable, analysing `push_deliveries` over the window.
 */
export async function checkAndPauseEndpoint(db: DbOrTx, endpointId: string): Promise<void> {
	const { failureTimeWindowSeconds, failureRateThreshold, minDeliveriesForAnalysis } =
		config.webhook;
	const windowStart = new Date(Date.now() - failureTimeWindowSeconds * 1000);

	const rows = await db
		.select({ status: pushDeliveries.status })
		.from(pushDeliveries)
		.where(
			and(
				eq(pushDeliveries.endpointId, endpointId),
				gte(pushDeliveries.createdAt, windowStart)
			)
		);
	if (rows.length < minDeliveriesForAnalysis) return;

	const failed = rows.filter((r) => r.status === 'failed').length;
	if ((failed / rows.length) * 100 < failureRateThreshold) return;

	logger.warn('Disabling push endpoint due to high failure rate', {
		endpointId,
		total: rows.length,
		failed,
		threshold: failureRateThreshold,
	});
	await db.update(pushEndpoints).set({ enabled: false }).where(eq(pushEndpoints.id, endpointId));
}

/**
 * Core delivery (called by the push worker). Resolves the secret + document at
 * delivery time, writes the `push_deliveries` row before the HTTP call, signs +
 * POSTs via the SSRF-safe `deliverWebhook`, records the outcome, and on failure
 * marks the endpoint + runs auto-pause. Throws on failure so BullMQ retries.
 */
export async function executePushDelivery(db: DbOrTx, job: PushDeliveryJob): Promise<void> {
	const [endpoint] = await db
		.select({ url: pushEndpoints.url, enabled: pushEndpoints.enabled })
		.from(pushEndpoints)
		.where(and(eq(pushEndpoints.id, job.endpointId), eq(pushEndpoints.teamId, job.teamId)))
		.limit(1);
	if (!endpoint || !endpoint.enabled) return; // deleted or paused → drop silently

	const secret = await loadPushEndpointSecretById(db, job.endpointId);
	if (secret === null) return;

	const doc = await findDocument(db, job.documentId, job.teamId);
	if (!doc) return; // deleted between enqueue and delivery

	let collectionName: string | null = null;
	if (doc.collectionId) {
		const [col] = await db
			.select({ name: collections.name })
			.from(collections)
			.where(and(eq(collections.id, doc.collectionId), isNull(collections.deletedAt)))
			.limit(1);
		collectionName = col?.name ?? null;
	}

	const event = job.trigger === 'auto_publish' ? 'document.published' : 'document.send';

	// Insert the delivery row BEFORE the HTTP call so crashes/timeouts are logged.
	const [pending] = await db
		.insert(pushDeliveries)
		.values({
			endpointId: job.endpointId,
			documentId: job.documentId,
			teamId: job.teamId,
			trigger: job.trigger,
			status: 'pending',
		})
		.returning({ id: pushDeliveries.id });
	const deliveryId = pending?.id ?? randomUUID();

	const payload: PushPayload = {
		event,
		delivery_id: deliveryId,
		trigger: job.trigger,
		timestamp: new Date().toISOString(),
		document: {
			id: doc.id,
			title: doc.title,
			emoji: doc.emoji,
			slug: slugify(doc.title ?? ''),
			collection_id: doc.collectionId,
			collection_name: collectionName,
			collection_slug: collectionName ? slugify(collectionName) : null,
			published_at: doc.publishedAt ? doc.publishedAt.toISOString() : null,
			updated_at: doc.updatedAt.toISOString(),
			markdown: doc.content ? tiptapJsonToMarkdown(doc.content as object) : '',
		},
	};

	const body = JSON.stringify(payload);
	const headers = buildPushHeaders(secret, event, deliveryId, body);
	const result = await deliverWebhook(endpoint.url, body, headers, event);

	if (pending?.id) {
		await db
			.update(pushDeliveries)
			.set({
				status: result.success ? 'success' : 'failed',
				httpStatus: result.responseStatus,
				durationMs: result.durationMs,
				errorMessage: result.success ? null : (result.responseBody?.slice(0, 500) ?? null),
				deliveredAt: result.success ? new Date() : null,
			})
			.where(eq(pushDeliveries.id, pending.id));
	}

	if (result.success) {
		await db
			.update(pushEndpoints)
			.set({ lastDispatchedAt: new Date() })
			.where(eq(pushEndpoints.id, job.endpointId));
		return;
	}

	await db
		.update(pushEndpoints)
		.set({
			lastErrorAt: new Date(),
			lastErrorMessage: (result.responseBody ?? `HTTP ${result.responseStatus}`).slice(
				0,
				500
			),
		})
		.where(eq(pushEndpoints.id, job.endpointId));
	await checkAndPauseEndpoint(db, job.endpointId);

	// Signal BullMQ to retry (backoff handled by queue options).
	throw new Error(`push delivery failed: ${result.responseStatus ?? 'network error'}`);
}
