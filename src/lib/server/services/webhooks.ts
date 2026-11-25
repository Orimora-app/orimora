import { createHmac, randomBytes, randomUUID } from 'crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { webhooks, type WebhookEvent } from '#lib/server/db/schema/index.ts';
import { logger } from '#lib/server/logger.ts';
import { config } from '#lib/server/config.ts';
import { encrypt, decrypt } from '#lib/server/crypto.ts';
import { validateWebhookUrl, SsrfError } from '#lib/server/utils/ssrf.ts';
import { safeOutboundFetch } from '#lib/server/utils/safe-outbound-fetch.ts';

import { firstRowOrThrow, type DbOrTx as Db } from '#lib/server/db/index.ts';
export interface CreateWebhookInput {
	name: string;
	url: string;
	events: (WebhookEvent | '*')[];
	/** Bring-your-own signing secret. If omitted, a random 64-char hex secret is generated. */
	secret?: string;
}

/**
 * Creates a new webhook subscription. Generates a signing secret unless one is provided.
 *
 * SSRF protection: rejects URLs that resolve to private/reserved IP ranges or cloud
 * metadata endpoints. Throws `SsrfError` so the caller can map to a 400 response.
 */
export async function createWebhook(
	db: Db,
	teamId: string,
	createdById: string,
	input: CreateWebhookInput
) {
	await validateWebhookUrl(input.url);

	const secret =
		input.secret && input.secret.length >= 16 ? input.secret : randomBytes(32).toString('hex');
	// F-05-009: persist only the AES-256-GCM ciphertext; never the plain text.
	// The plain `secret` column stays in the schema during the migration window
	// but is explicitly NULL on every new write.
	const secretEncrypted = encrypt(secret, config.publishingEncryptionKey);
	const wh = firstRowOrThrow(
		await db
			.insert(webhooks)
			.values({
				teamId,
				createdById,
				name: input.name,
				url: input.url,
				secret: null,
				secretEncrypted,
				events: input.events,
			})
			.returning(),
		'createWebhook'
	);
	return { ...wh, secret }; // Return secret once so user can store it
}

/**
 * F-05-009: resolves a webhook's plain-text HMAC signing secret from a
 * row that carries `secret_encrypted` (preferred) and/or legacy `secret`.
 *
 * Lazy re-encrypt: if a row is still on the legacy plain-text column,
 * the first read encrypts it and persists the ciphertext, then NULLs out
 * the plain column. This drains the legacy column to all-NULL without an
 * external one-shot script — the follow-up migration that DROPs the
 * column becomes safe once production has rotated through all webhooks
 * at least once (typically a few minutes of traffic).
 *
 * Throws if both columns are NULL (corrupt row) or if decryption fails
 * (key drift / DB corruption). Callers should let the throw propagate;
 * silent fallback would mask the underlying problem.
 */
async function resolveWebhookSecret(
	db: Db,
	row: { id: string; secret: string | null; secretEncrypted: string | null }
): Promise<string> {
	if (row.secretEncrypted) {
		return decrypt(row.secretEncrypted, config.publishingEncryptionKey);
	}
	if (row.secret) {
		const plain = row.secret;
		const encrypted = encrypt(plain, config.publishingEncryptionKey);
		// Fire-and-forget upgrade. If it fails (race, FK, …) we still return
		// the plain text so the in-flight delivery succeeds; the next read
		// retries the upgrade.
		db.update(webhooks)
			.set({ secret: null, secretEncrypted: encrypted })
			.where(and(eq(webhooks.id, row.id), isNull(webhooks.secretEncrypted)))
			.catch((err) => {
				logger.warn('webhook secret lazy-encrypt failed', {
					webhookId: row.id,
					error: err instanceof Error ? err.message : String(err),
				});
			});
		return plain;
	}
	throw new Error(`webhook ${row.id} has no signing secret`);
}

/**
 * A3-M-25: load + decrypt a webhook's signing secret by id. Used by the webhook
 * worker so the (plaintext) secret never sits in the Redis job payload — only
 * the webhookId is enqueued and the secret is resolved at delivery time.
 * Returns null if the webhook was deleted between enqueue and delivery.
 */
export async function loadWebhookSecretById(db: Db, webhookId: string): Promise<string | null> {
	const [row] = await db
		.select({
			id: webhooks.id,
			secret: webhooks.secret,
			secretEncrypted: webhooks.secretEncrypted,
		})
		.from(webhooks)
		.where(eq(webhooks.id, webhookId))
		.limit(1);
	if (!row) return null;
	return resolveWebhookSecret(db, row);
}

export interface WebhookRow {
	id: string;
	name: string;
	url: string;
	events: (WebhookEvent | '*')[];
	enabled: boolean;
	createdAt: Date;
	lastDeliveryAt: Date | null;
}

/** Lists all webhooks for a team. */
export async function listWebhooks(db: Db, teamId: string): Promise<WebhookRow[]> {
	const rows = await db
		.select({
			id: webhooks.id,
			name: webhooks.name,
			url: webhooks.url,
			events: webhooks.events,
			enabled: webhooks.enabled,
			createdAt: webhooks.createdAt,
			lastDeliveryAt: webhooks.lastDeliveryAt,
		})
		.from(webhooks)
		.where(eq(webhooks.teamId, teamId));

	// events is a real jsonb array now (F-05-016) — no parsing needed.
	return rows;
}

/** Deletes a webhook. Returns false if not found. */
export async function deleteWebhook(db: Db, id: string, teamId: string): Promise<boolean> {
	const result = await db
		.delete(webhooks)
		.where(and(eq(webhooks.id, id), eq(webhooks.teamId, teamId)))
		.returning({ id: webhooks.id });
	return result.length > 0;
}

export interface UpdateWebhookInput {
	name?: string;
	url?: string;
	events?: (WebhookEvent | '*')[];
}

/**
 * Updates a webhook's name, URL, and/or subscribed events.
 *
 * F-06-005: URL changes require the same SSRF pre-check as creation —
 * an attacker with webhook-manage permissions could otherwise redirect
 * deliveries to internal cloud metadata endpoints by editing an existing
 * subscription's URL.
 *
 * Returns the updated row, or null if the webhook was not found.
 */
export async function updateWebhook(
	db: Db,
	id: string,
	teamId: string,
	input: UpdateWebhookInput
): Promise<WebhookRow | null> {
	if (input.url) {
		await validateWebhookUrl(input.url);
	}

	const patch: Partial<typeof webhooks.$inferInsert> = {};
	if (input.name !== undefined) patch.name = input.name;
	if (input.url !== undefined) patch.url = input.url;
	if (input.events !== undefined) patch.events = input.events;

	if (Object.keys(patch).length === 0) return null;

	const [row] = await db
		.update(webhooks)
		.set(patch)
		.where(and(eq(webhooks.id, id), eq(webhooks.teamId, teamId)))
		.returning({
			id: webhooks.id,
			name: webhooks.name,
			url: webhooks.url,
			events: webhooks.events,
			enabled: webhooks.enabled,
			createdAt: webhooks.createdAt,
			lastDeliveryAt: webhooks.lastDeliveryAt,
		});

	if (!row) return null;
	return row;
}

/** Toggles the enabled state of a webhook. */
export async function toggleWebhook(
	db: Db,
	id: string,
	teamId: string,
	enabled: boolean
): Promise<boolean> {
	const result = await db
		.update(webhooks)
		.set({ enabled })
		.where(and(eq(webhooks.id, id), eq(webhooks.teamId, teamId)))
		.returning({ id: webhooks.id });
	return result.length > 0;
}

// ── Delivery ──────────────────────────────────────────────────────────────────

/**
 * Sanitized document model sent in webhook payloads.
 * Excludes raw ProseMirror content and internal fields.
 * The index signature makes it structurally compatible with Record<string, unknown>.
 */
export interface DocumentWebhookModel extends Record<string, unknown> {
	id: string;
	title: string;
	emoji: string | null;
	excerpt: string | null;
	collectionId: string | null;
	parentDocumentId: string | null;
	teamId: string;
	createdById: string | null;
	lastModifiedById: string | null;
	publishedAt: string | null;
	archivedAt: string | null;
	createdAt: string;
	updatedAt: string;
	revision: number | null;
	fullWidth: boolean;
}

/**
 * Builds a sanitized DocumentWebhookModel from a findDocument() result.
 *
 * A3-M-22 (trusted egress, decided): this model — title + a 500-char excerpt —
 * is delivered to the team webhook endpoint for EVERY team document, including
 * those in restricted collections. This is an intentional, documented posture:
 * a team webhook is a trusted egress, gated behind the admin-only manage
 * capability `developer.webhook` (see capabilities.ts). The ACL is NOT applied
 * per-subscriber here; if you ever need per-webhook scoping or restricted
 * exclusion instead, that is the M-22 (b) alternative — revisit the decision.
 */
export function buildDocumentModel(doc: {
	id: string;
	title: string;
	emoji: string | null;
	text: string | null;
	collectionId: string | null;
	parentDocumentId: string | null;
	teamId: string;
	createdById: string | null;
	lastModifiedById: string | null;
	publishedAt: Date | null;
	archivedAt: Date | null;
	createdAt: Date;
	updatedAt: Date;
	revision: number | null;
	fullWidth: boolean;
}): DocumentWebhookModel {
	const text = doc.text ?? '';
	return {
		id: doc.id,
		title: doc.title,
		emoji: doc.emoji,
		excerpt: text ? text.slice(0, 500).trimEnd() + (text.length > 500 ? '…' : '') : null,
		collectionId: doc.collectionId,
		parentDocumentId: doc.parentDocumentId,
		teamId: doc.teamId,
		createdById: doc.createdById,
		lastModifiedById: doc.lastModifiedById,
		publishedAt: doc.publishedAt?.toISOString() ?? null,
		archivedAt: doc.archivedAt?.toISOString() ?? null,
		createdAt: doc.createdAt.toISOString(),
		updatedAt: doc.updatedAt.toISOString(),
		revision: doc.revision,
		fullWidth: doc.fullWidth,
	};
}

/**
 * Webhook payload structure following common conventions
 * for delivery metadata, event naming and payload envelope.
 */
export interface WebhookPayload {
	/** UUID of this delivery attempt. */
	id: string;
	/** UUID of the user that triggered the event. */
	actorId: string;
	/** UUID of the webhook subscription. */
	webhookSubscriptionId: string;
	/** ISO 8601 timestamp of when this payload was created. */
	createdAt: string;
	/** Event name, e.g. "document.created". */
	event: WebhookEvent;
	payload: {
		/** UUID of the affected model. */
		id: string;
		/** Full sanitized model object. */
		model: Record<string, unknown>;
	};
}

/**
 * Signs a payload with HMAC-SHA256.
 * Includes a timestamp to prevent replay attacks.
 * Header format: "t=<unix_seconds>,v=<hex_signature>"
 * Signature is computed over "<timestamp>.<body>".
 */
export function signPayload(secret: string, timestamp: number, body: string): string {
	const sig = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
	return `t=${timestamp},v=${sig}`;
}

export interface DeliveryResult {
	success: boolean;
	responseStatus: number | null;
	responseBody: string | null;
	responseHeaders: Record<string, string> | null;
	durationMs: number;
}

/**
 * Builds the request headers for a webhook delivery.
 * Exposed so the worker can log them before the HTTP call.
 */
export function buildRequestHeaders(
	secret: string,
	payload: WebhookPayload,
	body: string
): Record<string, string> {
	const timestamp = Math.floor(Date.now() / 1000);
	return {
		'Content-Type': 'application/json',
		'X-Orimora-Signature': signPayload(secret, timestamp, body),
		'X-Orimora-Event': payload.event,
		'User-Agent': 'Orimora-Webhooks/1.0',
	};
}

/**
 * Delivers a pre-serialized webhook payload to its URL.
 * Accepts body + headers already constructed (so the worker can log them before the call).
 *
 * SSRF protection (defense in depth):
 * - Goes through `safeOutboundFetch` which validates the URL, resolves DNS,
 *   and pins the TCP connection to a pre-validated IP (closes the
 *   DNS-rebinding TOCTOU window between validation and connect).
 * - `redirect: 'error'` prevents SSRF via redirect chains.
 * - 10 s timeout caps blast radius.
 */
export async function deliverWebhook(
	url: string,
	body: string,
	requestHeaders: Record<string, string>,
	eventName: string
): Promise<DeliveryResult> {
	const start = performance.now();

	try {
		const { response: res } = await safeOutboundFetch(url, {
			redirect: 'error',
			init: {
				method: 'POST',
				headers: requestHeaders,
				body,
			},
		});

		const durationMs = Math.round(performance.now() - start);
		const responseHeaders = Object.fromEntries(res.headers.entries());

		let responseBody: string | null = null;
		try {
			responseBody = await res.text();
			if (responseBody.length > 1024) responseBody = responseBody.slice(0, 1024);
		} catch {
			/* response body is optional */
		}

		if (!res.ok) {
			logger.warn('Webhook delivery failed', { url, status: res.status, event: eventName });
		}

		return {
			success: res.ok,
			responseStatus: res.status,
			responseBody,
			responseHeaders,
			durationMs,
		};
	} catch (err) {
		const durationMs = Math.round(performance.now() - start);
		if (err instanceof SsrfError) {
			const message = `SSRF blocked: ${err.message}`;
			logger.warn('Webhook delivery rejected by SSRF guard', {
				url,
				event: eventName,
				error: message,
			});
			return {
				success: false,
				responseStatus: null,
				responseBody: message,
				responseHeaders: null,
				durationMs,
			};
		}
		logger.error('Webhook delivery error', { url, event: eventName, error: err });
		return {
			success: false,
			responseStatus: null,
			responseBody: err instanceof Error ? err.message : String(err),
			responseHeaders: null,
			durationMs,
		};
	}
}

/**
 * Finds all webhooks subscribed to a given event for a team and dispatches them.
 * Builds a webhook payload with a full model object.
 */
export async function dispatchWebhookEvent(
	db: Db,
	teamId: string,
	event: WebhookEvent,
	actorId: string,
	modelId: string,
	model: Record<string, unknown>
): Promise<void> {
	const allWebhooks = await db
		.select({
			id: webhooks.id,
			url: webhooks.url,
			secret: webhooks.secret,
			secretEncrypted: webhooks.secretEncrypted,
			events: webhooks.events,
		})
		.from(webhooks)
		.where(and(eq(webhooks.teamId, teamId), eq(webhooks.enabled, true)));

	const subscribed = allWebhooks.filter((wh) => {
		const events = wh.events;
		return events.includes('*') || events.includes(event);
	});

	if (subscribed.length === 0) return;

	// Import queue to avoid circular deps
	const { queueWebhookDelivery } = await import('#lib/server/queues/index.ts');
	await Promise.all(
		subscribed.map(async (wh) => {
			try {
				// A3-M-25: the signing secret stays in the DB — the worker resolves
				// it at delivery time, so it never sits in the Redis job payload.
				const payload: WebhookPayload = {
					id: randomUUID(),
					actorId,
					webhookSubscriptionId: wh.id,
					createdAt: new Date().toISOString(),
					event,
					payload: { id: modelId, model },
				};
				await queueWebhookDelivery(wh.id, wh.url, teamId, payload);
				// F-22-012: lastDeliveryAt is updated by the worker after a successful
				// HTTP delivery, not here at enqueue time. Setting it here was misleading:
				// the UI showed "Last delivery 5min ago" even when deliveries were failing.
			} catch (err) {
				logger.error('Failed to queue webhook', { webhookId: wh.id, err });
			}
		})
	);
}

/**
 * Fire-and-forget webhook dispatch for request handlers. Failures are logged, not thrown.
 */
export function dispatchWebhookEventSafe(
	db: Db,
	teamId: string,
	event: WebhookEvent,
	actorId: string,
	modelId: string,
	model: Record<string, unknown>
): void {
	void dispatchWebhookEvent(db, teamId, event, actorId, modelId, model).catch((err) => {
		logger.error('Webhook dispatch failed', { event, teamId, err });
	});
}

/**
 * Debounced variant for document.updated — queues delivery 5 minutes after the
 * last edit for each webhook+document pair. The job fires only if the document
 * is still published at delivery time, eliminating draft noise.
 */
export function dispatchDebouncedDocumentUpdate(
	db: Db,
	teamId: string,
	documentId: string,
	actorId: string
): void {
	void (async () => {
		try {
			// A3-M-25: only id/url/events are needed to enqueue — the signing
			// secret is resolved by the worker at delivery time, never enqueued.
			const subscribed = await db
				.select({
					id: webhooks.id,
					url: webhooks.url,
					events: webhooks.events,
				})
				.from(webhooks)
				.where(and(eq(webhooks.teamId, teamId), eq(webhooks.enabled, true)));

			const { queueDebouncedDocumentUpdate } = await import('#lib/server/queues/index.ts');

			await Promise.all(
				subscribed
					.filter((wh) => {
						const events = wh.events;
						return events.includes('*') || events.includes('document.updated');
					})
					.map((wh) =>
						queueDebouncedDocumentUpdate(wh.id, wh.url, teamId, documentId, actorId)
					)
			);
		} catch (err) {
			logger.error('Debounced webhook dispatch failed', { teamId, documentId, err });
		}
	})();
}
