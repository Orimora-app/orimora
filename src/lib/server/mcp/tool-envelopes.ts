/**
 * Shared MCP tool-response envelopes.
 *
 * Extracted from server.ts so the tool bodies there stay readable (and the
 * file-size ratchet stays honest). Pure functions — no db, no auth.
 */
import {
	DOCUMENT_IS_COLLABORATIVE,
	DOCUMENT_IS_COLLABORATIVE_MESSAGE,
} from '#lib/server/collaboration/collab-state.ts';
import type { BodyWriteOutcome } from './body-service';

export function jsonText(data: unknown): { type: 'text'; text: string } {
	return { type: 'text' as const, text: JSON.stringify(data, null, 2) };
}

/**
 * Answer of every tool that reads or changes a document while it sits in the
 * trash. Sent only after the key's reach was checked, so it never reveals a
 * document the key could not see anyway.
 */
export const DOCUMENT_IN_TRASH =
	'Document is in the trash. Restore it with restore_document before reading or changing it.';

/** Standard MCP tool-error envelope. */
export function toolError(text: string) {
	return { content: [{ type: 'text' as const, text }], isError: true as const };
}

/**
 * Stage 0 guard envelope (audit/2026-06-27-mcp-collab-write-yjs-design.md):
 * external body write blocked on a collaboratively edited document. Mirrors the
 * machine-readable `{ status, code, message }` shape used by HEADING_NOT_FOUND.
 */
export function collaborativeToolError() {
	return {
		content: [
			jsonText({
				status: 'error',
				code: DOCUMENT_IS_COLLABORATIVE,
				message: DOCUMENT_IS_COLLABORATIVE_MESSAGE,
			}),
		],
		isError: true as const,
	};
}

/**
 * Maps a non-ok body-write outcome to its MCP error envelope; returns null on
 * success. Pure — callers fire their own update events after a null result.
 */
export function bodyErrorEnvelope(outcome: BodyWriteOutcome) {
	switch (outcome.status) {
		case 'ok':
			return null;
		case 'collaborative':
			return collaborativeToolError();
		case 'not_found':
			return toolError('Document not found');
		case 'heading_not_found':
			return {
				content: [
					jsonText({
						status: 'error',
						code: 'HEADING_NOT_FOUND',
						message:
							'No heading found matching the requested text. Use append_to_document as a fallback, or check get_document for the exact heading text.',
					}),
				],
				isError: true as const,
			};
		// MCP-B: anchored-patch outcomes. Each message names the next step so a
		// client does not fall back to a destructive full replace.
		case 'anchor_not_found':
			return {
				content: [
					jsonText({
						status: 'error',
						code: 'ANCHOR_NOT_FOUND',
						message:
							'The anchor text was not found. Either the passage changed (re-read with get_document and patch against the current wording), or it is not anchorable: strip Markdown block syntax ("## ", "- ", "> ", table pipes), and note that text living only in attributes (mermaid source, formula LaTeX, image alt/URL) can never be anchored. Do NOT fall back to a full body replace.',
					}),
				],
				isError: true as const,
			};
		case 'anchor_ambiguous':
			return {
				content: [
					jsonText({
						status: 'error',
						code: 'ANCHOR_AMBIGUOUS',
						matches: outcome.matches,
						message: `The anchor appears ${outcome.matches} times. Extend oldStr with surrounding context so it is unique, or set replaceAll to change every occurrence.`,
					}),
				],
				isError: true as const,
			};
		case 'lossy_body':
			return {
				content: [
					jsonText({
						status: 'error',
						code: 'LOSSY_BODY',
						types: outcome.types,
						message:
							'This transport would have to rewrite the whole body through Markdown, which would destroy content it cannot represent. Connect the MCP server to the app URL (ORIMORA_API_URL) so writes go through the collaborative path, or edit this document in the app.',
					}),
				],
				isError: true as const,
			};
		case 'anchor_unsafe':
			return {
				content: [
					jsonText({
						status: 'error',
						code: 'ANCHOR_UNSAFE',
						message: outcome.reason,
					}),
				],
				isError: true as const,
			};
	}
}

/**
 * MCP-C: optimistic-lock refusal. Returns null when the caller passed no
 * expectation or it still matches, so call sites stay a single `if`.
 */
export function bodyVersionConflictEnvelope(expected: number | undefined, actual: number) {
	if (expected === undefined || expected === actual) return null;
	return {
		content: [
			jsonText({
				status: 'error',
				code: 'BODY_VERSION_CONFLICT',
				message:
					'The document body changed since you read it. Re-read it with get_document and re-apply your change (patch_document avoids this class of conflict entirely).',
				expectedBodyVersion: expected,
				actualBodyVersion: actual,
			}),
		],
		isError: true as const,
	};
}

/** MCP-A: what a Markdown replace of this body would destroy. */
export function bodyFidelityEnvelope(fidelity: {
	lossless: boolean;
	missingTypes: string[];
	textLoss: boolean;
}) {
	return {
		markdownLossless: fidelity.lossless,
		unsupportedInMarkdown: fidelity.missingTypes,
		textWouldBeLost: fidelity.textLoss,
	};
}
