/**
 * Reactive state + behaviour for the AI assistant panel.
 *
 * Owns the request lifecycle (prompt, streaming, preview, insert), leaving
 * layout/resize to the host component. Pure decisions live in `ai-assistant.ts`;
 * this file is the runes glue and is intentionally not unit-tested (vitest runs
 * without the Svelte plugin).
 */

import type { Editor } from '@tiptap/core';
import type { Node as ProseMirrorNode, Fragment } from '@tiptap/pm/model';
import * as m from '#lib/paraglide/messages.js';
import {
	streamAiChat,
	AiStreamError,
	markdownToSafeHtml,
	markdownToContentNode,
} from './ai-insert';
import { throttle } from '#lib/utils/throttle.ts';
import {
	MAX_CHARS,
	type PanelState,
	type ContextMode,
	isBusyState,
	canSubmitMessage,
	nextStateAfterResult,
	nextStateAfterAbort,
	nextStateAfterError,
	contextPreviewText,
} from './ai-assistant';

export class AiAssistant {
	/** Live editor instance — synced from the host component's prop. */
	editor = $state<Editor | null>(null);
	/** LLM config id — synced from the host component's prop. Null → team default. */
	configId = $state<string | null>(null);

	message = $state('');
	panelState = $state<PanelState>('idle');
	preview = $state('');
	/**
	 * Throttled copy of `preview` that drives the rendered HTML. Perf: avoids
	 * re-parsing markdown + re-sanitizing (DOMPurify) on every stream delta.
	 */
	renderedPreview = $state('');
	errorMessage = $state('');
	truncated = $state(false);
	contextMode = $state<ContextMode>('none');

	// AbortController holds native slots that a Svelte proxy would break — keep
	// it as a plain (non-reactive) field.
	#abortController: AbortController | null = null;

	// Throttle the (expensive) markdown→HTML render during streaming — the preview
	// stays live but bounded (~11fps) instead of one parse+sanitize per delta.
	#renderPreview = throttle((md: string) => {
		this.renderedPreview = md;
	}, 90);

	charCount = $derived(this.message.length);
	canSubmit = $derived(canSubmitMessage(this.panelState, this.message, MAX_CHARS));
	isBusy = $derived(isBusyState(this.panelState));
	hasInsertableContent = $derived(this.preview.trim().length > 0);
	previewHtml = $derived(markdownToSafeHtml(this.renderedPreview));
	hasSelection = $derived(this.editor !== null && !this.editor.state.selection.empty);

	/** Text sent as context based on the current mode. */
	contextText = $derived.by((): string => {
		const editor = this.editor;
		if (!editor) return '';
		if (this.contextMode === 'selection') {
			return editor.state.selection.empty
				? ''
				: editor.state.doc.textBetween(
						editor.state.selection.from,
						editor.state.selection.to,
						'\n'
					);
		}
		if (this.contextMode === 'document') return editor.getText();
		return '';
	});

	/** Short, truncated context preview for the UI. */
	contextPreview = $derived(contextPreviewText(this.contextText));

	get #hasContent(): boolean {
		return this.preview.trim().length > 0;
	}

	/** Sets the context mode based on whether the editor currently has a selection. */
	syncContextModeFromSelection(): void {
		this.contextMode = this.editor && !this.editor.state.selection.empty ? 'selection' : 'none';
	}

	async submit(): Promise<void> {
		const trimmed = this.message.trim();
		if (!trimmed || this.panelState !== 'idle') return;

		this.preview = '';
		this.renderedPreview = '';
		this.#renderPreview.cancel();
		this.errorMessage = '';
		this.truncated = false;
		this.panelState = 'streaming';

		const ctx = this.contextText;
		const ctrl = new AbortController();
		this.#abortController = ctrl;

		try {
			const result = await streamAiChat({
				message: trimmed,
				context: ctx || undefined,
				contextType: this.contextMode,
				configId: this.configId ?? undefined,
				signal: ctrl.signal,
				onDelta: (_delta, accumulated) => {
					this.preview = accumulated;
					this.#renderPreview(accumulated);
				},
				onState: (state) => {
					if (state === 'finalizing') this.panelState = 'finalizing';
				},
			});

			// Server's full trace wins when it is more complete than the deltas.
			if (result.markdown.length > this.preview.length) this.preview = result.markdown;
			this.truncated = result.truncated;
			this.panelState = nextStateAfterResult(result.partial, this.#hasContent);
		} catch (err) {
			if ((err as Error)?.name === 'AbortError') {
				this.panelState = nextStateAfterAbort(this.#hasContent);
			} else if (err instanceof AiStreamError) {
				if (err.markdown.length > this.preview.length) this.preview = err.markdown;
				this.errorMessage = err.message || m.ai_error_streaming();
				this.panelState = nextStateAfterError(err.partial, this.#hasContent);
			} else {
				this.errorMessage = (err as Error)?.message ?? m.ai_error_generic();
				this.panelState = 'error';
			}
		} finally {
			// Render the final preview at once (drop any pending throttled render).
			this.#renderPreview.cancel();
			this.renderedPreview = this.preview;
			this.#abortController = null;
		}
	}

	cancel(): void {
		this.#abortController?.abort();
		this.#abortController = null;
	}

	discard(): void {
		this.preview = '';
		this.renderedPreview = '';
		this.#renderPreview.cancel();
		this.errorMessage = '';
		this.truncated = false;
		this.panelState = 'idle';
	}

	/**
	 * Pre-parses the AI answer into a ProseMirror node — passing a node (not a
	 * string) bypasses tiptap-markdown's `insertContentAt` patch, which would
	 * otherwise escape HTML tags to entities. Mermaid fences become live nodes.
	 */
	buildContentNode(): ProseMirrorNode | Fragment | null {
		const editor = this.editor;
		if (!editor) return null;
		return markdownToContentNode(this.preview, editor);
	}

	/**
	 * Inserts the answer below the selection (or at document end when nothing is
	 * selected). Returns true when content was inserted.
	 */
	insertBelow(): boolean {
		const editor = this.editor;
		if (!editor || !this.hasInsertableContent) return false;
		const node = this.buildContentNode();
		if (!node) return false;
		const sel = editor.state.selection;
		const docEnd = editor.state.doc.content.size;
		const pos = sel.empty ? docEnd : sel.to;
		editor.chain().focus().setTextSelection(pos).insertContent(node).run();
		return true;
	}

	/** Replaces the current selection with the answer. Returns true on insert. */
	replaceSelection(): boolean {
		const editor = this.editor;
		if (!editor || !this.hasInsertableContent) return false;
		const node = this.buildContentNode();
		if (!node) return false;
		editor.chain().focus().insertContent(node).run();
		return true;
	}

	/** Replaces the whole document with the answer. Returns true on insert. */
	replaceDocument(): boolean {
		const editor = this.editor;
		if (!editor || !this.hasInsertableContent) return false;
		const node = this.buildContentNode();
		if (!node) return false;
		editor.chain().focus().setContent(node).run();
		return true;
	}
}
