/**
 * Shared canonical document write-event emitters (A3-H-21).
 *
 * Every write surface — the cookie-session routes, the v1 API, AND the MCP
 * server — must fire the SAME domain events so outbound webhooks, publishing-
 * channel re-sync and notification bridges behave identically regardless of who
 * wrote the document. Before this, MCP writes emitted nothing, so webhooks /
 * publishing silently never fired for MCP edits. Routing every caller through
 * these two helpers keeps the event contract in one place.
 *
 * - `document.created`        → immediate webhook delivery.
 * - `document.updated.debounced` → coalesced webhook delivery over a 5-min idle
 *   window (matches the internal app route; avoids a webhook storm on frequent
 *   programmatic edits such as MCP append/journal/quick-capture).
 */
import { bus } from '#lib/server/event-bus.ts';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { buildDocumentModel } from './webhooks';

type DocumentRow = Parameters<typeof buildDocumentModel>[0];

/**
 * Fire `document.created`. Mirrors the create route's guard: skip until the doc
 * has a real title, since an empty-title draft's content arrives via a later
 * update event (and an untitled placeholder is not yet meaningful to publish).
 */
export function emitDocumentCreated(
	db: DbOrTx,
	teamId: string,
	actorId: string,
	doc: DocumentRow
): void {
	if (!doc.title || doc.title.trim().length === 0) return;
	bus.emit({
		type: 'document.created',
		db,
		teamId,
		actorId,
		modelId: doc.id,
		model: buildDocumentModel(doc),
	});
}

/**
 * Fire the debounced `document.updated` for a body/title change. The debounced
 * variant coalesces rapid edits into a single delayed event for downstream
 * subscribers (it carries no `modelId`), consistent with the internal app route.
 */
export function emitDocumentContentUpdated(
	db: DbOrTx,
	teamId: string,
	actorId: string,
	documentId: string
): void {
	bus.emit({ type: 'document.updated.debounced', db, teamId, actorId, documentId });
}
