/**
 * Inline AI prompt popup for slash commands.
 *
 * Opens a small floating input directly at the editor cursor position.
 * Streams the AI response, inserts the result as a ProseMirror node,
 * then removes itself. Pure DOM so it integrates cleanly with TipTap's
 * ProseMirror plugin lifecycle. Visual styling lives in `.ai-inline-popup*`
 * rules in `src/app.css` — only positional values stay inline here.
 */

import type { Editor } from '@tiptap/core';
import { AiNotConfiguredError, insertMarkdownAtPos, streamAiChat } from './ai-insert';
import { createAiSetupNotice, loadAiSetupState, showAiSetupNotice } from './ai-setup';
import { el, createInlinePopup } from './inline-popup-dom';
import * as m from '#lib/paraglide/messages.js';

export interface AiInlinePromptOptions {
	/** Pre-fill the prompt textarea (user can still edit before sending). */
	initialPrompt?: string;
	/** Skip the textarea and immediately submit the initialPrompt. */
	autoSubmit?: boolean;
	/** Placeholder text when the textarea is empty. */
	placeholder?: string;
	/** Context to pass to the AI. Defaults to the full document text. */
	contextType?: 'none' | 'document';
}

/**
 * Opens an inline AI prompt at the current cursor position.
 *
 * The popup saves the cursor position on open, streams the AI response,
 * and inserts the result at that saved position when done.
 */
export function openAiInlinePrompt(editor: Editor, opts: AiInlinePromptOptions = {}): void {
	const {
		initialPrompt = '',
		autoSubmit = false,
		placeholder = m.slash_ai_ask_placeholder(),
		contextType = 'document',
	} = opts;

	// Save cursor position immediately — the user may interact with the popup
	// while the async stream runs and move the cursor elsewhere.
	const insertPos = editor.state.selection.from;

	// ── Positioning ──────────────────────────────────────────────────────────
	const coords = editor.view.coordsAtPos(insertPos);
	const POPUP_WIDTH = 380;
	const MARGIN = 8;
	let left = coords.left;
	if (left + POPUP_WIDTH > window.innerWidth - MARGIN) {
		left = window.innerWidth - POPUP_WIDTH - MARGIN;
	}
	const POPUP_HEIGHT_ESTIMATE = 130;
	let top = coords.bottom + MARGIN + window.scrollY;
	if (coords.bottom + POPUP_HEIGHT_ESTIMATE > window.innerHeight) {
		top = coords.top - POPUP_HEIGHT_ESTIMATE - MARGIN + window.scrollY;
	}

	// ── Body (textarea + footer) ───────────────────────────────────────────────
	const textarea = el('textarea', 'ai-inline-popup__textarea');
	textarea.placeholder = placeholder;
	textarea.value = initialPrompt;
	textarea.rows = 2;

	const footer = el('div', 'ai-inline-popup__footer');
	const sendBtn = el('button', 'ai-inline-popup__primary-btn', m.slash_ai_popup_generate());
	sendBtn.type = 'button';
	footer.appendChild(sendBtn);

	let abortController: AbortController | null = null;

	// Only close on outside click when there's nothing to lose — empty prompt AND
	// no in-flight generation. Otherwise the user must explicitly close.
	const { popup, header, statusRow, setStatus, close, mount } = createInlinePopup({
		label: m.slash_ai_popup_label(),
		closeLabel: m.slash_ai_popup_close(),
		top,
		left,
		width: POPUP_WIDTH,
		onClose: () => abortController?.abort(),
		canCloseOnOutsideClick: () =>
			textarea.value.trim().length === 0 &&
			!(abortController !== null && !abortController.signal.aborted),
	});

	const setupNotice = createAiSetupNotice();
	let canManageAi = true;
	const showSetup = () =>
		showAiSetupNotice(setupNotice, [textarea, statusRow, footer], canManageAi);

	popup.append(header, setupNotice, textarea, statusRow, footer);
	mount();

	void loadAiSetupState().then((state) => {
		canManageAi = state.canManage;
		if (!state.configured) showSetup();
	});

	function setBusy(busy: boolean) {
		textarea.disabled = busy;
		sendBtn.disabled = busy;
		sendBtn.textContent = busy ? m.slash_ai_popup_stop() : m.slash_ai_popup_generate();
		if (busy) {
			sendBtn.onclick = () => abortController?.abort();
		} else {
			sendBtn.onclick = submit;
		}
	}

	async function submit() {
		const prompt = textarea.value.trim();
		if (!prompt) {
			textarea.focus();
			return;
		}

		abortController = new AbortController();
		setBusy(true);
		setStatus(m.slash_ai_popup_generating());

		try {
			const context = contextType === 'document' ? editor.state.doc.textContent : undefined;

			const result = await streamAiChat({
				message: prompt,
				context,
				contextType: contextType === 'document' ? 'document' : 'none',
				signal: abortController.signal,
				onDelta: (_delta, accumulated) => {
					setStatus(
						m.slash_ai_popup_generating_chars({ count: String(accumulated.length) })
					);
				},
			});

			if (result.markdown) {
				close();
				insertMarkdownAtPos(editor, result.markdown, insertPos);
			} else {
				setStatus(m.slash_ai_popup_no_response(), true);
				setBusy(false);
			}
		} catch (err) {
			if ((err as Error)?.name === 'AbortError') {
				setStatus(m.slash_ai_popup_cancelled());
				setBusy(false);
			} else if (err instanceof AiNotConfiguredError) {
				setBusy(false);
				showSetup();
			} else {
				setStatus((err as Error)?.message || m.slash_ai_popup_error_generic(), true);
				setBusy(false);
			}
		}
	}

	// ── Event wiring ─────────────────────────────────────────────────────────
	sendBtn.onclick = submit;

	textarea.addEventListener('keydown', (e) => {
		if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
			e.preventDefault();
			void submit();
		}
	});

	// ── Focus & auto-submit ───────────────────────────────────────────────────
	if (autoSubmit && initialPrompt.trim()) {
		void submit();
	} else {
		setTimeout(() => {
			textarea.focus();
			if (initialPrompt) textarea.select();
		}, 50);
	}
}
