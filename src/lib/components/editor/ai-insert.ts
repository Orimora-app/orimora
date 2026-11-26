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

import { AI_NOT_CONFIGURED } from '#lib/shared/ai-errors.ts';
import MarkdownIt from 'markdown-it';
import { fuzzyLinks } from '#lib/utils/markdown-linkify.ts';
// @ts-expect-error – markdown-it-task-lists ships no TypeScript declarations
import taskLists from 'markdown-it-task-lists';
import DOMPurify from 'dompurify';
import { createNodeFromContent } from '@tiptap/core';
import type { Editor } from '@tiptap/core';
import type { Node as ProseMirrorNode, Fragment } from '@tiptap/pm/model';

const mdRenderer = new MarkdownIt({
	html: true,
	linkify: true,
	typographer: false,
	breaks: false,
})
	.use(fuzzyLinks)
	.use(taskLists);

/**
 * Rewrites markdown-it-task-lists output (`li.task-list-item` + checkbox
 * input) to the DOM shape @tiptap/extension-task-list expects
 * (`ul[data-type=taskList] > li[data-type=taskItem][data-checked]`) — the
 * browser-side counterpart of `normalizeTaskListsInDom` in utils/markdown.ts.
 * Without it, `- [x] done` degrades to a bullet with literal "[x]" text.
 */
function normalizeTaskListHtml(html: string): string {
	if (!html.includes('task-list-item')) return html;
	const doc = new window.DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
	const items = Array.from(doc.querySelectorAll('li.task-list-item'));
	const parents = new Set<Element>();
	for (const li of items) {
		const input = li.querySelector('input[type="checkbox"]');
		const checked = input?.hasAttribute('checked') ?? false;
		li.setAttribute('data-type', 'taskItem');
		li.setAttribute('data-checked', String(checked));
		li.classList.remove('task-list-item');
		li.querySelectorAll('input[type="checkbox"]').forEach((el) => el.remove());
		li.querySelectorAll('label').forEach((el) => {
			while (el.firstChild) el.parentNode?.insertBefore(el.firstChild, el);
			el.remove();
		});
		if (li.parentElement) parents.add(li.parentElement);
	}
	for (const parent of parents) {
		if (parent.tagName.toLowerCase() === 'ul') parent.setAttribute('data-type', 'taskList');
	}
	return doc.body.innerHTML;
}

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

export interface MarkdownToHtmlOptions {
	/**
	 * LLM-response repair heuristics (`stripWrappingCodeBlock`, `looksLikeHtml`
	 * HTML passthrough). Default true for the AI paths. MUST be false for user
	 * pastes and .md file drops: a README starting with `<div align="center">`
	 * would otherwise skip markdown-it entirely and lose every heading/list/
	 * fence below, and a pasted bare ``` fence would lose its fence markers.
	 */
	llmHeuristics?: boolean;
}

/**
 * Converts a Markdown (or HTML) string from an LLM response to sanitized HTML.
 * Safe to call in the browser only (uses DOMPurify).
 */
export function markdownToSafeHtml(rawMd: string, opts: MarkdownToHtmlOptions = {}): string {
	if (!rawMd) return '';
	const llmHeuristics = opts.llmHeuristics ?? true;
	try {
		const md = llmHeuristics ? stripWrappingCodeBlock(rawMd) : rawMd;
		const html =
			llmHeuristics && looksLikeHtml(md) ? md : normalizeTaskListHtml(mdRenderer.render(md));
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
	editor: Editor,
	opts: MarkdownToHtmlOptions = {}
): ProseMirrorNode | Fragment | null {
	const html = rewriteMermaidFences(markdownToSafeHtml(markdown, opts));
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

/** Thrown by {@link streamAiChat} when the team has no AI provider configured. */
export class AiNotConfiguredError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'AiNotConfiguredError';
	}
}

/**
 * Turns a failed `/api/ai.chat` response into an error with the server's own
 * explanation. SvelteKit `error()` responses carry it as `message` (plus an
 * optional `code`); `error` is accepted as well for handlers that answer in
 * the `{ ok, error }` shape.
 */
export function aiErrorFromResponse(status: number, body: unknown): Error {
	const fields = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
	const text = [fields['message'], fields['error']].find(
		(value): value is string => typeof value === 'string' && value.trim().length > 0
	);
	const message = text ?? `AI request failed (HTTP ${status})`;
	return fields['code'] === AI_NOT_CONFIGURED
		? new AiNotConfiguredError(message)
		: new Error(message);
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
		throw aiErrorFromResponse(res.status, await res.json().catch(() => null));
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
