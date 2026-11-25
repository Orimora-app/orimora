/**
 * Input resolvers for the MCP write tools. Pure — extracted from server.ts to
 * keep the tool bodies (and the monolith budget) in check.
 */
import { markdownToTiptapJson, tiptapJsonToPlainText } from '#lib/utils/markdown.ts';

/**
 * Resolves Markdown (preferred) or plain-text input into the two storage columns
 * the editor expects: TipTap JSON `content` and plain `text`. If neither input is
 * given, returns `undefined` for both so the caller can decide the default.
 */
export function resolveDocumentBody(input: { markdown?: string; text?: string }): {
	content: Record<string, unknown> | undefined;
	text: string | undefined;
} {
	if (typeof input.markdown === 'string' && input.markdown.trim() !== '') {
		const content = markdownToTiptapJson(input.markdown) as Record<string, unknown>;
		const plain = tiptapJsonToPlainText(content);
		return { content, text: plain };
	}
	if (typeof input.text === 'string' && input.text !== '') {
		const content = markdownToTiptapJson(input.text) as Record<string, unknown>;
		return { content, text: input.text };
	}
	return { content: undefined, text: undefined };
}
