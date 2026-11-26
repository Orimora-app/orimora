/**
 * High-level notification dispatcher.
 * Creates an in-app notification and optionally queues an email.
 * Import this instead of createNotification directly.
 */
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { users, notifications, notificationPreferences } from '#lib/server/db/schema/index.ts';
import { getResolvedPreferences, markEmailSent } from './notifications';
import { resolvePreferences } from './notification-defaults';
import { getRedis } from '#lib/server/redis.ts';
import { renderNotificationEmail } from '#lib/server/email/index.ts';
import { queueEmail } from '#lib/server/queues/index.ts';
import { logger } from '#lib/server/logger.ts';
import { config, isWebPushConfigured } from '#lib/server/config.ts';
import { listTeamUserIdsExcluding } from './users';
import { listDocumentReaderIds } from './access-control';
import { comments, documents } from '#lib/server/db/schema/index.ts';
import { notificationRepository } from '#lib/server/repositories/notificationRepository.ts';
import { sendPush } from './web-push';
import { bus } from '#lib/server/event-bus.ts';
import type { DbOrTx as Db } from '#lib/server/db/index.ts';
import { renderNotifyTemplate, notificationTypeFor, type NotifyTemplate } from './notify-templates';

/** Turns `/path` or full URL into an absolute URL for emails. */
function toAbsoluteAppUrl(url?: string): string | undefined {
	if (!url) return undefined;
	if (/^https?:\/\//i.test(url)) return url;
	const base = config.appUrl.replace(/\/$/, '');
	const path = url.startsWith('/') ? url : `/${url}`;
	return `${base}${path}`;
}

/**
 * F-14-006 contract:
 *
 * Callers hand a structured `template` instead of a pre-formatted `body`
 * string. The dispatcher derives the `notification_type` enum value, the
 * persisted bell-feed body (text-mode, recipient-locale), the email body
 * (html-mode, recipient-locale, auto-escaped) and the web-push body from
 * the same single source — eliminating the previously-implicit "callers
 * must build safe HTML strings" contract that left a future XSS landmine.
 */
export interface NotifyInput {
	userId: string;
	teamId: string;
	template: NotifyTemplate;
	entityId?: string;
	entityType?: string;
	actorId?: string;
	/** Full app URL, used in email CTA */
	url?: string;
}

/**
 * Dispatches an in-app notification and, if preferences allow, queues an email.
 */
export async function notify(db: Db, input: NotifyInput): Promise<void> {
	try {
		// Recipient-locale lookup happens BEFORE createNotification so the
		// persisted body in `notifications.body` is in the user's language,
		// not the actor's. (Bell-feed reads from the DB row verbatim.)
		const [user] = await db
			.select({ email: users.email, name: users.name, locale: users.locale })
			.from(users)
			.where(eq(users.id, input.userId))
			.limit(1);

		// If the recipient was deleted between event emission and dispatch,
		// silently drop — there is nothing to notify.
		if (!user) {
			logger.info('notify() recipient missing — dropping', {
				userId: input.userId,
				teamId: input.teamId,
				templateType: input.template.type,
			});
			return;
		}

		const locale = user.locale ?? 'en';
		const type = notificationTypeFor(input.template);
		// Text-mode body is what gets persisted + shown in the bell feed +
		// pushed via web-push. Mail re-renders the same template in
		// html-mode below so the bold-name visual emphasis survives.
		const textBody = renderNotifyTemplate(input.template, locale, 'text');

		// N-2: one resolved per-type×channel matrix drives every channel; each is
		// gated independently below. A type with all channels off fires nothing
		// (the new model's equivalent of "muted"). No `?? true` — defaults live in
		// notification-defaults.ts.
		const resolved = await getResolvedPreferences(db, input.userId);
		const ch = resolved[type];

		// ── Channel 1: in-app bell row ──────────────────────────────────────
		let notifId: string | null = null;
		if (ch.inApp) {
			const [row] = await notificationRepository
				.insert(db, {
					userId: input.userId,
					teamId: input.teamId,
					type,
					body: textBody,
					entityId: input.entityId,
					entityType: input.entityType,
					actorId: input.actorId,
					url: input.url,
				})
				.returning({ id: notifications.id });
			notifId = row?.id ?? null;
		}

		logger.info('notify() dispatched', {
			notifId,
			userId: input.userId,
			teamId: input.teamId,
			type,
			inApp: ch.inApp,
			webPush: ch.webPush,
			email: ch.email,
		});

		// ── Channel 2: web push ─────────────────────────────────────────────
		// Independent of in-app and email. The notificationId is optional, so
		// push still fires (and links back to the bell deep-link via `url`)
		// even when the in-app row was suppressed. Failures are swallowed
		// inside sendPush() so push never breaks the other channels.
		if (isWebPushConfigured() && ch.webPush) {
			void sendPush(db, input.userId, {
				title: 'Orimora',
				body: textBody,
				url: toAbsoluteAppUrl(input.url),
				tag: input.entityType ? `${input.entityType}:${input.entityId ?? ''}` : undefined,
				notificationId: notifId ?? undefined,
			});
		}

		// External-channel bridge: notify webhook subscribers (n8n, Zapier,
		// Make, custom Slack/Telegram bots, …). Tied to a persisted in-app row
		// because the event model is the notification entity (needs its id).
		// No-op if the team has no webhook subscribed to `notification.created`.
		if (notifId) {
			bus.emit({
				type: 'notification.created',
				db,
				teamId: input.teamId,
				actorId: input.actorId ?? '',
				modelId: notifId,
				model: {
					id: notifId,
					userId: input.userId,
					teamId: input.teamId,
					notificationType: type,
					body: textBody,
					url: toAbsoluteAppUrl(input.url) ?? null,
					entityId: input.entityId ?? null,
					entityType: input.entityType ?? null,
					actorId: input.actorId ?? null,
					createdAt: new Date().toISOString(),
				},
			});
		}

		// ── Channel 3: email ────────────────────────────────────────────────
		// Independent of in-app; off by default (opt-in).
		if (ch.email) {
			const { subject, html, text } = renderNotificationEmail({
				userName: user.name ?? user.email,
				template: input.template,
				actionUrl: toAbsoluteAppUrl(input.url),
				locale,
			});

			await queueEmail(user.email, subject, html, text);
			if (notifId) await markEmailSent(db, notifId);
		}
	} catch (err) {
		// Notifications are non-critical – log and continue.
		// IMPORTANT: Drizzle wraps postgres.js errors; the real PostgreSQL
		// message/code lives in err.cause, not in err.message which only
		// shows "Failed query: <sql>".  We extract both layers so logs are
		// actually actionable.
		const errorMessage = err instanceof Error ? err.message : String(err);
		const errorStack = err instanceof Error ? err.stack : undefined;
		const cause = err instanceof Error ? err.cause : undefined;
		const causeMessage = cause instanceof Error ? cause.message : undefined;
		// postgres.js errors carry extra context fields (code, detail, hint, …)
		const pgCode = (cause as Record<string, unknown> | undefined)?.code as string | undefined;
		const pgDetail = (cause as Record<string, unknown> | undefined)?.detail as
			string | undefined;
		logger.error('notify() failed', {
			userId: input.userId,
			teamId: input.teamId,
			templateType: input.template.type,
			entityType: input.entityType,
			errorMessage,
			causeMessage: causeMessage ?? undefined,
			pgCode: pgCode ?? undefined,
			pgDetail: pgDetail ?? undefined,
			errorStack,
		});
	}
}

/**
 * Notifies multiple users at once (e.g. all document subscribers).
 *
 * F-21-010: bulk path. The previous `Promise.all(map(notify))` ran ~5 DB queries
 * PER recipient (user lookup, two preference reads, the insert, the emailSent
 * update). For a team-wide fan-out that is O(N) round-trips. This version issues
 * a constant number of DB statements regardless of N: one bulk user select, one
 * bulk preferences select, one multi-row insert, and one bulk emailSent update.
 * Per-recipient side-effects that are NOT plain DB queries — web-push, the
 * webhook bridge emit, and the per-locale email enqueue — stay per recipient.
 *
 * Semantics mirror `notify()` exactly (F-21-009 channel decoupling): a recipient
 * whose type is muted is fully skipped (all channels silenced). For everyone else
 * each channel is gated on its own pref — an in-app row only when in-app is on, a
 * push only when web-push is on, the webhook bridge only when an in-app row exists,
 * and an email only when email is on. Turning OFF one channel no longer suppresses
 * the others.
 */
export async function notifyMany(
	db: Db,
	userIds: string[],
	base: Omit<NotifyInput, 'userId'>
): Promise<void> {
	if (userIds.length === 0) return;
	// A single recipient doesn't benefit from batching — keep the richer per-user
	// path (its own logging + early-returns).
	if (userIds.length === 1) {
		await notify(db, { ...base, userId: userIds[0]! });
		return;
	}

	try {
		const type = notificationTypeFor(base.template);

		// 1. All recipients in one query (locale drives the persisted body).
		const recipients = await db
			.select({ id: users.id, email: users.email, name: users.name, locale: users.locale })
			.from(users)
			.where(inArray(users.id, userIds));
		if (recipients.length === 0) return;

		// 2. All preferences in one query; an absent row resolves to defaults.
		const prefRows = await db
			.select({
				userId: notificationPreferences.userId,
				channels: notificationPreferences.channels,
			})
			.from(notificationPreferences)
			.where(
				inArray(
					notificationPreferences.userId,
					recipients.map((r) => r.id)
				)
			);
		const channelsByUser = new Map(prefRows.map((p) => [p.userId, p.channels]));

		// 3. Resolve each recipient's per-type×channel flags (N-2). A recipient is
		// dropped only when ALL three channels are off for this type; otherwise each
		// channel is gated on its own resolved flag. No `?? true` — the resolver
		// applies DEFAULT_NOTIFICATION_MATRIX for absent rows.
		type Recipient = (typeof recipients)[number];
		const eligible: {
			r: Recipient;
			body: string;
			inApp: boolean;
			webPush: boolean;
			email: boolean;
		}[] = [];
		for (const r of recipients) {
			const ch = resolvePreferences(channelsByUser.get(r.id) ?? null)[type];
			if (!ch.inApp && !ch.email && !ch.webPush) continue;
			eligible.push({
				r,
				body: renderNotifyTemplate(base.template, r.locale ?? 'en', 'text'),
				inApp: ch.inApp,
				webPush: ch.webPush,
				email: ch.email,
			});
		}
		if (eligible.length === 0) return;

		// 4. One multi-row insert — only for recipients whose in-app pref is on.
		// 3b. Coalescing (N-3): a recipient who still has an UNREAD notification for
		// this exact (type, entity) is skipped this round — repeated activity on one
		// document must not pile up duplicate bell rows or re-ping the same person.
		// Only meaningful for entity-bearing fan-outs (document/collection events);
		// direct one-offs (mentions, comment replies) carry distinct entities.
		let fresh = eligible;
		if (base.entityId) {
			const unread = await db
				.select({ userId: notifications.userId })
				.from(notifications)
				.where(
					and(
						inArray(
							notifications.userId,
							eligible.map((e) => e.r.id)
						),
						eq(notifications.type, type),
						eq(notifications.entityId, base.entityId),
						eq(notifications.read, false)
					)
				);
			const coalesced = new Set(unread.map((u) => u.userId));
			fresh = eligible.filter((e) => !coalesced.has(e.r.id));
			if (fresh.length === 0) return;
		}

		const inAppRecipients = fresh.filter((e) => e.inApp);
		const notifIdByUser = new Map<string, string>();
		if (inAppRecipients.length > 0) {
			const inserted = await notificationRepository
				.insert(
					db,
					inAppRecipients.map(({ r, body }) => ({
						userId: r.id,
						teamId: base.teamId,
						type,
						body,
						entityId: base.entityId,
						entityType: base.entityType,
						actorId: base.actorId,
						url: base.url,
					}))
				)
				.returning({ id: notifications.id, userId: notifications.userId });
			for (const i of inserted) notifIdByUser.set(i.userId, i.id);
		}

		// 5. Per-recipient side-effects + one bulk emailSent update. Each
		// channel fires independently; web-push and email no longer depend on
		// the in-app row existing.
		const webPushConfigured = isWebPushConfigured();
		const emailedIds: string[] = [];
		for (const { r, body, webPush, email } of fresh) {
			const notifId = notifIdByUser.get(r.id) ?? null;

			if (webPushConfigured && webPush) {
				void sendPush(db, r.id, {
					title: 'Orimora',
					body,
					url: toAbsoluteAppUrl(base.url),
					tag: base.entityType ? `${base.entityType}:${base.entityId ?? ''}` : undefined,
					notificationId: notifId ?? undefined,
				});
			}

			// Webhook bridge mirrors persisted notifications — only when an
			// in-app row was actually created (it carries the row id).
			if (notifId) {
				bus.emit({
					type: 'notification.created',
					db,
					teamId: base.teamId,
					actorId: base.actorId ?? '',
					modelId: notifId,
					model: {
						id: notifId,
						userId: r.id,
						teamId: base.teamId,
						notificationType: type,
						body,
						url: toAbsoluteAppUrl(base.url) ?? null,
						entityId: base.entityId ?? null,
						entityType: base.entityType ?? null,
						actorId: base.actorId ?? null,
						createdAt: new Date().toISOString(),
					},
				});
			}

			if (email) {
				const { subject, html, text } = renderNotificationEmail({
					userName: r.name ?? r.email,
					template: base.template,
					actionUrl: toAbsoluteAppUrl(base.url),
					locale: r.locale ?? 'en',
				});
				await queueEmail(r.email, subject, html, text);
				if (notifId) emailedIds.push(notifId);
			}
		}

		if (emailedIds.length > 0) {
			await notificationRepository.updateWhere(db, inArray(notifications.id, emailedIds), {
				emailSent: true,
			});
		}
	} catch (err) {
		// Notifications are non-critical — log and continue (mirrors notify()).
		logger.error('notifyMany() failed', {
			teamId: base.teamId,
			templateType: base.template.type,
			recipientCount: userIds.length,
			error: err instanceof Error ? err.message : String(err),
		});
	}
}

/**
 * Notifies all teammates except `excludeUserId` (e.g. the person who triggered the event).
 */
export async function notifyTeamExcept(
	db: Db,
	teamId: string,
	excludeUserId: string,
	payload: Omit<NotifyInput, 'userId' | 'teamId'>
): Promise<void> {
	const userIds = await listTeamUserIdsExcluding(db, teamId, excludeUserId);
	await notifyMany(db, userIds, { ...payload, teamId });
}

// ── Named dispatch helpers ──────────────────────────────────────────────────
// These encapsulate domain-specific notification fan-outs so route handlers
// stay thin. They are fire-and-forget (void) — callers do not await them.

export interface CommentNotificationsInput {
	documentId: string;
	teamId: string;
	actorId: string;
	actorLabel: string;
	commentId: string;
	parentCommentId: string | null;
}

/**
 * Fan-out for new comment events.
 * Notifies the parent-comment author (comment_reply) and the document owner (comment_new),
 * deduplicating so the actor never notifies themselves.
 * Moved from inline helper in comments.create/+server.ts.
 */
export async function dispatchCommentNotifications(
	db: Db,
	input: CommentNotificationsInput
): Promise<void> {
	try {
		const [doc] = await db
			.select({
				id: documents.id,
				title: documents.title,
				createdById: documents.createdById,
			})
			.from(documents)
			// Do not notify about a trashed document (P0-4).
			.where(
				and(
					eq(documents.id, input.documentId),
					eq(documents.teamId, input.teamId),
					isNull(documents.deletedAt)
				)
			)
			.limit(1);
		if (!doc) return;

		const docTitle = doc.title ?? 'Untitled';
		const url = `/doc/${doc.id}`;
		const notified = new Set<string>([input.actorId]);

		if (input.parentCommentId) {
			const [parent] = await db
				.select({ createdById: comments.createdById })
				.from(comments)
				.where(
					and(eq(comments.id, input.parentCommentId), eq(comments.teamId, input.teamId))
				)
				.limit(1);
			const parentAuthor = parent?.createdById ?? null;
			if (parentAuthor && !notified.has(parentAuthor)) {
				notified.add(parentAuthor);
				void notify(db, {
					userId: parentAuthor,
					teamId: input.teamId,
					template: {
						type: 'comment_reply',
						actorLabel: input.actorLabel,
						documentTitle: docTitle,
					},
					entityId: input.commentId,
					entityType: 'comment',
					actorId: input.actorId,
					url,
				});
			}
		}

		if (doc.createdById && !notified.has(doc.createdById)) {
			notified.add(doc.createdById);
			void notify(db, {
				userId: doc.createdById,
				teamId: input.teamId,
				template: {
					type: 'comment_new',
					actorLabel: input.actorLabel,
					documentTitle: docTitle,
				},
				entityId: input.commentId,
				entityType: 'comment',
				actorId: input.actorId,
				url,
			});
		}
	} catch (err) {
		// F-21-008: was silent catch. Errors inside the helper (DB-query failures
		// when loading doc/parent-comment) were swallowed without trace —
		// notify()'s internal logging only covers what notify() itself does, not
		// the dispatch setup. Now logs at `warn` so dispatch-side breakage is
		// observable without crashing the comment-create path.
		logger.warn('dispatchCommentNotifications failed', {
			documentId: input.documentId,
			teamId: input.teamId,
			commentId: input.commentId,
			error: err,
		});
	}
}

export interface DocumentNotificationsInput {
	teamId: string;
	actorId: string;
	/** Further users not to notify, e.g. everyone who edited in the same save window. */
	excludeUserIds?: readonly string[];
	actorLabel: string;
	documentId: string;
	documentTitle: string;
}

/**
 * Fan-out for document updated/published events, restricted to teammates who
 * may READ the document (A3-H-15). For an unrestricted document this is every
 * teammate (the previous behaviour); for a restricted-collection document it is
 * only the owner / grantees / admins, so the document's title is never delivered
 * (in-app bell OR web push) to a member excluded from the collection.
 *
 * Fire-and-forget: callers do not await. Errors are logged, not thrown.
 */
/**
 * N-3: per-(actor, document, type) fan-out cooldown. The editor autosaves on a 1s
 * debounce; without this every save would fan a fresh notification out to every
 * reader. The first fan-out in a window claims the key; subsequent ones within
 * COOLDOWN are suppressed. Fail-OPEN on a Redis blip — dropping notifications is
 * worse than an occasional duplicate.
 */
const DOC_FANOUT_COOLDOWN_SEC = 600; // 10 minutes

async function claimDocFanoutCooldown(
	actorId: string,
	documentId: string,
	type: string
): Promise<boolean> {
	try {
		const res = await getRedis().set(
			`notif:doc-fanout:${type}:${actorId}:${documentId}`,
			'1',
			'EX',
			DOC_FANOUT_COOLDOWN_SEC,
			'NX'
		);
		return res === 'OK';
	} catch (err) {
		logger.warn('doc-fanout cooldown check failed — allowing notification', {
			documentId,
			error: String(err),
		});
		return true;
	}
}

async function dispatchDocumentReaderFanout(
	db: Db,
	input: DocumentNotificationsInput,
	type: 'document_updated' | 'document_published'
): Promise<void> {
	try {
		// N-3: collapse the 1s-autosave storm to one fan-out per actor/doc/window.
		if (!(await claimDocFanoutCooldown(input.actorId, input.documentId, type))) {
			logger.debug('doc-fanout suppressed by cooldown', {
				documentId: input.documentId,
				actorId: input.actorId,
				type,
			});
			return;
		}
		const [doc] = await db
			.select({
				id: documents.id,
				collectionId: documents.collectionId,
				createdById: documents.createdById,
			})
			.from(documents)
			// Do not fan out notifications for a trashed document (P0-4).
			.where(
				and(
					eq(documents.id, input.documentId),
					eq(documents.teamId, input.teamId),
					isNull(documents.deletedAt)
				)
			)
			.limit(1);
		if (!doc) return;

		const excluded = new Set(input.excludeUserIds);
		const readers = await listDocumentReaderIds(db, input.teamId, doc, input.actorId);
		const recipients = readers.filter((id) => !excluded.has(id));
		if (recipients.length === 0) return;

		await notifyMany(db, recipients, {
			teamId: input.teamId,
			template: {
				type,
				actorLabel: input.actorLabel,
				documentTitle: input.documentTitle,
			},
			entityId: input.documentId,
			entityType: 'document',
			actorId: input.actorId,
			url: `/doc/${input.documentId}`,
		});
	} catch (err) {
		logger.warn('dispatchDocumentReaderFanout failed', {
			documentId: input.documentId,
			teamId: input.teamId,
			error: err,
		});
	}
}

/** Notifies teammates (who can read the document) that it was updated. */
export function dispatchDocumentUpdatedNotifications(
	db: Db,
	input: DocumentNotificationsInput
): void {
	void dispatchDocumentReaderFanout(db, input, 'document_updated');
}

/**
 * N-4: trigger consistency for write paths that only have a {@link ServiceActor}
 * (no request-level user name/title) — notably the MCP tools. Looks up the doc
 * title + the actor's display label, then fans out exactly like the REST/v1
 * routes (same cooldown + coalescing apply). Gated on `contentChanged` so a
 * no-op write never notifies. Without this, whether teammates were notified
 * depended on the save path (REST/v1 yes, MCP no).
 */
export async function dispatchDocumentUpdatedForActor(
	db: Db,
	actor: { userId: string; teamId: string },
	documentId: string,
	contentChanged: boolean
): Promise<void> {
	if (!contentChanged) return;
	try {
		const [doc] = await db
			.select({ title: documents.title })
			.from(documents)
			.where(
				and(
					eq(documents.id, documentId),
					eq(documents.teamId, actor.teamId),
					isNull(documents.deletedAt)
				)
			)
			.limit(1);
		if (!doc) return;
		const [u] = await db
			.select({ name: users.name, email: users.email })
			.from(users)
			.where(eq(users.id, actor.userId))
			.limit(1);
		const actorLabel = u?.name?.trim() || u?.email || 'Someone';
		dispatchDocumentUpdatedNotifications(db, {
			teamId: actor.teamId,
			actorId: actor.userId,
			actorLabel,
			documentId,
			documentTitle: doc.title ?? 'Untitled',
		});
	} catch (err) {
		logger.warn('dispatchDocumentUpdatedForActor failed', { documentId, error: err });
	}
}

/** Notifies teammates (who can read the document) that it was published. */
export function dispatchDocumentPublishedNotifications(
	db: Db,
	input: DocumentNotificationsInput
): void {
	void dispatchDocumentReaderFanout(db, input, 'document_published');
}

export interface CollectionNotificationsInput {
	teamId: string;
	actorId: string;
	actorLabel: string;
	collectionId: string;
	collectionName: string;
}

/** Notifies teammates that a collection was updated (name, icon, settings). */
export function dispatchCollectionUpdatedNotifications(
	db: Db,
	input: CollectionNotificationsInput
): void {
	void notifyTeamExcept(db, input.teamId, input.actorId, {
		template: {
			type: 'collection_updated',
			actorLabel: input.actorLabel,
			collectionName: input.collectionName,
		},
		entityId: input.collectionId,
		entityType: 'collection',
		actorId: input.actorId,
		url: '/home',
	});
}

/**
 * Notifies teammates that a collection was archived or restored.
 */
export function dispatchCollectionArchivedNotifications(
	db: Db,
	input: CollectionNotificationsInput & { archived: boolean }
): void {
	void notifyTeamExcept(db, input.teamId, input.actorId, {
		template: {
			type: 'collection_archived',
			actorLabel: input.actorLabel,
			collectionName: input.collectionName,
			archived: input.archived,
		},
		entityId: input.collectionId,
		entityType: 'collection',
		actorId: input.actorId,
		url: '/home',
	});
}
