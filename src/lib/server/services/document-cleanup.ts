/**
 * Permanent document removal & trash retention (documents.ts analysis §6, step 4).
 *
 * The only place that issues a real `db.delete(documents)` (row removal, not the
 * soft-delete `deletedAt` lifecycle in documents.ts). Isolated because hard
 * deletion is irreversible and retention-sensitive: a single accidental call
 * here destroys data with no trash to restore from.
 *
 * Authorization (audit/2026-06-29-documents-decomposition-audit.md, H-1) lives
 * in the service, not the caller — the same write + `document.delete_any` gate as
 * the soft-delete, plus a `deletedAt IS NOT NULL` constraint so a live document
 * can never be hard-deleted through this path even with a hand-crafted request.
 */
import { and, eq, isNotNull, lt } from 'drizzle-orm';
import { type DbOrTx as Db } from '#lib/server/db/index.ts';
import { documents } from '#lib/server/db/schema/index.ts';
import {
	assertResourceAccess,
	requireDestructiveCapability,
	type ServiceActor,
} from './access-control';
import { logger } from '#lib/server/logger.ts';

/**
 * Permanently deletes a TRASHED document. Irreversible.
 *
 * H-1: requires write access on the document AND `document.delete_any` for
 * non-owners — the same authority as the soft-delete (`deleteDocument`), since a
 * hard delete must never be cheaper than a soft one. The `deletedAt IS NOT NULL`
 * predicate guarantees only trash rows are removable: a live document's id passes
 * the access check (which is deletedAt-agnostic by design) but never matches the
 * delete, so it cannot be destroyed here. Returns null when nothing was deleted
 * (id not in trash / not in team).
 */
export async function permanentlyDeleteDocument(db: Db, actor: ServiceActor, id: string) {
	const access = await assertResourceAccess(db, actor, { kind: 'document', id }, 'write', {
		capability: 'document.create',
	});
	requireDestructiveCapability(actor, access.isOwner, 'document.delete_any', {
		kind: 'document',
		id,
	});

	const [deleted] = await db
		.delete(documents)
		.where(
			and(
				eq(documents.id, id),
				eq(documents.teamId, actor.teamId),
				isNotNull(documents.deletedAt)
			)
		)
		.returning({ id: documents.id });

	if (deleted) {
		// I-2: irreversible action — record an audit trail (IDs only, no PII).
		logger.info('Document permanently deleted', {
			documentId: deleted.id,
			teamId: actor.teamId,
			actorId: actor.userId,
		});
	}

	return deleted ?? null;
}

/**
 * Permanently deletes ALL soft-deleted documents for the actor's team.
 * Returns the number of documents removed.
 *
 * H-1: team-wide destructive action — requires `document.delete_any` (or system
 * admin); there is no per-document owner bypass for a bulk purge.
 */
export async function emptyTrash(db: Db, actor: ServiceActor): Promise<number> {
	requireDestructiveCapability(actor, false, 'document.delete_any', {
		kind: 'document',
		id: actor.teamId,
	});

	const deleted = await db
		.delete(documents)
		.where(and(eq(documents.teamId, actor.teamId), isNotNull(documents.deletedAt)))
		.returning({ id: documents.id });

	if (deleted.length > 0) {
		// I-2: irreversible bulk action — record an audit trail (IDs/count only).
		logger.info('Team trash emptied', {
			teamId: actor.teamId,
			actorId: actor.userId,
			count: deleted.length,
		});
	}

	return deleted.length;
}

/**
 * SYSTEM-CRON ONLY — no teamId scope. Permanently deletes documents that have
 * been in the trash for more than `olderThanDays` days, across ALL teams.
 * Returns the number of documents removed.
 *
 * I-1: deliberately team-agnostic for the maintenance cron (single caller:
 * api/admin/cron.cleanup, behind the timing-safe CRON_SECRET). Never call this
 * from a user-triggered context — it would purge other teams' trash.
 */
export async function purgeExpiredTrash(db: Db, olderThanDays = 30): Promise<number> {
	const cutoff = new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000);
	const deleted = await db
		.delete(documents)
		.where(and(isNotNull(documents.deletedAt), lt(documents.deletedAt, cutoff)))
		.returning({ id: documents.id });
	return deleted.length;
}
