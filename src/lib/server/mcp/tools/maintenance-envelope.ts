/**
 * The maintenance fields of `get_document`: when the content was last
 * confirmed, and whether that is still recent. An agent can tell from them
 * that it is working on knowledge nobody has looked at for a long time.
 * There is no tool to confirm a document: that stays a human act.
 */
import type { DbOrTx } from '#lib/server/db/index.ts';
import type { MaintenanceState } from '#lib/maintenance-state.ts';
import { getDocumentHealth } from '#lib/server/services/document-maintenance.ts';

export interface MaintenanceEnvelope {
	verifiedAt: string | null;
	health: { state: MaintenanceState; value: number | null } | null;
}

/** Read access to the document is the caller's job. */
export async function maintenanceEnvelope(
	db: DbOrTx,
	documentId: string,
	teamId: string,
	now: Date = new Date()
): Promise<MaintenanceEnvelope> {
	const rated = await getDocumentHealth(db, documentId, teamId, now);
	return { verifiedAt: rated?.verifiedAt.toISOString() ?? null, health: rated?.health ?? null };
}
