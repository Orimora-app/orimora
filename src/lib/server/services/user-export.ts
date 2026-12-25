import { basename, join } from 'path';
import { readFile } from 'fs/promises';
import { eq, inArray, or } from 'drizzle-orm';
import JSZip from 'jszip';
import type { DbOrTx } from '#lib/server/db/index.ts';
import {
	users,
	documents,
	comments,
	auditEvents,
	storageObjects,
	webPushSubscriptions,
	mfaTotp,
	mfaBackupCodes,
	webauthnCredentials,
	userIdentities,
	notifications,
	documentUpdates,
	documentUpdateAuthors,
	documentCheckpoints,
	documentReviews,
} from '#lib/server/db/schema/index.ts';
import { safeResolveInside } from '#lib/server/utils/path-containment.ts';
import { logger } from '#lib/server/logger.ts';

/**
 * GDPR self-service data export (E1.5).
 *
 * Builds a portable archive of everything a single user has personally created
 * or uploaded — their profile, the documents and comments THEY authored, the
 * audit events where THEY were the actor, and the files THEY uploaded.
 *
 * Privacy boundary: every query is scoped to the user's own id
 * (`createdById` / `actorId` / `ownerUserId`). We never export other people's
 * content (e.g. teammates' comments on the user's documents), so no third-party
 * PII can leak through this pathway.
 */

/** Root of server-local uploads; only files under here are bundled. */
const UPLOADS_ROOT = join(process.cwd(), 'uploads');
const UPLOADS_URL_PREFIX = '/uploads/';

/** Safe subset of the user row — secrets/tokens are deliberately omitted. */
export interface UserExportProfile {
	id: string;
	email: string;
	name: string;
	locale: string;
	timezone: string;
	avatarUrl: string | null;
	preferences: Record<string, unknown>;
	gamificationOptOut: boolean;
	createdAt: Date;
	updatedAt: Date;
	lastActiveAt: Date | null;
}

export interface UserExportAttachmentMeta {
	id: string;
	kind: string;
	urlPath: string;
	sizeBytes: number;
	createdAt: Date;
	/** Path inside the archive, or null if the file could not be bundled. */
	bundledAs: string | null;
}

export interface UserExport {
	profile: UserExportProfile | null;
	documents: Array<Record<string, unknown>>;
	comments: Array<Record<string, unknown>>;
	auditEvents: Array<Record<string, unknown>>;
	attachments: UserExportAttachmentMeta[];
	// T-C-9 (GDPR): the user's collaborative-history contributions, attributed to
	// them. Metadata only — the raw Yjs binary deltas are not user-meaningful and
	// the resulting document content is already in `documents.json`.
	documentHistory: Array<Record<string, unknown>>;
	checkpoints: Array<Record<string, unknown>>;
	/** Review confirmations the user gave ("still correct"), without the body. */
	documentReviews: Array<Record<string, unknown>>;
	// A3-L-17: previously-omitted personal-data categories (metadata only, no secrets).
	webPushSubscriptions: Array<Record<string, unknown>>;
	mfa: {
		totp: Array<Record<string, unknown>>;
		backupCodes: { total: number; used: number };
	};
	passkeys: Array<Record<string, unknown>>;
	/** Links to external sign-in providers, including the provider's id for the account. */
	signInIdentities: Array<Record<string, unknown>>;
	notifications: Array<Record<string, unknown>>;
}

/** Reads everything owned by `userId` (no third-party data). */
export async function collectUserExport(db: DbOrTx, userId: string): Promise<UserExport> {
	const [profileRow] = await db
		.select({
			id: users.id,
			email: users.email,
			name: users.name,
			locale: users.locale,
			timezone: users.timezone,
			avatarUrl: users.avatarUrl,
			preferences: users.preferences,
			gamificationOptOut: users.gamificationOptOut,
			// A3-L-17: the IdP-provided external id is personal data (Art. 15).
			externalId: users.externalId,
			createdAt: users.createdAt,
			updatedAt: users.updatedAt,
			lastActiveAt: users.lastActiveAt,
		})
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);

	const [docRows, commentRows, auditRows, storageRows] = await Promise.all([
		db
			.select({
				id: documents.id,
				title: documents.title,
				content: documents.content,
				teamId: documents.teamId,
				archivedAt: documents.archivedAt,
				deletedAt: documents.deletedAt,
				createdAt: documents.createdAt,
				updatedAt: documents.updatedAt,
			})
			.from(documents)
			.where(eq(documents.createdById, userId)),
		db
			.select({
				id: comments.id,
				documentId: comments.documentId,
				content: comments.content,
				deletedAt: comments.deletedAt,
				createdAt: comments.createdAt,
				updatedAt: comments.updatedAt,
			})
			.from(comments)
			.where(eq(comments.createdById, userId)),
		db
			.select({
				action: auditEvents.action,
				resourceType: auditEvents.resourceType,
				resourceId: auditEvents.resourceId,
				metadata: auditEvents.metadata,
				ipAddress: auditEvents.ipAddress,
				createdAt: auditEvents.createdAt,
			})
			.from(auditEvents)
			.where(eq(auditEvents.actorId, userId)),
		db
			.select({
				id: storageObjects.id,
				kind: storageObjects.kind,
				urlPath: storageObjects.urlPath,
				sizeBytes: storageObjects.sizeBytes,
				createdAt: storageObjects.createdAt,
			})
			.from(storageObjects)
			.where(eq(storageObjects.ownerUserId, userId)),
	]);

	// A3-L-17: additional personal-data categories the export previously omitted.
	// SECRETS are deliberately excluded (push p256dh/auth keys, TOTP secret,
	// backup-code hashes, passkey public keys) — only the user-facing metadata.
	const [pushRows, totpRows, backupRows, passkeyRows, notificationRows] = await Promise.all([
		db
			.select({
				endpoint: webPushSubscriptions.endpoint,
				userAgent: webPushSubscriptions.userAgent,
				createdAt: webPushSubscriptions.createdAt,
			})
			.from(webPushSubscriptions)
			.where(eq(webPushSubscriptions.userId, userId)),
		db
			.select({ confirmedAt: mfaTotp.confirmedAt, createdAt: mfaTotp.createdAt })
			.from(mfaTotp)
			.where(eq(mfaTotp.userId, userId)),
		db
			.select({ usedAt: mfaBackupCodes.usedAt, createdAt: mfaBackupCodes.createdAt })
			.from(mfaBackupCodes)
			.where(eq(mfaBackupCodes.userId, userId)),
		db
			.select({
				name: webauthnCredentials.name,
				transports: webauthnCredentials.transports,
				rpId: webauthnCredentials.rpId,
				createdAt: webauthnCredentials.createdAt,
				lastUsedAt: webauthnCredentials.lastUsedAt,
			})
			.from(webauthnCredentials)
			.where(eq(webauthnCredentials.userId, userId)),
		db
			.select({
				type: notifications.type,
				body: notifications.body,
				entityType: notifications.entityType,
				read: notifications.read,
				createdAt: notifications.createdAt,
			})
			.from(notifications)
			.where(eq(notifications.userId, userId)),
	]);

	// T-C-9: the user's authored history bursts + the checkpoints they created.
	// Metadata only (no raw Yjs binary). Scoped to the user as author or
	// co-author of an entry, and to `createdById`.
	const [historyRows, checkpointRows, reviewRows] = await Promise.all([
		db
			.select({
				documentId: documentUpdates.documentId,
				seq: documentUpdates.seq,
				origin: documentUpdates.origin,
				createdAt: documentUpdates.createdAt,
			})
			.from(documentUpdates)
			.where(
				or(
					eq(documentUpdates.authorUserId, userId),
					// Entries of a save window the user typed in without being its last author.
					inArray(
						documentUpdates.id,
						db
							.select({ id: documentUpdateAuthors.updateId })
							.from(documentUpdateAuthors)
							.where(eq(documentUpdateAuthors.userId, userId))
					)
				)
			),
		db
			.select({
				documentId: documentCheckpoints.documentId,
				label: documentCheckpoints.label,
				atSeq: documentCheckpoints.atSeq,
				createdAt: documentCheckpoints.createdAt,
			})
			.from(documentCheckpoints)
			.where(eq(documentCheckpoints.createdById, userId)),
		db
			.select({
				documentId: documentReviews.documentId,
				reviewedAt: documentReviews.reviewedAt,
				atSeq: documentReviews.atSeq,
				bodyVersion: documentReviews.bodyVersion,
				contentHash: documentReviews.contentHash,
			})
			.from(documentReviews)
			.where(eq(documentReviews.reviewerUserId, userId)),
	]);

	const identityRows = await db
		.select({
			provider: userIdentities.issuerKey,
			subject: userIdentities.subject,
			emailAtLink: userIdentities.emailAtLink,
			createdAt: userIdentities.createdAt,
			lastLoginAt: userIdentities.lastLoginAt,
		})
		.from(userIdentities)
		.where(eq(userIdentities.userId, userId));

	return {
		profile: profileRow ?? null,
		documents: docRows,
		comments: commentRows,
		auditEvents: auditRows,
		attachments: storageRows.map((r) => ({ ...r, bundledAs: null })),
		documentHistory: historyRows,
		checkpoints: checkpointRows,
		documentReviews: reviewRows,
		webPushSubscriptions: pushRows,
		mfa: {
			totp: totpRows.map((r) => ({ enrolled: r.confirmedAt != null, ...r })),
			backupCodes: {
				total: backupRows.length,
				used: backupRows.filter((r) => r.usedAt).length,
			},
		},
		passkeys: passkeyRows,
		signInIdentities: identityRows,
		notifications: notificationRows,
	};
}

const README = `Orimora — Personal Data Export
================================

This archive contains the personal data associated with your account, as
required by GDPR Article 15 (right of access) and Article 20 (data portability).

Contents:
- profile.json       Your account profile (no passwords or secret tokens).
- documents.json     Documents you authored (TipTap/ProseMirror JSON content).
- comments.json      Comments you wrote.
- audit_events.json  Audit-log entries where you were the actor.
- attachments.json   Metadata for files you uploaded.
- attachments/        The uploaded files themselves (where still available).
- document_history.json  Edit-history entries attributed to you (which document,
                     when, and via which client) — metadata only.
- checkpoints.json   Named version checkpoints you created.
- document_reviews.json  Confirmations that a document is still correct, given
                     by you (which document and when) — no document text.
- web_push_subscriptions.json  Your registered browser push endpoints (no keys).
- mfa.json           Your TOTP enrolment + backup-code counts (no secrets).
- passkeys.json      Your registered passkeys (names + timestamps, no key material).
- sign_in_identities.json  The external sign-in providers linked to your account.
- notifications.json The in-app notifications addressed to you.

Only data you personally created or uploaded is included. Content created by
other members of your team is not part of this export.
`;

/**
 * Builds the export ZIP. Bundles each uploaded file under `attachments/` and
 * records the in-archive path back into attachments.json. Files that are
 * missing on disk or stored externally are listed with `bundledAs: null`.
 */
export async function buildUserExportZip(db: DbOrTx, userId: string): Promise<Uint8Array> {
	const data = await collectUserExport(db, userId);
	const zip = new JSZip();
	const usedNames = new Set<string>();

	for (const att of data.attachments) {
		if (!att.urlPath.startsWith(UPLOADS_URL_PREFIX)) continue; // external/remote storage
		const rel = att.urlPath.slice(UPLOADS_URL_PREFIX.length);
		const diskPath = safeResolveInside(UPLOADS_ROOT, rel);
		if (!diskPath) {
			logger.warn('user-export: attachment escapes uploads dir, skipping', { id: att.id });
			continue;
		}
		let bytes: Buffer;
		try {
			bytes = await readFile(diskPath);
		} catch {
			logger.warn('user-export: attachment file missing on disk, skipping', { id: att.id });
			continue;
		}
		const original = basename(rel);
		const dot = original.lastIndexOf('.');
		const stem = dot > 0 ? original.slice(0, dot) : original;
		const ext = dot > 0 ? original.slice(dot) : '';
		let filename = original;
		let n = 2;
		while (usedNames.has(filename)) {
			filename = `${stem}-${n}${ext}`;
			n++;
		}
		usedNames.add(filename);
		const zipPath = `attachments/${filename}`;
		zip.file(zipPath, bytes);
		att.bundledAs = zipPath;
	}

	const json = (v: unknown) => JSON.stringify(v, null, 2);
	zip.file('README.txt', README);
	zip.file('profile.json', json(data.profile));
	zip.file('documents.json', json(data.documents));
	zip.file('comments.json', json(data.comments));
	zip.file('audit_events.json', json(data.auditEvents));
	zip.file('attachments.json', json(data.attachments));
	// T-C-9: collaborative-history contributions (metadata only).
	zip.file('document_history.json', json(data.documentHistory));
	zip.file('checkpoints.json', json(data.checkpoints));
	zip.file('document_reviews.json', json(data.documentReviews));
	// A3-L-17: additional Art. 15/20 categories (metadata only, no secrets).
	zip.file('web_push_subscriptions.json', json(data.webPushSubscriptions));
	zip.file('mfa.json', json(data.mfa));
	zip.file('passkeys.json', json(data.passkeys));
	zip.file('sign_in_identities.json', json(data.signInIdentities));
	zip.file('notifications.json', json(data.notifications));

	return zip.generateAsync({ type: 'uint8array' });
}
