/**
 * Inline image-generation popup for the /image slash command.
 *
 * Opens a small floating input at the editor cursor, lets the user
 * describe an image and pick aspect ratio / quality, then calls
 * /api/ai.images.generate and inserts the result as a TipTap image node.
 *
 * No framework dependency — pure DOM for clean TipTap integration.
 *
 * Styling: classes only. All visual styling lives in src/app.css under
 * `.ai-inline-popup*` and uses theme tokens — that keeps Dark Mode and
 * brand colors in sync without touching this file.
 */

import type { Editor } from '@tiptap/core';
import * as m from '$lib/paraglide/messages.js';

type AspectRatio = '1:1' | '16:9' | '9:16';
type Quality = 'standard' | 'high';

interface ImageConfigSummary {
	id: string;
	label: string;
	provider: string;
	model: string;
	isDefault: boolean;
	hasKey: boolean;
}

const POPUP_WIDTH = 420;
const SETTINGS_URL = '/settings/ai';

const PROVIDER_DISPLAY: Record<string, string> = {
	openai: 'OpenAI',
	replicate: 'Replicate',
};

interface AspectOption {
	value: AspectRatio;
	label: () => string;
}

const ASPECT_OPTIONS: AspectOption[] = [
	{ value: '1:1', label: m.slash_image_ratio_square },
	{ value: '16:9', label: m.slash_image_ratio_landscape },
	{ value: '9:16', label: m.slash_image_ratio_portrait },
];

/**
 * Helper — creates an element with optional class & textContent.
 * Keeps the body of openImageGenerationPopup readable.
 */
function el<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	className?: string,
	text?: string
): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
}

/**
 * Opens the image generation popup at the current cursor position.
 */
export function openImageGenerationPopup(editor: Editor): void {
	const insertPos = editor.state.selection.from;

	// ── Positioning ──────────────────────────────────────────────────────────
	const coords = editor.view.coordsAtPos(insertPos);
	const MARGIN = 8;
	let left = coords.left;
	if (left + POPUP_WIDTH > window.innerWidth - MARGIN) {
		left = window.innerWidth - POPUP_WIDTH - MARGIN;
	}
	const POPUP_HEIGHT_ESTIMATE = 240;
	let top = coords.bottom + MARGIN + window.scrollY;
	if (coords.bottom + POPUP_HEIGHT_ESTIMATE > window.innerHeight) {
		top = coords.top - POPUP_HEIGHT_ESTIMATE - MARGIN + window.scrollY;
	}

	// ── State ────────────────────────────────────────────────────────────────
	let selectedRatio: AspectRatio = '1:1';
	let selectedQuality: Quality = 'standard';
	let abortController: AbortController | null = null;
	let closed = false;
	let imageConfigs: ImageConfigSummary[] = [];
	let selectedConfigId: string | null = null;
	let configsLoaded = false;

	// ── DOM scaffold ─────────────────────────────────────────────────────────
	const popup = el('div', 'ai-inline-popup');
	popup.setAttribute('role', 'dialog');
	popup.setAttribute('aria-label', m.slash_image_popup_label());
	popup.setAttribute('aria-modal', 'true');
	// Position is dynamic per-popup → keep these as inline styles.
	popup.style.top = `${top}px`;
	popup.style.left = `${left}px`;
	popup.style.width = `${POPUP_WIDTH}px`;

	// Header
	const header = el('div', 'ai-inline-popup__header');
	const icon = el('span', undefined, '🖼️');
	icon.setAttribute('aria-hidden', 'true');
	const titleEl = el('span', undefined, m.slash_image_popup_label());
	const closeBtn = el('button', 'ai-inline-popup__close', '✕');
	closeBtn.type = 'button';
	closeBtn.setAttribute('aria-label', m.slash_image_popup_close());
	header.append(icon, titleEl, closeBtn);

	// Prompt textarea
	const textarea = el('textarea', 'ai-inline-popup__textarea');
	textarea.placeholder = m.slash_image_placeholder();
	textarea.rows = 2;

	// Options row (aspect ratio + quality)
	const optionsRow = el('div', 'ai-inline-popup__row');

	// Aspect ratio control
	const ratioGroup = el('div', 'ai-inline-popup__group');
	ratioGroup.appendChild(el('span', 'ai-inline-popup__group-label', m.slash_image_ratio_label()));

	const ratioBtns: Map<AspectRatio, HTMLButtonElement> = new Map();
	for (const opt of ASPECT_OPTIONS) {
		const btn = el('button', 'ai-inline-popup__chip', opt.label());
		btn.type = 'button';
		btn.dataset['ratio'] = opt.value;
		btn.dataset['active'] = String(opt.value === selectedRatio);
		btn.onclick = () => {
			selectedRatio = opt.value;
			updateRatioButtons();
		};
		ratioBtns.set(opt.value, btn);
		ratioGroup.appendChild(btn);
	}

	function updateRatioButtons() {
		for (const [ratio, btn] of ratioBtns) {
			btn.dataset['active'] = String(ratio === selectedRatio);
		}
	}

	// Quality control
	const qualityGroup = el('div', 'ai-inline-popup__group ai-inline-popup__group--end');
	qualityGroup.appendChild(
		el('span', 'ai-inline-popup__group-label', m.slash_image_quality_label())
	);

	const qualityOptions: Array<{ value: Quality; label: () => string }> = [
		{ value: 'standard', label: m.slash_image_quality_standard },
		{ value: 'high', label: m.slash_image_quality_high },
	];
	const qualityBtns: Map<Quality, HTMLButtonElement> = new Map();

	for (const opt of qualityOptions) {
		const btn = el('button', 'ai-inline-popup__chip', opt.label());
		btn.type = 'button';
		btn.dataset['quality'] = opt.value;
		btn.dataset['active'] = String(opt.value === selectedQuality);
		btn.onclick = () => {
			selectedQuality = opt.value;
			updateQualityButtons();
		};
		qualityBtns.set(opt.value, btn);
		qualityGroup.appendChild(btn);
	}

	function updateQualityButtons() {
		for (const [quality, btn] of qualityBtns) {
			btn.dataset['active'] = String(quality === selectedQuality);
		}
	}

	optionsRow.append(ratioGroup, qualityGroup);

	// ── Provider row (populated async after fetching available configs) ──
	const providerRow = el('div', 'ai-inline-popup__provider-row');
	const providerLabel = el(
		'span',
		'ai-inline-popup__provider-label',
		`${m.slash_image_provider_label()}:`
	);
	const providerSelect = el('select', 'ai-inline-popup__select');
	// Too narrow for the drawn arrow and its padding (see forms.css).
	providerSelect.dataset['nativeArrow'] = '';
	providerSelect.disabled = true;
	const loadingOpt = el('option', undefined, m.slash_image_loading_providers());
	providerSelect.appendChild(loadingOpt);
	providerSelect.onchange = () => {
		selectedConfigId = providerSelect.value || null;
	};
	providerRow.append(providerLabel, providerSelect);

	// ── Empty state shown when no image provider is configured ──
	const emptyState = el('div', 'ai-inline-popup__empty');
	const emptyTitle = el('strong', undefined, m.slash_image_no_provider_title());
	const emptyDesc = el('span', 'ai-inline-popup__empty-desc', m.slash_image_no_provider_desc());
	const emptyAction = el('a', 'ai-inline-popup__empty-action', m.slash_image_open_settings());
	emptyAction.href = SETTINGS_URL;
	emptyState.append(emptyTitle, emptyDesc, emptyAction);

	// Status row
	const statusRow = el('div', 'ai-inline-popup__status');
	const statusText = el('span');
	statusRow.appendChild(statusText);

	// Footer
	const footer = el('div', 'ai-inline-popup__footer');
	const generateBtn = el('button', 'ai-inline-popup__primary-btn', m.slash_image_btn_generate());
	generateBtn.type = 'button';
	footer.appendChild(generateBtn);

	popup.append(header, emptyState, textarea, optionsRow, providerRow, statusRow, footer);
	document.body.appendChild(popup);

	// ── Async load image-config list ─────────────────────────────────────────
	void (async () => {
		try {
			const res = await fetch('/api/ai.imageConfigs', {
				headers: { Accept: 'application/json' },
			});
			if (closed) return;
			if (!res.ok) {
				configsLoaded = true;
				providerSelect.innerHTML = '';
				const opt = el('option', undefined, '—');
				opt.value = '';
				providerSelect.appendChild(opt);
				providerSelect.disabled = false;
				return;
			}
			const json = (await res.json()) as { configs?: ImageConfigSummary[] };
			imageConfigs = json.configs ?? [];
			configsLoaded = true;
			renderProviderOptions();
		} catch {
			if (closed) return;
			configsLoaded = true;
			providerSelect.disabled = false;
		}
	})();

	function showEmptyState() {
		emptyState.dataset['visible'] = 'true';
		textarea.hidden = true;
		optionsRow.hidden = true;
		providerRow.hidden = true;
		footer.hidden = true;
	}

	function renderProviderOptions() {
		// No image configs at all → switch popup into empty-state mode.
		if (imageConfigs.length === 0) {
			showEmptyState();
			return;
		}

		const usable = imageConfigs.filter((c) => c.hasKey);
		// All configs lack an API key → treat like empty so user goes to settings.
		if (usable.length === 0) {
			showEmptyState();
			return;
		}

		// Single usable config → don't show a dropdown, just a quiet info line.
		const single = usable[0];
		if (usable.length === 1 && single) {
			selectedConfigId = single.id;
			providerSelect.hidden = true;
			providerLabel.textContent = `${m.slash_image_provider_label()}: ${
				PROVIDER_DISPLAY[single.provider] ?? single.provider
			} · ${single.label}`;
			providerLabel.classList.add('ai-inline-popup__provider-label--single');
			return;
		}

		// Multiple configs → real dropdown; default-selected first.
		providerSelect.innerHTML = '';
		const sorted = [...usable].sort((a, b) =>
			a.isDefault === b.isDefault ? 0 : a.isDefault ? -1 : 1
		);
		for (const cfg of sorted) {
			const providerName = PROVIDER_DISPLAY[cfg.provider] ?? cfg.provider;
			const labelText = cfg.isDefault
				? `${cfg.label} (${providerName}) ★`
				: `${cfg.label} (${providerName})`;
			const opt = el('option', undefined, labelText);
			opt.value = cfg.id;
			providerSelect.appendChild(opt);
		}
		const first = sorted[0];
		if (!first) return;
		selectedConfigId = first.id;
		providerSelect.value = selectedConfigId;
		providerSelect.disabled = false;
	}

	// ── Helpers ───────────────────────────────────────────────────────────────
	function close() {
		if (closed) return;
		closed = true;
		abortController?.abort();
		popup.remove();
		document.removeEventListener('mousedown', handleOutsideClick, true);
		document.removeEventListener('keydown', handleDocKeydown, true);
	}

	function setStatus(text: string, isError = false) {
		statusText.textContent = text;
		if (text) {
			statusRow.dataset['visible'] = 'true';
			statusRow.dataset['error'] = String(isError);
		} else {
			delete statusRow.dataset['visible'];
			delete statusRow.dataset['error'];
		}
	}

	function setBusy(busy: boolean) {
		textarea.disabled = busy;
		generateBtn.disabled = busy;
		// Disable option buttons while generating
		for (const btn of ratioBtns.values()) btn.disabled = busy;
		for (const btn of qualityBtns.values()) btn.disabled = busy;

		if (busy) {
			generateBtn.textContent = m.slash_image_btn_stop();
			generateBtn.onclick = () => abortController?.abort();
		} else {
			generateBtn.textContent = m.slash_image_btn_generate();
			generateBtn.onclick = () => void submit();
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
		setStatus(m.slash_image_status_generating());

		try {
			const requestBody: Record<string, unknown> = {
				prompt,
				aspectRatio: selectedRatio,
				quality: selectedQuality,
			};
			// Only forward configId when we're certain about the selection.
			if (configsLoaded && selectedConfigId) {
				requestBody.configId = selectedConfigId;
			}

			const res = await fetch('/api/ai.images.generate', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(requestBody),
				signal: abortController.signal,
			});

			if (!res.ok) {
				const json = (await res
					.json()
					.catch(() => ({ error: m.slash_image_error_generic() }))) as {
					error?: string;
					message?: string;
					code?: string;
					max?: number;
				};
				const rawMsg = json.error ?? json.message ?? m.slash_image_error_generic();
				const lower = rawMsg.toLowerCase();

				let userMsg: string;
				if (res.status === 429 || json.code === 'image_rate_limit') {
					userMsg = m.slash_image_error_rate_limit({
						max: String(json.max ?? '∞'),
					});
				} else if (
					lower.includes('no image-generation provider') ||
					lower.includes('no openai provider') ||
					lower.includes('not set')
				) {
					userMsg = m.slash_image_error_no_provider();
				} else {
					userMsg = rawMsg;
				}

				setStatus(userMsg, true);
				setBusy(false);
				return;
			}

			// Server uses the api-helpers `ok()` wrapper:
			//   { ok: true, data: { url, attachmentId, alt, revisedPrompt, provider } }
			// Reading res.json().url directly was the original bug — payload
			// looked empty even though the image was already on disk.
			const envelope = (await res.json()) as {
				ok?: boolean;
				data?: { url?: string; alt?: string; revisedPrompt?: string };
			};
			const data = envelope.data;

			if (!data?.url) {
				setStatus(m.slash_image_error_generic(), true);
				setBusy(false);
				return;
			}

			setStatus(m.slash_image_status_done());
			close();

			// Insert image node, then put cursor immediately after it. Avoids the
			// `TextSelection endpoint not pointing into a node with inline content`
			// console warning that fires when .focus() lands on an atom node.
			editor
				.chain()
				.insertContentAt(insertPos, {
					type: 'image',
					attrs: {
						src: data.url,
						alt: data.alt ?? prompt,
						title: data.revisedPrompt ?? null,
					},
				})
				.focus(insertPos + 1)
				.run();
		} catch (err) {
			if ((err as Error)?.name === 'AbortError') {
				setStatus('');
				setBusy(false);
			} else {
				setStatus((err as Error)?.message ?? m.slash_image_error_generic(), true);
				setBusy(false);
			}
		}
	}

	// ── Event wiring ─────────────────────────────────────────────────────────
	closeBtn.onclick = close;
	generateBtn.onclick = () => void submit();

	// Cmd/Ctrl+Enter while typing → submit shortcut
	textarea.addEventListener('keydown', (e) => {
		if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
			e.preventDefault();
			void submit();
		}
	});

	// Escape closes from anywhere inside the popup (textarea OR chips OR
	// buttons). Previously the listener was on the textarea only, so once the
	// user clicked a chip the focus left the input and Escape stopped working.
	function handleDocKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape' && popup.contains(e.target as Node | null)) {
			e.stopPropagation();
			e.preventDefault();
			close();
		}
	}
	document.addEventListener('keydown', handleDocKeydown, true);

	// Close when clicking outside — but ONLY when there's nothing to lose.
	//
	// Previously this was unconditional, which meant: user types a prompt,
	// glances away to think / copy something, accidentally clicks beside the
	// popup → typed prompt + selected options vanish. Painful UX.
	//
	// Now: outside-click only closes if the textarea is empty AND we're not
	// generating. With content present the user must dismiss explicitly via
	// ✕ button or Escape — same pattern as Notion/Linear's inline composers.
	function handleOutsideClick(e: MouseEvent) {
		if (popup.contains(e.target as Node)) return;
		const hasContent = textarea.value.trim().length > 0;
		const isBusy = abortController !== null && !abortController.signal.aborted;
		if (hasContent || isBusy) return;
		close();
		document.removeEventListener('mousedown', handleOutsideClick, true);
	}
	setTimeout(() => {
		document.addEventListener('mousedown', handleOutsideClick, true);
	}, 100);

	// Auto-focus prompt
	setTimeout(() => textarea.focus(), 50);
}
