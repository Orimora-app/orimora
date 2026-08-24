/**
 * MCP-B: `patch_document` — the surgical write path.
 *
 * Registered from its own module so server.ts stays within the monolith
 * budget. All collaboration/authorization work happens behind `bodyService`
 * (the Body-Command Port); this file owns the tool contract and the response
 * shape only.
 */
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { DbOrTx } from '$lib/server/db';
import type { ValidatedApiKey } from '$lib/server/services/api-keys';
import type { ServiceActor } from '$lib/server/services/access-control';
import { findDocument } from '$lib/server/services/document-queries';
import { dispatchDocumentUpdatedForActor } from '$lib/server/services/notify';
import { emitDocumentContentUpdated } from '$lib/server/services/document-events';
import type { McpBodyService } from '../body-service';
import { logMcpMutation } from '../audit-mcp';
import { jsonText, toolError, bodyErrorEnvelope } from '../tool-envelopes';

/** Document shape the caller's `loadWritableDocument` returns on success. */
interface WritableDocument {
	bodyVersion: number;
}

export interface PatchDocumentToolDeps {
	db: DbOrTx;
	auth: ValidatedApiKey;
	actor: ServiceActor;
	bodyService: McpBodyService;
	requireScope: (scope: 'read' | 'write' | 'admin') => void;
	/** Loads the document and enforces the API key's per-resource write access. */
	loadWritableDocument: (
		id: string
	) => Promise<
		| { doc: WritableDocument; error: null }
		| { doc: null; error: { type: 'text'; text: string } }
	>;
}

export function registerPatchDocumentTool(server: McpServer, deps: PatchDocumentToolDeps): void {
	const { db, auth, actor, bodyService, requireScope, loadWritableDocument } = deps;

	/**
	 * MCP-B: the surgical write path. Everything else either only appends or
	 * replaces the whole body — this is the only way to change or delete
	 * existing text without resending (and risking) the rest of the document.
	 */
	server.registerTool(
		'patch_document',
		{
			title: 'Patch Document',
			description:
				'Replaces a passage of an existing document by anchor — the preferred way to edit or delete existing text. Provide oldStr (the exact text to replace, PLAIN TEXT as it reads, not Markdown syntax) and newStr (the replacement; empty string deletes). The anchor must be unique, otherwise the call is rejected so you can add context. Because the patch is applied to the CURRENT server state, you never resend the rest of the document and cannot overwrite concurrent changes; if the anchor is gone you get ANCHOR_NOT_FOUND instead of a silent overwrite. Marks, callouts, math, comments and diagrams outside the anchor are untouched.',
			inputSchema: z.object({
				id: z.string().uuid().describe('Document ID to patch'),
				oldStr: z
					.string()
					.min(1)
					.max(100_000)
					.describe(
						'Exact existing text to replace. Plain text, not Markdown syntax: a heading "## Title" is anchored as "Title". Must be unique unless replaceAll is set. To change text across several blocks, include the FULL text of each affected block, separated by blank lines.'
					),
				newStr: z
					.string()
					.max(2_000_000)
					.describe(
						'Replacement text. Empty string deletes the anchored passage. Within a single block this is inserted as plain text (inheriting the formatting at the anchor); when the anchor spans whole blocks it is parsed as Markdown.'
					),
				replaceAll: z
					.boolean()
					.optional()
					.describe('Replace every occurrence instead of requiring a unique anchor.'),
				expectedBodyVersion: z
					.number()
					.int()
					.min(0)
					.optional()
					.describe(
						'Optional extra guard: the bodyVersion from your last get_document. Usually unnecessary — the anchor itself already detects conflicts.'
					),
			}),
		},
		async ({ id, oldStr, newStr, replaceAll, expectedBodyVersion }) => {
			requireScope('write');
			const { doc, error } = await loadWritableDocument(id);
			if (error) return { content: [error], isError: true };

			if (expectedBodyVersion !== undefined && doc.bodyVersion !== expectedBodyVersion) {
				return {
					content: [
						jsonText({
							status: 'error',
							code: 'BODY_VERSION_CONFLICT',
							message:
								'The document body changed since you read it. Re-read it with get_document and patch against the current wording.',
							expectedBodyVersion,
							actualBodyVersion: doc.bodyVersion,
						}),
					],
					isError: true,
				};
			}

			const outcome = await bodyService.patch(actor, id, oldStr, newStr, { replaceAll });
			const err = bodyErrorEnvelope(outcome);
			if (err) return err;

			await dispatchDocumentUpdatedForActor(db, actor, id, true);
			emitDocumentContentUpdated(db, auth.teamId, auth.userId, id);

			const updated = await findDocument(db, id, auth.teamId);
			if (!updated) return toolError('Document not found');

			await logMcpMutation({
				db,
				auth,
				tool: 'patch_document',
				action: 'document.update',
				resourceId: id,
				// Anchor/replacement text is document content — never logged (PII).
				metadata: {
					anchorLength: oldStr.length,
					replacementLength: newStr.length,
					replaceAll: replaceAll === true,
				},
			});

			return {
				content: [
					jsonText({
						id: updated.id,
						title: updated.title,
						updatedAt: updated.updatedAt.toISOString(),
						revision: updated.revision,
						bodyVersion: updated.bodyVersion,
					}),
				],
			};
		}
	);
}
