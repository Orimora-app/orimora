/**
 * Named checkpoints + restore for the collaborative history (Option C, Phase 4).
 * Own module (design §12a) composing the history reconstruct + the Body-Command
 * Port; nothing imports it, so no cycle (history ← port ← this).
 *
 * Restore is **append-only, not a hard reset** (design §6): the target state is
 * reconstructed and applied to the LIVE doc through the Port as a NEW update
 * (origin `'restore'`, author = the acting user). The Port's `updateYFragment`
 * produces the minimal CRDT ops to make the live doc equal the target, so it
 * MERGES with any concurrent editing instead of clobbering it — and the restore
 * itself becomes a history entry (you can even undo it).
 *
 * Authorization (R7): list/view = read, create/delete/restore = write — via the
 * Port (`assertResourceAccess`) and explicit checks here. Team-scoped throughout.
 */
import { and, desc, eq } from 'drizzle-orm';
import type { Server } from '@hocuspocus/server';
import { documentCheckpoints, type DocumentCheckpoint } from '#lib/server/db/schema/index.ts';
import { firstRowOrThrow, type DbOrTx } from '#lib/server/db/index.ts';
import { AuthzError, DomainError } from '#lib/server/errors.ts';
import {
	assertResourceAccess,
	assertDocumentReadableById,
	requireDestructiveCapability,
	type ServiceActor,
} from './access-control';
import { maxUpdateSeq, reconstructDocumentAt } from './document-history';
import {
	replaceDocumentBody,
	type DocJson,
} from '#lib/server/collaboration/document-body-service.ts';
import type { ProjectedBody } from '#lib/server/collaboration/body-projection.ts';

/** Per-call options (test-injected collaboration server, like the Port). */
export interface RestoreOptions {
	server?: Server;
}

/**
 * Creates a named checkpoint at the current history position. Write-gated (it
 * curates the document's history). Returns the row.
 */
export async function createCheckpoint(
	db: DbOrTx,
	actor: ServiceActor,
	documentId: string,
	label: string
): Promise<DocumentCheckpoint> {
	await assertResourceAccess(db, actor, { kind: 'document', id: documentId }, 'write', {
		capability: 'document.create',
	});
	const trimmed = label.trim();
	if (!trimmed) throw new DomainError('Checkpoint label must not be empty');

	const atSeq = await maxUpdateSeq(db, documentId, actor.teamId);
	return firstRowOrThrow(
		await db
			.insert(documentCheckpoints)
			.values({
				documentId,
				teamId: actor.teamId,
				label: trimmed.slice(0, 200),
				atSeq,
				createdById: actor.userId,
			})
			.returning(),
		'createCheckpoint'
	);
}

/** Lists a document's checkpoints, newest first. Read-gated + team-scoped. */
export async function listCheckpoints(
	db: DbOrTx,
	actor: ServiceActor,
	documentId: string
): Promise<DocumentCheckpoint[]> {
	await assertDocumentReadableById(db, actor, documentId);
	return db
		.select()
		.from(documentCheckpoints)
		.where(
			and(
				eq(documentCheckpoints.documentId, documentId),
				eq(documentCheckpoints.teamId, actor.teamId)
			)
		)
		.orderBy(desc(documentCheckpoints.createdAt));
}

/** Loads a checkpoint, team-scoped; throws `AuthzError` (uniform 403) if absent. */
async function requireCheckpoint(
	db: DbOrTx,
	actor: ServiceActor,
	checkpointId: string
): Promise<DocumentCheckpoint> {
	const [cp] = await db
		.select()
		.from(documentCheckpoints)
		.where(
			and(
				eq(documentCheckpoints.id, checkpointId),
				eq(documentCheckpoints.teamId, actor.teamId)
			)
		)
		.limit(1);
	if (!cp) throw new AuthzError('Checkpoint not found');
	return cp;
}

/**
 * Deletes a checkpoint (label only — history is untouched). Write-gated, plus the
 * destructive `document.delete_any` capability for non-owners.
 */
export async function deleteCheckpoint(
	db: DbOrTx,
	actor: ServiceActor,
	checkpointId: string
): Promise<void> {
	const cp = await requireCheckpoint(db, actor, checkpointId);
	const access = await assertResourceAccess(
		db,
		actor,
		{ kind: 'document', id: cp.documentId },
		'write',
		{ capability: 'document.create' }
	);
	requireDestructiveCapability(actor, access.isOwner, 'document.delete_any', {
		kind: 'document',
		id: cp.documentId,
	});
	await db.delete(documentCheckpoints).where(eq(documentCheckpoints.id, cp.id));
}

/**
 * Restores a document's body to its state at history position `toSeq` — applied
 * as a new append-only `'restore'` update merged into the live doc (§6). The Port
 * enforces write access. Returns the new projected body, or `null` if there is no
 * history at/under `toSeq` or the document is gone.
 */
export async function restoreDocumentToSeq(
	db: DbOrTx,
	actor: ServiceActor,
	documentId: string,
	toSeq: number,
	opts?: RestoreOptions
): Promise<ProjectedBody | null> {
	// Fail fast on write access before reconstructing (the Port re-checks).
	await assertResourceAccess(db, actor, { kind: 'document', id: documentId }, 'write', {
		capability: 'document.create',
	});
	const target = await reconstructDocumentAt(db, documentId, actor.teamId, toSeq);
	if (target === null) return null; // no such history point
	return replaceDocumentBody(db, actor, documentId, target as DocJson, {
		origin: 'restore',
		// Restore is reachable from the browser only (session routes).
		credential: { kind: 'session', ref: null },
		...(opts?.server ? { server: opts.server } : {}),
	});
}

/** Restores a document to a named checkpoint. Write-gated; team-scoped. */
export async function restoreToCheckpoint(
	db: DbOrTx,
	actor: ServiceActor,
	checkpointId: string,
	opts?: RestoreOptions
): Promise<ProjectedBody | null> {
	const cp = await requireCheckpoint(db, actor, checkpointId);
	return restoreDocumentToSeq(db, actor, cp.documentId, cp.atSeq, opts);
}
