/**
 * Shared utilities for inserting AI-generated content into a TipTap editor.
 *
 * Extracted so that both AiPanel.svelte and the slash-command inline prompt
 * can use the same Markdown → ProseMirror pipeline without duplication.
 *
 * WHY createNodeFromContent instead of editor.insertContent(string):
 * - tiptap-markdown patches `insertContentAt` and intercepts plain strings.
 * - It runs the string through markdown-it with `html: false`, which escapes
 *   HTML tags to entities (`<h2>` → `&lt;h2&gt;`).
 * - Passing a pre-parsed ProseMirror node bypasses the patch entirely.
 */

import MarkdownIt from 'markdown-it';
import DOMPurify from 'dompurify';
import { createNodeFromContent } from '@tiptap/core';
import type { Editor } from '@tiptap/core';
import type { Node as ProseMirrorNode, Fragment } from '@tiptap/pm/model';

const mdRenderer = new MarkdownIt({
	html: true,
	linkify: true,
	typographer: false,
	breaks: false,
});

const PROSE_WRAPPER_LANGS = new Set(['', 'html', 'htm', 'xml', 'markdown', 'md']);

/**
 * Some LLMs ignore the "no code-block wrapper" system prompt and wrap their
 * entire answer in a single ```html or ```markdown fence. When the WHOLE
 * response is exactly one such fence we unwrap it; otherwise the content would
 * land as escaped text inside a code block in the editor.
 *
 * Real code answers (```typescript, ```bash, …) are left untouched.
 */
export function stripWrappingCodeBlock(md: string): string {
	const trimmed = md.trim();
	const match = trimmed.match(/^```([a-zA-Z0-9_-]*)\s*\n([\s\S]*?)\n```$/);
	if (!match) return md;
	const lang = (match[1] ?? '').toLowerCase();
	if (!PROSE_WRAPPER_LANGS.has(lang)) return md;
	return match[2] ?? md;
}

/**
 * When the entire response starts with a block-level HTML tag the model has
 * returned HTML directly. We skip the Markdown round-trip and sanitize only.
 */
export function looksLikeHtml(text: string): boolean {
	return /^\s*<(h[1-6]|p|ul|ol|li|div|section|article|blockquote|pre|table|hr|br|strong|em)\b/i.test(
		text
	);
}

/**
 * Converts a Markdown (or HTML) string from an LLM response to sanitized HTML.
 * Safe to call in the browser only (uses DOMPurify).
 */
export function markdownToSafeHtml(rawMd: string): string {
	if (!rawMd) return '';
	try {
		const md = stripWrappingCodeBlock(rawMd);
		const html = looksLikeHtml(md) ? md : mdRenderer.render(md);
		return DOMPurify.sanitize(html, { USE_PROFILES: { html: true } });
	} catch {
		const escaped = rawMd.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
		return `<pre>${escaped}</pre>`;
	}
}

/**
 * Rewrites ```mermaid fenced code blocks (as rendered HTML `<pre><code
 * class="language-mermaid">`) into the editor's `<div data-mermaid-block>` node,
 * so AI-generated diagrams insert as live Mermaid nodes instead of code blocks.
 * Pure string transform. (The preview keeps showing a code block — no Mermaid
 * render there.)
 */
export function rewriteMermaidFences(html: string): string {
	return html.replace(
		/<pre><code[^>]*class="[^"]*language-mermaid[^"]*"[^>]*>([\s\S]*?)<\/code><\/pre>/g,
		(_, rawContent: string) => {
			const decoded = rawContent
				.replace(/&amp;/g, '&')
				.replace(/&lt;/g, '<')
				.replace(/&gt;/g, '>')
				.replace(/&quot;/g, '"')
				.replace(/&#39;/g, "'")
				.trim();
			const attrSafe = decoded
				.replace(/&/g, '&amp;')
				.replace(/"/g, '&quot;')
				.replace(/</g, '&lt;')
				.replace(/>/g, '&gt;');
			return `<div data-mermaid-block="" data-mermaid-source="${attrSafe}"></div>`;
		}
	);
}

/**
 * Parses sanitized HTML into a ProseMirror node that can be safely passed to
 * `editor.commands.insertContent()`. Returns null when the HTML is empty or
 * unparseable.
 */
export function htmlToContentNode(html: string, editor: Editor): ProseMirrorNode | Fragment | null {
	if (!html) return null;
	try {
		return createNodeFromContent(html, editor.schema, {
			parseOptions: { preserveWhitespace: 'full' },
		});
	} catch {
		return null;
	}
}

/**
 * Converts a raw LLM Markdown response to a ProseMirror node ready for
 * insertion. ```mermaid fences become live Mermaid nodes (consistent across all
 * insert paths — panel, slash command, selection). Returns null when the
 * response is empty or cannot be parsed.
 */
export function markdownToContentNode(
	markdown: string,
	editor: Editor
): ProseMirrorNode | Fragment | null {
	const html = rewriteMermaidFences(markdownToSafeHtml(markdown));
	return htmlToContentNode(html, editor);
}

/**
 * Inserts a Markdown string at an explicit document position.
 *
 * Saves and restores focus so the editor does not lose the cursor highlight
 * during async operations (e.g. after a streaming API call completes).
 */
export function insertMarkdownAtPos(editor: Editor, markdown: string, pos: number): void {
	const node = markdownToContentNode(markdown, editor);
	if (!node) return;
	editor.chain().focus().setTextSelection(pos).insertContent(node).run();
}

export interface StreamAiChatOptions {
	message: string;
	context?: string;
	contextType?: 'none' | 'selection' | 'document';
	configId?: string | null;
	signal?: AbortSignal;
	onDelta?: (delta: string, accumulated: string) => void;
	/** Called for non-delta progress events (e.g. the server is finalizing). */
	onState?: (state: 'finalizing') => void;
}

export interface StreamAiChatResult {
	markdown: string;
	truncated: boolean;
	partial: boolean;
}

/**
 * Thrown when the server sends an `error` event mid-stream. Carries any
 * partial content produced before the error so callers that want to keep a
 * half-finished answer (e.g. the AI panel) can recover it; callers that just
 * surface the message (slash/selection commands) catch it as a plain Error.
 */
export class AiStreamError extends Error {
	readonly markdown: string;
	readonly partial: boolean;
	constructor(message: string, opts: { markdown: string; partial: boolean }) {
		super(message);
		this.name = 'AiStreamError';
		this.markdown = opts.markdown;
		this.partial = opts.partial;
	}
}

/**
 * Calls `/api/ai.chat` and reads the SSE stream of text deltas.
 *
 * `onDelta` is called for each incremental chunk so callers can update a
 * live preview. Resolves with the full response once the `done` / `error` /
 * `cancelled` event arrives.
 *
 * @throws {Error} when the HTTP request fails or the server sends an error event.
 */
export async function streamAiChat(opts: StreamAiChatOptions): Promise<StreamAiChatResult> {
	const { message, context, contextType = 'none', configId, signal, onDelta, onState } = opts;

	const res = await fetch('/api/ai.chat', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ message, context, contextType, configId }),
		signal,
	});

	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: string };
		throw new Error(body.error ?? `AI request failed (HTTP ${res.status})`);
	}

	const reader = res.body?.getReader();
	if (!reader) throw new Error('Response body is not readable');

	const decoder = new TextDecoder();
	let buffer = '';
	let accumulated = '';

	while (true) {
		const { done, value } = await reader.read();
		if (done) break;

		buffer += decoder.decode(value, { stream: true });
		const lines = buffer.split('\n');
		buffer = lines.pop() ?? '';

		for (const line of lines) {
			if (!line.startsWith('data: ')) continue;
			const raw = line.slice(6).trim();
			if (!raw) continue;

			let event: Record<string, unknown>;
			try {
				event = JSON.parse(raw) as Record<string, unknown>;
			} catch {
				continue;
			}

			if (event.type === 'delta' && typeof event.content === 'string') {
				accumulated += event.content;
				onDelta?.(event.content, accumulated);
			} else if (event.type === 'done') {
				return {
					markdown: typeof event.markdown === 'string' ? event.markdown : accumulated,
					truncated: event.truncated === true,
					partial: false,
				};
			} else if (event.type === 'finalizing') {
				onState?.('finalizing');
			} else if (event.type === 'cancelled') {
				return {
					markdown: typeof event.markdown === 'string' ? event.markdown : accumulated,
					truncated: false,
					partial: true,
				};
			} else if (event.type === 'error') {
				throw new AiStreamError(typeof event.message === 'string' ? event.message : '', {
					markdown: typeof event.markdown === 'string' ? event.markdown : accumulated,
					partial: event.partial === true,
				});
			}
		}
	}

	return { markdown: accumulated, truncated: false, partial: true };
}
