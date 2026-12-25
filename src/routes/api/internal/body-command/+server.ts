/**
 * POST /api/internal/body-command — internal RPC for the stdio MCP transport.
 *
 * The stdio MCP server runs in a SEPARATE process from the Hocuspocus authority,
 * so it must NOT open its own collaboration server (that would be a second
 * instance — the §3 blocker in audit/2026-06-27-mcp-collab-write-yjs-design.md).
 * Instead it sends body-write commands here; this handler runs IN the app process
 * and applies them through the in-process Body-Command Port (CRDT-consistent).
 *
 * Auth: Bearer `kb_…` API key (resolved by hooks.server.ts on this route). The
 * handler re-authorizes independently — it does NOT trust the caller: write
 * scope + MCP-enabled + per-resource accessMap + the owner's capabilities (via
 * serviceActorForApiKey → the Port's assertResourceAccess). Defense-in-depth (E5).
 *
 * Domain outcomes (ok / not_found / collaborative / heading_not_found) are
 * returned as 200 `{ status }` for the RemoteBodyService to map back to its MCP
 * envelope; only auth/validation failures use 4xx.
 */
import type { RequestHandler } from '@sveltejs/kit';

import { z } from 'zod';
import { requireUser, mapAppError } from '#lib/server/api-helpers.ts';
import { isMcpEnabled } from '#lib/server/services/teams.ts';
import { hasScope } from '#lib/server/services/api-keys.ts';
import { findDocument } from '#lib/server/services/document-queries.ts';
import { serviceActorForApiKey } from '#lib/server/services/access-control.ts';
import { loadReach } from '#lib/server/services/api-key-reach.ts';
import { createInProcessBodyService, type BodyWriteOutcome } from '#lib/server/mcp/body-service.ts';
import { documentUpdateActorFor } from '#lib/server/services/document-update-log.ts';
import type { DocJson } from '#lib/server/collaboration/document-body-service.ts';
import { emitDocumentContentUpdated } from '#lib/server/services/document-events.ts';
import { dispatchDocumentUpdatedForActor } from '#lib/server/services/notify.ts';
import { documentContentUnknownSchema } from '#lib/server/schemas/documents.ts';

const jsonError = (status: number, message: string) =>
	Response.json({ error: message }, { status });

const CommandSchema = z.object({
	op: z.enum(['replace', 'append', 'prepend', 'insert_after_heading', 'patch']),
	documentId: z.string().uuid(),
	content: documentContentUnknownSchema.optional(),
	markdown: z.string().max(2_000_000).optional(),
	heading: z.string().max(2_000).optional(),
	// MCP-B: anchored patch. Bounded like the other body inputs (M-2).
	oldStr: z.string().min(1).max(100_000).optional(),
	newStr: z.string().max(2_000_000).optional(),
	replaceAll: z.boolean().optional(),
});

export const POST: RequestHandler = async (event) => {
	const { user } = requireUser(event);
	const apiKey = event.locals.apiKey;
	// stdio channel: API-key only. Cookie callers use the editor / v1 surfaces.
	if (!apiKey) return jsonError(401, 'API key required');
	// Defense-in-depth: published-only / folder-share tokens are a read surface and
	// must never reach a write path, regardless of scope (that credential class is
	// reviewed separately — design doc §13.5). The write-scope check below also
	// blocks them, but reject explicitly so the invariant is local and obvious.
	if (apiKey.publishedOnly) return jsonError(403, 'This token cannot write documents');

	const db = event.locals.db;
	if (!(await isMcpEnabled(db, user.teamId))) {
		return jsonError(403, 'MCP is disabled for this team');
	}
	if (!hasScope(apiKey, 'write')) return jsonError(403, 'API key lacks write scope');

	const parsed = CommandSchema.safeParse(await event.request.json().catch(() => ({})));
	if (!parsed.success) {
		return jsonError(400, parsed.error.issues[0]?.message ?? 'Validation error');
	}
	const { op, documentId, content, markdown, heading, oldStr, newStr, replaceAll } = parsed.data;

	const existing = await findDocument(db, documentId, user.teamId);
	if (!existing || existing.deletedAt) return Response.json({ status: 'not_found' });

	// The key's grants and its owner's permission; the Port repeats the owner's
	// side with capabilities via the actor.
	const actor = await serviceActorForApiKey(db, apiKey);
	if (!(await (await loadReach(db, actor, apiKey)).canWriteDocument(existing))) {
		return jsonError(403, 'API key cannot write to this document');
	}
	const bodyService = createInProcessBodyService(db, {
		credential: documentUpdateActorFor(apiKey),
	});

	try {
		let outcome: BodyWriteOutcome;
		switch (op) {
			case 'replace':
				if (content === undefined) return jsonError(400, 'content is required for replace');
				outcome = await bodyService.replace(actor, documentId, content as DocJson);
				break;
			case 'append':
				if (markdown === undefined)
					return jsonError(400, 'markdown is required for append');
				outcome = await bodyService.append(actor, documentId, markdown);
				break;
			case 'prepend':
				if (markdown === undefined)
					return jsonError(400, 'markdown is required for prepend');
				outcome = await bodyService.prepend(actor, documentId, markdown);
				break;
			case 'patch':
				if (oldStr === undefined || newStr === undefined) {
					return jsonError(400, 'oldStr and newStr are required for patch');
				}
				outcome = await bodyService.patch(actor, documentId, oldStr, newStr, {
					replaceAll,
				});
				break;
			case 'insert_after_heading':
				if (markdown === undefined || heading === undefined) {
					return jsonError(
						400,
						'heading and markdown are required for insert_after_heading'
					);
				}
				outcome = await bodyService.insertAfterHeading(
					actor,
					documentId,
					heading,
					markdown
				);
				break;
		}

		if (outcome.status === 'ok') {
			// Fire the canonical update events HERE (the app process owns the event-bus
			// subscribers; the stdio process has none) so webhooks/notifications run.
			emitDocumentContentUpdated(db, user.teamId, user.id, documentId);
			await dispatchDocumentUpdatedForActor(db, actor, documentId, true);
		}
		// The whole outcome, not just the status: MCP-B's anchor failures carry
		// `matches` / `reason` that the remote transport surfaces to the caller.
		return Response.json(outcome);
	} catch (err) {
		const denied = mapAppError(err, event);
		if (denied) return jsonError(denied.status, denied.message);
		throw err;
	}
};
