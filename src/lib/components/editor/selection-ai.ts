/**
 * Selection-Bubble AI popup.
 *
 * Opened when the user clicks the ✨ button in the EditorBubbleMenu.
 * Offers quick-action chips (Improve, Shorten, …) plus a free-text field.
 * On submit, streams the AI response and replaces the original selection.
 *
 * Pure DOM — no framework dependency, same lifecycle pattern as slash-ai.ts.
 * Visual styling lives entirely in `.ai-inline-popup*` rules in `src/app.css`;
 * only positional values stay inline here.
 */

import type { Editor } from '@tiptap/core';
import { AiNotConfiguredError, markdownToContentNode, streamAiChat } from './ai-insert';
import { createAiSetupNotice, loadAiSetupState, showAiSetupNotice } from './ai-setup';
import { el, createInlinePopup } from './inline-popup-dom';
import * as m from '#lib/paraglide/messages.js';

interface QuickAction {
	label: () => string;
	prompt: () => string;
	isTranslate?: boolean;
}

const QUICK_ACTIONS: QuickAction[] = [
	{ label: m.selection_ai_improve, prompt: m.selection_ai_prompt_improve },
	{ label: m.selection_ai_shorten, prompt: m.selection_ai_prompt_shorten },
	{ label: m.selection_ai_expand, prompt: m.selection_ai_prompt_expand },
	{ label: m.selection_ai_formal, prompt: m.selection_ai_prompt_formal },
	{ label: m.selection_ai_casual, prompt: m.selection_ai_prompt_casual },
	{
		label: m.selection_ai_translate,
		prompt: m.selection_ai_prompt_translate_prefix,
		isTranslate: true,
	},
];

/**
 * Opens the selection-AI popup for the current editor selection.
 * Does nothing when there is no text selected.
 */
export function openSelectionAiPopup(editor: Editor): void {
	const { from, to } = editor.state.selection;
	const selectedText = editor.state.doc.textBetween(from, to, '\n\n');
	if (!selectedText.trim()) return;

	// ── Positioning ──────────────────────────────────────────────────────────
	const startCoords = editor.view.coordsAtPos(from);
	const endCoords = editor.view.coordsAtPos(to);

	const POPUP_WIDTH = 400;
	const MARGIN = 8;
	const POPUP_HEIGHT_ESTIMATE = 200;

	const midX = (startCoords.left + endCoords.left) / 2;
	let left = midX - POPUP_WIDTH / 2;
	if (left + POPUP_WIDTH > window.innerWidth - MARGIN) {
		left = window.innerWidth - POPUP_WIDTH - MARGIN;
	}
	if (left < MARGIN) left = MARGIN;

	let top = endCoords.bottom + MARGIN + window.scrollY;
	if (endCoords.bottom + POPUP_HEIGHT_ESTIMATE > window.innerHeight) {
		top = startCoords.top - POPUP_HEIGHT_ESTIMATE - MARGIN + window.scrollY;
	}

	// ── Quick-action chips ─────────────────────────────────────────────────────
	const chipsRow = el('div', 'ai-inline-popup__chips');
	for (const action of QUICK_ACTIONS) {
		const chip = el('button', 'ai-inline-popup__chip', action.label());
		chip.type = 'button';
		chip.dataset.prompt = action.prompt();
		if (action.isTranslate) chip.dataset.translate = '1';
		chipsRow.appendChild(chip);
	}

	// ── Custom instruction row: textarea + apply button ────────────────────────
	const inputRow = el('div', 'ai-inline-popup__input-row');
	const textarea = el('textarea', 'ai-inline-popup__textarea');
	textarea.placeholder = m.selection_ai_custom_placeholder();
	textarea.rows = 2;
	const applyBtn = el('button', 'ai-inline-popup__primary-btn', m.selection_ai_generate());
	applyBtn.type = 'button';
	inputRow.append(textarea, applyBtn);

	let abortController: AbortController | null = null;

	// Only close on outside click when there's nothing to lose — empty prompt AND
	// no in-flight generation. Otherwise the user must explicitly close.
	const { popup, header, statusRow, setStatus, close, mount } = createInlinePopup({
		className: 'ai-inline-popup--selection',
		label: m.selection_ai_popup_label(),
		closeLabel: m.selection_ai_popup_close(),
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
		showAiSetupNotice(setupNotice, [chipsRow, inputRow, statusRow], canManageAi);

	popup.append(header, setupNotice, chipsRow, inputRow, statusRow);
	mount();

	void loadAiSetupState().then((state) => {
		canManageAi = state.canManage;
		if (!state.configured) showSetup();
	});

	function setBusy(busy: boolean) {
		textarea.disabled = busy;
		applyBtn.disabled = busy;
		applyBtn.textContent = busy ? m.selection_ai_stop() : m.selection_ai_generate();
		chipsRow.querySelectorAll('button').forEach((btn) => {
			(btn as HTMLButtonElement).disabled = busy;
		});
		if (busy) {
			applyBtn.onclick = () => abortController?.abort();
		} else {
			applyBtn.onclick = () => submit();
		}
	}

	async function submit(instruction?: string) {
		const raw = instruction ?? textarea.value.trim();
		if (!raw) {
			textarea.focus();
			return;
		}

		const fullPrompt = `${raw}\n\n${selectedText}`;

		abortController = new AbortController();
		setBusy(true);
		setStatus(m.selection_ai_generating());

		try {
			const result = await streamAiChat({
				message: fullPrompt,
				contextType: 'none',
				signal: abortController.signal,
				onDelta: (_delta, accumulated) => {
					setStatus(
						m.selection_ai_generating_chars({ count: String(accumulated.length) })
					);
				},
			});

			if (result.markdown) {
				close();
				const node = markdownToContentNode(result.markdown, editor);
				if (node) {
					editor.chain().focus().insertContentAt({ from, to }, node).run();
				}
			} else {
				setStatus(m.selection_ai_no_response(), true);
				setBusy(false);
			}
		} catch (err) {
			if ((err as Error)?.name === 'AbortError') {
				setStatus(m.selection_ai_cancelled());
				setBusy(false);
			} else if (err instanceof AiNotConfiguredError) {
				setBusy(false);
				showSetup();
			} else {
				setStatus((err as Error)?.message || m.selection_ai_error_generic(), true);
				setBusy(false);
			}
		}
	}

	// ── Event wiring ─────────────────────────────────────────────────────────
	applyBtn.onclick = () => submit();

	chipsRow.addEventListener('click', (e) => {
		const chip = (e.target as HTMLElement).closest('button') as HTMLButtonElement | null;
		if (!chip || chip.disabled) return;
		const prompt = chip.dataset.prompt ?? '';
		const isTranslate = chip.dataset.translate === '1';
		if (isTranslate) {
			textarea.value = prompt;
			textarea.placeholder = m.selection_ai_translate_placeholder();
			textarea.focus();
			textarea.setSelectionRange(textarea.value.length, textarea.value.length);
		} else {
			void submit(prompt);
		}
	});

	textarea.addEventListener('keydown', (e) => {
		if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
			e.preventDefault();
			void submit();
		}
	});

	// Focus the instruction field once the popup is mounted.
	setTimeout(() => textarea.focus(), 100);
}
