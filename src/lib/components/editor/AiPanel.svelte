<script lang="ts">
	import type { Editor } from '@tiptap/core';
	import { createNodeFromContent } from '@tiptap/core';
	import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
	import type { Fragment } from '@tiptap/pm/model';
	import { onDestroy, onMount } from 'svelte';
	import DOMPurify from 'dompurify';
	import MarkdownIt from 'markdown-it';
	import * as m from '$lib/paraglide/messages.js';

	interface Props {
		/** The active TipTap editor instance, or null when editor is not mounted */
		editor: Editor | null;
		/** Whether the panel is visible */
		open: boolean;
		/** Called when user closes the panel */
		onClose: () => void;
		/** Optional: specific LLM config ID to use. Null → team default. */
		configId?: string | null;
	}

	type PanelState = 'idle' | 'streaming' | 'finalizing' | 'done' | 'partial' | 'error';
	type ContextMode = 'none' | 'selection' | 'document';

	let { editor, open, onClose, configId = null }: Props = $props();

	let panelEl = $state<HTMLDivElement | null>(null);
	let textareaEl = $state<HTMLTextAreaElement | null>(null);
	let message = $state('');
	let panelState = $state<PanelState>('idle');
	let preview = $state('');
	let errorMessage = $state('');

	/**
	 * Nutzerseitig konfigurierte Panel-Höhe in px (null = CSS-Default 60dvh).
	 * Persistiert in localStorage, damit der User die Höhe nur einmal pro
	 * Browser einstellen muss.
	 */
	let panelHeight = $state<number | null>(null);
	let isDesktop = $state(false);
	let isResizing = $state(false);
	const PANEL_MIN_HEIGHT = 220;
	const PANEL_HEIGHT_STORAGE_KEY = 'orimora.aiPanel.height';

	function getPanelMaxHeight(): number {
		if (typeof window === 'undefined') return 800;
		return Math.round(window.innerHeight * 0.9);
	}

	/**
	 * Reaktive Maximalhöhe — wird auf Resize neu berechnet, damit
	 * aria-valuemax und Clamping zur aktuellen Viewport-Höhe passen.
	 */
	let panelMaxHeight = $state(800);
	const ariaValueNow = $derived(panelHeight !== null ? Math.round(panelHeight) : undefined);
	/**
	 * Wenn der Provider die Antwort wegen `max_tokens` abgeschnitten hat,
	 * setzen wir das Flag und zeigen einen sichtbaren Hinweis. Stream-Daten
	 * bleiben vollständig (auch der Teil bis zum Stop), aber der User soll
	 * wissen, dass „länger" möglich wäre.
	 */
	let truncated = $state(false);
	// Hält bewusst KEIN $state — AbortController enthält native Slots, die durch
	// Svelte-Proxies zerstört würden (signal/abort würden nicht mehr verknüpft).
	let abortController: AbortController | null = null;
	let contextMode = $state<ContextMode>('none');

	const MAX_CHARS = 4000;

	// Labels AND prompts are localized — a German button must insert a German
	// prompt (a localized instruction keeps the model answering in the user's
	// language for a same-language document).
	const QUICK_PROMPTS = $derived([
		{ label: m.ai_fix_spelling(), prompt: m.ai_fix_spelling_prompt() },
		{ label: m.ai_rewrite(), prompt: m.ai_rewrite_prompt() },
		{ label: m.ai_summarize(), prompt: m.ai_summarize_prompt() },
		{ label: m.ai_simplify(), prompt: m.ai_simplify_prompt() },
		{ label: m.ai_continue(), prompt: m.ai_continue_prompt() },
	]);
	const charCount = $derived(message.length);
	const hasSelection = $derived(editor !== null && !editor.state.selection.empty);
	const canSubmit = $derived(
		panelState === 'idle' && message.trim().length > 0 && charCount <= MAX_CHARS
	);
	const isBusy = $derived(panelState === 'streaming' || panelState === 'finalizing');

	/** Text that will be sent as context based on current mode */
	const contextText = $derived.by((): string => {
		if (!editor) return '';
		if (contextMode === 'selection') {
			return editor.state.selection.empty
				? ''
				: editor.state.doc.textBetween(
						editor.state.selection.from,
						editor.state.selection.to,
						'\n'
					);
		}
		if (contextMode === 'document') {
			return editor.getText();
		}
		return '';
	});

	/** Short preview of context to show in the UI (max 120 chars) */
	const contextPreview = $derived.by((): string => {
		if (!contextText) return '';
		return contextText.length > 120 ? contextText.slice(0, 117) + '…' : contextText;
	});

	/** Auto-resize textarea to fit content (min 2 rows, max 6 rows) */
	function resizeTextarea() {
		if (!textareaEl) return;
		textareaEl.style.height = 'auto';
		const lineHeight = parseInt(getComputedStyle(textareaEl).lineHeight) || 20;
		const minH = lineHeight * 2 + 16;
		const maxH = lineHeight * 6 + 16;
		textareaEl.style.height = `${Math.min(Math.max(textareaEl.scrollHeight, minH), maxH)}px`;
	}

	/** Auto-focus textarea when panel opens; auto-set contextMode based on selection */
	$effect(() => {
		if (open) {
			// Auto-select 'selection' mode when text is selected on open
			contextMode = editor && !editor.state.selection.empty ? 'selection' : 'none';
			setTimeout(() => textareaEl?.focus(), 50);
		}
	});

	/**
	 * Mount-Hook: Höhe aus localStorage holen, panelMaxHeight zur aktuellen
	 * Viewport-Größe initialisieren und auf Resize-Events horchen, damit
	 * Clamping/ARIA bei rotiertem Mobilgerät und geändertem Browser-Fenster
	 * korrekt bleiben.
	 */
	onMount(() => {
		const desktopMq = window.matchMedia('(min-width: 1024px)');
		isDesktop = desktopMq.matches;
		const desktopHandler = (e: MediaQueryListEvent) => {
			isDesktop = e.matches;
		};
		desktopMq.addEventListener('change', desktopHandler);

		panelMaxHeight = getPanelMaxHeight();
		try {
			const raw = localStorage.getItem(PANEL_HEIGHT_STORAGE_KEY);
			if (raw) {
				const n = Number.parseInt(raw, 10);
				if (Number.isFinite(n) && n >= PANEL_MIN_HEIGHT) {
					panelHeight = Math.min(n, panelMaxHeight);
				}
			}
		} catch {
			// localStorage nicht verfügbar (Private-Mode etc.) — Default verwenden.
		}

		const onWindowResize = () => {
			panelMaxHeight = getPanelMaxHeight();
			if (panelHeight !== null && panelHeight > panelMaxHeight) {
				panelHeight = panelMaxHeight;
			}
		};
		window.addEventListener('resize', onWindowResize);
		return () => {
			window.removeEventListener('resize', onWindowResize);
			desktopMq.removeEventListener('change', desktopHandler);
		};
	});

	let dragStartY = 0;
	let dragStartHeight = 0;

	const KB_RESIZE_STEP = 16;
	const KB_RESIZE_STEP_LARGE = 64;

	/** Persistiert die aktuelle Panel-Höhe (best-effort) in localStorage. */
	function persistPanelHeight() {
		if (panelHeight === null) return;
		try {
			localStorage.setItem(PANEL_HEIGHT_STORAGE_KEY, String(Math.round(panelHeight)));
		} catch {
			// localStorage nicht verfügbar (Private-Mode etc.) — Höhe bleibt
			// nur in dieser Session erhalten.
		}
	}

	/** Klemmt einen Höhen-Wert auf die zulässigen Grenzen. */
	function clampPanelHeight(value: number): number {
		return Math.min(Math.max(value, PANEL_MIN_HEIGHT), getPanelMaxHeight());
	}

	/**
	 * Aktuelle effektive Höhe für ARIA / Keyboard-Berechnungen. Wenn der
	 * User noch nichts angepasst hat (`panelHeight === null`), benutzen wir
	 * die tatsächlich gerenderte Höhe; im SSR-Pfad einen sinnvollen Default.
	 */
	function getCurrentPanelHeight(): number {
		if (panelHeight !== null) return panelHeight;
		if (panelEl) return panelEl.getBoundingClientRect().height;
		if (typeof window === 'undefined') return 400;
		return Math.round(window.innerHeight * 0.6);
	}

	function startResize(e: PointerEvent) {
		if (!panelEl) return;
		e.preventDefault();
		isResizing = true;
		dragStartY = e.clientY;
		dragStartHeight = panelEl.getBoundingClientRect().height;
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
	}

	function onResize(e: PointerEvent) {
		if (!isResizing) return;
		// Drag nach oben (delta positiv) → Panel höher.
		const delta = dragStartY - e.clientY;
		panelHeight = clampPanelHeight(dragStartHeight + delta);
	}

	function endResize(e: PointerEvent) {
		if (!isResizing) return;
		isResizing = false;
		try {
			(e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
		} catch {
			// kein aktiver Capture mehr — ignorieren
		}
		persistPanelHeight();
	}

	/**
	 * Keyboard-Resizing — folgt dem WAI-ARIA "Window Splitter"-Pattern:
	 *   ↑ / ↓        kleiner Schritt (16 px)
	 *   Shift+↑/↓    großer Schritt (64 px)
	 *   PageUp/Down  großer Schritt
	 *   Home / End   Minimum / Maximum
	 *
	 * Wir definieren "Pfeil hoch = Panel größer" konsistent mit der
	 * Maus-Drag-Richtung (das Panel wächst nach oben).
	 */
	function onResizeKeydown(e: KeyboardEvent) {
		const step = e.shiftKey ? KB_RESIZE_STEP_LARGE : KB_RESIZE_STEP;
		const current = getCurrentPanelHeight();
		let next: number | null = null;

		switch (e.key) {
			case 'ArrowUp':
				next = current + step;
				break;
			case 'ArrowDown':
				next = current - step;
				break;
			case 'PageUp':
				next = current + KB_RESIZE_STEP_LARGE;
				break;
			case 'PageDown':
				next = current - KB_RESIZE_STEP_LARGE;
				break;
			case 'Home':
				next = PANEL_MIN_HEIGHT;
				break;
			case 'End':
				next = getPanelMaxHeight();
				break;
			default:
				return;
		}

		e.preventDefault();
		panelHeight = clampPanelHeight(next);
		persistPanelHeight();
	}

	/** Cleanup abort controller on destroy */
	onDestroy(() => {
		abortController?.abort();
	});

	/** Kann der User die Preview einfügen? Sobald auch nur ein Zeichen da ist. */
	const hasInsertableContent = $derived(preview.trim().length > 0);

	/**
	 * Eigene markdown-it-Instanz für die KI-Vorschau. Bewusst NICHT der
	 * `editor.storage.markdown.parser`, weil dieser durch
	 * tiptap-markdown mit `html: false` initialisiert wird — dadurch
	 * würden HTML-Tags, die manche Modelle trotz System-Prompt
	 * einstreuen (z. B. `<h2>`, `<p>`, `<strong>`), als Entities
	 * escaped (`&lt;h2&gt;`).
	 *
	 * Mit `html: true` lassen wir HTML zu und härten direkt danach mit
	 * DOMPurify (XSS-frei, nur safe HTML-Subset). Beim Einfügen in den
	 * Editor parst ProseMirror das HTML über sein Schema und mapped
	 * `<h2>` auf den Heading-2-Node, `<p>` auf Paragraph etc. — beim
	 * Speichern serialisiert tiptap-markdown wieder zu sauberem
	 * Markdown.
	 */
	const mdRenderer = new MarkdownIt({
		html: true,
		linkify: true,
		typographer: false,
		breaks: false,
	});

	/**
	 * Manche LLMs ignorieren den "no code block wrapper"-System-Prompt und
	 * antworten mit ` ```html … ``` ` oder ` ```markdown … ``` `. Wenn die
	 * GESAMTE Antwort genau ein Fenced Block ist und die Sprache prose-
	 * artig ist, packen wir den Inhalt aus — sonst landet das HTML als
	 * escapter Text in einem Code-Block im Editor (Bug aus Beta-Test).
	 *
	 * Echte Code-Antworten ("```typescript ..." oder "```bash ...") lassen
	 * wir unangetastet — die sollen Code bleiben.
	 */
	const PROSE_WRAPPER_LANGS = new Set(['', 'html', 'htm', 'xml', 'markdown', 'md']);
	function stripWrappingCodeBlock(md: string): string {
		const trimmed = md.trim();
		const match = trimmed.match(/^```([a-zA-Z0-9_-]*)\s*\n([\s\S]*?)\n```$/);
		if (!match) return md;
		const lang = (match[1] ?? '').toLowerCase();
		if (!PROSE_WRAPPER_LANGS.has(lang)) return md;
		return match[2] ?? md;
	}

	/**
	 * Beginnt der Text mit einem typischen Block-HTML-Tag? Dann ist die
	 * Antwort de facto HTML — markdown-it würde inline-HTML innerhalb von
	 * Markdown-Inhalten sauber durchlassen, aber wenn die GANZE Antwort
	 * HTML ist, sparen wir uns den Markdown-Roundtrip und sanitisieren
	 * direkt. Das ist robust gegen Modelle, die den System-Prompt zu
	 * "Markdown only" konsequent ignorieren.
	 */
	function looksLikeHtml(text: string): boolean {
		return /^\s*<(h[1-6]|p|ul|ol|li|div|section|article|blockquote|pre|table|hr|br|strong|em)\b/i.test(
			text
		);
	}

	function markdownToSafeHtml(rawMd: string): string {
		if (!rawMd) return '';
		try {
			const md = stripWrappingCodeBlock(rawMd);
			const html = looksLikeHtml(md) ? md : mdRenderer.render(md);
			return DOMPurify.sanitize(html, {
				USE_PROFILES: { html: true },
			});
		} catch {
			const escaped = rawMd
				.replace(/&/g, '&amp;')
				.replace(/</g, '&lt;')
				.replace(/>/g, '&gt;');
			return `<pre>${escaped}</pre>`;
		}
	}

	/**
	 * Live gerenderte HTML-Vorschau der KI-Antwort. Re-läuft bei jedem Delta,
	 * markdown-it ist schnell genug für die typische Antwortgröße. Falls das
	 * irgendwann zum Bottleneck wird, kann man hier einen 100 ms-Throttle
	 * einziehen — bisher nicht nötig.
	 */
	const previewHtml = $derived(markdownToSafeHtml(preview));

	async function submit() {
		const trimmed = message.trim();
		if (!trimmed || panelState !== 'idle') return;

		preview = '';
		errorMessage = '';
		truncated = false;
		panelState = 'streaming';

		const ctx = contextText;

		const ctrl = new AbortController();
		abortController = ctrl;

		try {
			const response = await fetch('/api/ai.chat', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					message: trimmed,
					context: ctx || undefined,
					contextType: contextMode,
					configId: configId ?? undefined,
				}),
				signal: ctrl.signal,
			});

			if (!response.ok || !response.body) {
				let msg = `HTTP ${response.status}`;
				try {
					const body = (await response.json()) as { message?: string };
					msg = body.message ?? msg;
				} catch {
					msg = (await response.text().catch(() => msg)) || msg;
				}
				throw new Error(msg);
			}

			await parseSSEStream(response.body, ctrl.signal);
		} catch (err) {
			if ((err as Error)?.name === 'AbortError') {
				// User-seitiger Abort: wenn etwas geschrieben wurde, als partial behalten,
				// sonst zurück auf idle.
				panelState = preview.trim().length > 0 ? 'partial' : 'idle';
			} else {
				errorMessage = (err as Error)?.message ?? m.ai_error_generic();
				panelState = 'error';
			}
		} finally {
			abortController = null;
		}
	}

	async function parseSSEStream(body: ReadableStream<Uint8Array>, signal: AbortSignal) {
		const reader = body.getReader();
		const decoder = new TextDecoder();
		let buffer = '';

		try {
			while (true) {
				if (signal.aborted) break;
				const { done, value } = await reader.read();
				if (done) break;

				buffer += decoder.decode(value, { stream: true });

				const parts = buffer.split('\n\n');
				buffer = parts.pop() ?? '';

				for (const part of parts) {
					const dataLine = part.split('\n').find((l) => l.startsWith('data: '));
					if (!dataLine) continue;

					const jsonStr = dataLine.slice('data: '.length).trim();
					if (!jsonStr) continue;

					let event: {
						type: string;
						content?: string;
						markdown?: string;
						message?: string;
						partial?: boolean;
						truncated?: boolean;
					};
					try {
						event = JSON.parse(jsonStr);
					} catch {
						continue;
					}

					if (event.type === 'delta' && typeof event.content === 'string') {
						preview += event.content;
					} else if (event.type === 'finalizing') {
						panelState = 'finalizing';
					} else if (event.type === 'done') {
						// Server liefert final die ganze Markdown-Spur mit — als
						// Absicherung gegen verlorene Deltas übernehmen wir sie.
						if (event.markdown && event.markdown.length > preview.length) {
							preview = event.markdown;
						}
						truncated = event.truncated === true;
						panelState = 'done';
						return;
					} else if (event.type === 'error') {
						if (event.markdown && event.markdown.length > preview.length) {
							preview = event.markdown;
						}
						errorMessage = event.message ?? m.ai_error_streaming();
						// Bei Teilantwort: 'partial' statt 'error', damit der User
						// das Erzeugte trotzdem einfügen kann.
						panelState =
							event.partial && preview.trim().length > 0 ? 'partial' : 'error';
						return;
					} else if (event.type === 'cancelled') {
						if (event.markdown && event.markdown.length > preview.length) {
							preview = event.markdown;
						}
						panelState = preview.trim().length > 0 ? 'partial' : 'idle';
						return;
					}
				}
			}
		} finally {
			reader.cancel().catch(() => {});
		}

		// Stream endete ohne terminales Event (Netz, Proxy, Reader-Close):
		// behandeln wie 'partial', damit der Inhalt nicht verloren geht.
		if (panelState === 'streaming' || panelState === 'finalizing') {
			panelState = preview.trim().length > 0 ? 'partial' : 'idle';
		}
	}

	function cancel() {
		abortController?.abort();
		abortController = null;
	}

	/**
	 * Schreibt Mermaid-Code-Fences (die markdown-it als
	 * `<pre><code class="language-mermaid">…</code></pre>` rendert) in das
	 * `<div data-mermaid-block>` Format um, das `MermaidBlock.parseHTML`
	 * erwartet. Dadurch landen KI-generierte Mermaid-Diagramme beim Einfügen
	 * direkt als Live-Diagram-Node statt als Code-Block.
	 *
	 * Nur in `buildContentNode` aktiv — die Vorschau zeigt weiter einen
	 * Code-Block (kein Mermaid-Render in der AI-Preview-Box).
	 */
	function rewriteMermaidFences(html: string): string {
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
	 * Wandelt die KI-Antwort in einen ProseMirror-Node vor — und umgeht damit
	 * den Bug, der dazu führt, dass HTML-Tags als roher Text im Editor landen.
	 *
	 * Hintergrund / Fallstrick:
	 * - tiptap-markdown patched `setContent` UND `insertContentAt`.
	 * - Tiptaps `insertContent` ruft intern `insertContentAt` auf — der Patch
	 *   greift auch dort, prüft `typeof value === 'string'` und schickt den
	 *   String durch markdown-it mit `html: false`. Ergebnis: `<` → `&lt;`.
	 *
	 * Lösung: HTML einmal lokal mit `createNodeFromContent` zu einem
	 * ProseMirror-Node parsen und den Node (kein String!) übergeben.
	 */
	function buildContentNode(): ProseMirrorNode | Fragment | null {
		if (!editor) return null;
		let html = markdownToSafeHtml(preview);
		if (!html) return null;
		html = rewriteMermaidFences(html);
		return createNodeFromContent(html, editor.schema, {
			parseOptions: { preserveWhitespace: 'full' },
		});
	}

	function insertBelow() {
		if (!editor || !hasInsertableContent) return;
		const node = buildContentNode();
		if (!node) return;
		// Position bestimmen:
		// - Echte Range markiert? → direkt hinter die Selection.
		// - Leere Selection / Editor nie fokussiert (pos=0)? → ans Dokument-Ende.
		const sel = editor.state.selection;
		const docEnd = editor.state.doc.content.size;
		const pos = sel.empty ? docEnd : sel.to;
		editor.chain().focus().setTextSelection(pos).insertContent(node).run();
		onClose();
	}

	function replaceSelection() {
		if (!editor || !hasInsertableContent) return;
		const node = buildContentNode();
		if (!node) return;
		// `insertContent` ersetzt die aktuelle Selection automatisch.
		editor.chain().focus().insertContent(node).run();
		onClose();
	}

	function replaceDocument() {
		if (!editor || !hasInsertableContent) return;
		const node = buildContentNode();
		if (!node) return;
		editor.chain().focus().setContent(node).run();
		onClose();
	}

	function applyQuickPrompt(prompt: string) {
		message = prompt;
		resizeTextarea();
		textareaEl?.focus();
	}

	function discard() {
		preview = '';
		errorMessage = '';
		truncated = false;
		panelState = 'idle';
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			onClose();
			return;
		}
		if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
			e.preventDefault();
			submit();
		}
	}

	function handleInput() {
		resizeTextarea();
	}

	function handleClose() {
		if (panelState === 'streaming' || panelState === 'finalizing') cancel();
		onClose();
	}
</script>

<div
	bind:this={panelEl}
	class="ai-panel"
	class:ai-panel--open={open}
	class:ai-panel--resizing={isResizing}
	class:ai-panel--has-explicit-height={panelHeight !== null}
	role="complementary"
	aria-label={m.ai_panel_label()}
	style:height={panelHeight !== null && !isDesktop ? `${panelHeight}px` : null}
	style:max-height={panelHeight !== null && !isDesktop ? `${panelHeight}px` : null}
>
	<!--
		Resize-Handle nach WAI-ARIA "Window Splitter"-Pattern:
		role="separator" + tabindex="0" macht das Element fokussierbar
		und Screenreadern als Teiler zwischen Panel und Editor erkennbar.
		aria-valuemin/max/now liefern die Höhen-Range.

		Svelte-A11y-Lint kennt diesen interaktiven Splitter-Subtype von
		`separator` nicht — die beiden Rules sind hier korrekt unzutreffend.
	-->
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<div
		class="ai-panel__drag-handle"
		role="separator"
		tabindex="0"
		aria-label={m.ai_resize_panel()}
		title={m.ai_resize_panel()}
		aria-orientation="horizontal"
		aria-valuemin={PANEL_MIN_HEIGHT}
		aria-valuemax={panelMaxHeight}
		aria-valuenow={ariaValueNow}
		onpointerdown={startResize}
		onpointermove={onResize}
		onpointerup={endResize}
		onpointercancel={endResize}
		onkeydown={onResizeKeydown}
	>
		<span class="ai-panel__drag-handle__bar" aria-hidden="true"></span>
	</div>

	<button class="ai-panel__close" onclick={handleClose} aria-label={m.ai_close()} type="button">
		<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
			<path
				d="M4 4L12 12M12 4L4 12"
				stroke="currentColor"
				stroke-width="1.5"
				stroke-linecap="round"
			/>
		</svg>
	</button>

	<div class="ai-panel__header">
		<svg
			class="ai-panel__icon"
			width="16"
			height="16"
			viewBox="0 0 16 16"
			fill="none"
			aria-hidden="true"
		>
			<path
				d="M8 1.5C8 1.5 9.5 4 12.5 4C12.5 7 10.5 9.5 8 10.5C5.5 9.5 3.5 7 3.5 4C6.5 4 8 1.5 8 1.5Z"
				stroke="currentColor"
				stroke-width="1.2"
				stroke-linejoin="round"
			/>
			<path
				d="M8 10.5V14.5"
				stroke="currentColor"
				stroke-width="1.2"
				stroke-linecap="round"
			/>
			<path
				d="M5.5 14.5H10.5"
				stroke="currentColor"
				stroke-width="1.2"
				stroke-linecap="round"
			/>
		</svg>
		<span class="ai-panel__title">{m.ai_title()}</span>

		<!-- Context mode chips -->
		<div class="ai-panel__context-chips" role="group" aria-label={m.ai_context_mode()}>
			<button
				type="button"
				class="ai-panel__chip"
				class:ai-panel__chip--active={contextMode === 'none'}
				onclick={() => {
					contextMode = 'none';
				}}
				aria-pressed={contextMode === 'none'}>{m.ai_context_none()}</button
			>
			<button
				type="button"
				class="ai-panel__chip"
				class:ai-panel__chip--active={contextMode === 'selection'}
				onclick={() => {
					contextMode = 'selection';
				}}
				aria-pressed={contextMode === 'selection'}
				title={!hasSelection ? m.ai_context_select_first() : undefined}
				>{hasSelection ? m.ai_context_selection_ok() : m.ai_context_selection()}</button
			>
			<button
				type="button"
				class="ai-panel__chip"
				class:ai-panel__chip--active={contextMode === 'document'}
				onclick={() => {
					contextMode = 'document';
				}}
				aria-pressed={contextMode === 'document'}>{m.ai_context_full_doc()}</button
			>
		</div>
	</div>

	<!-- Context preview -->
	{#if contextMode !== 'none' && contextPreview}
		<div class="ai-panel__context-preview" aria-label={m.ai_context_preview()}>
			<span class="ai-panel__context-preview__label"
				>{contextMode === 'selection'
					? m.ai_context_label_selection()
					: m.ai_context_label_document()}</span
			>
			<span class="ai-panel__context-preview__text">{contextPreview}</span>
		</div>
	{:else if contextMode === 'selection' && !hasSelection}
		<div class="ai-panel__context-hint">
			{m.ai_context_hint_no_selection()}
		</div>
	{/if}

	<!-- Quick prompt chips -->
	{#if panelState === 'idle'}
		<div class="ai-panel__quick-prompts" role="group" aria-label={m.ai_quick_prompts()}>
			{#each QUICK_PROMPTS as qp (qp.label)}
				<button
					type="button"
					class="ai-panel__quick-chip"
					onclick={() => applyQuickPrompt(qp.prompt)}
					title={qp.prompt}>{qp.label}</button
				>
			{/each}
		</div>
	{/if}

	{#if isBusy || panelState === 'done' || panelState === 'partial' || (panelState === 'error' && preview)}
		<div class="ai-panel__preview" aria-live="polite" aria-label={m.ai_response_label()}>
			{#if panelState === 'streaming' && !preview}
				<div class="ai-panel__thinking" aria-label={m.ai_thinking()}>
					<span class="dot"></span>
					<span class="dot"></span>
					<span class="dot"></span>
				</div>
			{:else if panelState === 'done' && !hasInsertableContent}
				<!--
					Modell hat ein `done`-Event geliefert, aber keinen Inhalt
					(content_filter, leere Antwort, …). Statt leerer Box klare
					Hint anzeigen, damit der User weiß warum nichts erscheint.
				-->
				<div class="ai-panel__empty-result" role="status">
					<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
						<circle cx="8" cy="8" r="6.5" stroke="currentColor" stroke-width="1.4" />
						<path
							d="M8 5V8.5"
							stroke="currentColor"
							stroke-width="1.4"
							stroke-linecap="round"
						/>
						<circle cx="8" cy="11" r="0.75" fill="currentColor" />
					</svg>
					<span>{m.ai_empty_response()}</span>
				</div>
			{:else}
				<!-- previewHtml ist DOMPurify-sanitized; siehe markdownToSafeHtml() -->
				<div class="ai-panel__rendered">{@html previewHtml}</div>
				{#if truncated && (panelState === 'done' || panelState === 'partial')}
					<div class="ai-panel__truncated" role="status">
						<svg
							width="14"
							height="14"
							viewBox="0 0 16 16"
							fill="none"
							aria-hidden="true"
						>
							<circle
								cx="8"
								cy="8"
								r="6.5"
								stroke="currentColor"
								stroke-width="1.4"
							/>
							<path
								d="M8 5V8.5"
								stroke="currentColor"
								stroke-width="1.4"
								stroke-linecap="round"
							/>
							<circle cx="8" cy="11" r="0.75" fill="currentColor" />
						</svg>
						<span>{m.ai_truncated_hint()}</span>
					</div>
				{/if}
				{#if panelState === 'finalizing'}
					<div class="ai-panel__finalizing" aria-live="polite">
						<span class="ai-panel__finalizing-spinner" aria-hidden="true"></span>
						<span>{m.ai_finalizing()}</span>
					</div>
				{/if}
			{/if}
		</div>
	{/if}

	{#if panelState === 'error'}
		<div class="ai-panel__error" role="alert">
			<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
				<circle cx="8" cy="8" r="6.5" stroke="currentColor" stroke-width="1.4" />
				<path
					d="M8 5V8.5"
					stroke="currentColor"
					stroke-width="1.4"
					stroke-linecap="round"
				/>
				<circle cx="8" cy="11" r="0.75" fill="currentColor" />
			</svg>
			<span>
				{errorMessage}
				{#if errorMessage.toLowerCase().includes('provider') || errorMessage
						.toLowerCase()
						.includes('configured')}
					<a href="/settings/ai" class="ai-panel__error-link"
						>{m.ai_configure_providers()}</a
					>
				{/if}
			</span>
		</div>
	{/if}

	<div class="ai-panel__input-row">
		<div class="ai-panel__textarea-wrap">
			<textarea
				bind:this={textareaEl}
				bind:value={message}
				class="ai-panel__textarea"
				placeholder={m.ai_placeholder()}
				rows="2"
				maxlength={MAX_CHARS}
				disabled={isBusy}
				onkeydown={handleKeydown}
				oninput={handleInput}
				aria-label={m.ai_placeholder()}
			></textarea>
			<span
				class="ai-panel__char-count"
				aria-label={m.ai_char_count({ current: charCount, max: MAX_CHARS })}
			>
				{charCount}/{MAX_CHARS}
			</span>
		</div>

		{#if isBusy}
			<button
				class="ai-panel__btn ai-panel__btn--cancel"
				onclick={cancel}
				disabled={panelState === 'finalizing'}
				type="button"
				aria-label={m.ai_cancel_generation()}
			>
				<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<rect x="4" y="4" width="8" height="8" rx="1" fill="currentColor" />
				</svg>
				{m.cancel()}
			</button>
		{:else}
			<button
				class="ai-panel__btn ai-panel__btn--send"
				onclick={submit}
				disabled={!canSubmit}
				type="button"
				aria-label={m.ai_send_label()}
				title={m.ai_send_title()}
			>
				<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<path
						d="M8 12V4M8 4L4.5 7.5M8 4L11.5 7.5"
						stroke="currentColor"
						stroke-width="1.5"
						stroke-linecap="round"
						stroke-linejoin="round"
					/>
				</svg>
			</button>
		{/if}
	</div>

	{#if panelState === 'done' || panelState === 'partial' || panelState === 'error'}
		<div class="ai-panel__actions">
			{#if panelState === 'partial'}
				<div class="ai-panel__hint" role="status">
					{m.ai_partial_hint()}
				</div>
			{/if}
			{#if panelState === 'done' || panelState === 'partial'}
				<button
					class="ai-panel__action-btn ai-panel__action-btn--primary"
					onclick={insertBelow}
					type="button"
					disabled={!hasInsertableContent}
				>
					{m.ai_insert_below()}
				</button>
				{#if contextMode === 'selection'}
					<button
						class="ai-panel__action-btn ai-panel__action-btn--primary"
						onclick={replaceSelection}
						type="button"
						disabled={!hasInsertableContent || !hasSelection}
						title={!hasSelection ? m.ai_context_select_first() : undefined}
					>
						{m.ai_replace_selection()}
					</button>
				{/if}
				{#if contextMode === 'document'}
					<button
						class="ai-panel__action-btn ai-panel__action-btn--primary"
						onclick={replaceDocument}
						type="button"
						disabled={!hasInsertableContent}
					>
						{m.ai_replace_document()}
					</button>
				{/if}
			{/if}
			{#if panelState === 'error' || panelState === 'partial' || (panelState === 'done' && !hasInsertableContent)}
				<button
					class="ai-panel__action-btn ai-panel__action-btn--ghost"
					onclick={() => {
						errorMessage = '';
						preview = '';
						panelState = 'idle';
						submit();
					}}
					type="button"
				>
					{m.ai_try_again()}
				</button>
			{/if}
			<button
				class="ai-panel__action-btn ai-panel__action-btn--ghost"
				onclick={discard}
				type="button"
			>
				{m.ai_discard()}
			</button>
		</div>
	{/if}
</div>

<style>
	.ai-panel {
		position: fixed;
		bottom: 0;
		left: 0;
		right: 0;
		z-index: 100;

		display: flex;
		flex-direction: column;
		gap: var(--space-2, 8px);

		background: var(--color-surface, #fff);
		border-top: 1px solid var(--color-border, rgba(0, 0, 0, 0.1));
		backdrop-filter: blur(12px);
		-webkit-backdrop-filter: blur(12px);
		padding: var(--space-3, 12px) var(--space-4, 16px);
		padding-bottom: calc(var(--space-3, 12px) + env(safe-area-inset-bottom));

		transform: translateY(100%);
		transition: transform 0.25s cubic-bezier(0.4, 0, 0.2, 1);
		will-change: transform;

		/* Limit preview height with scroll */
		max-height: 60dvh;
		overflow-y: auto;
	}

	.ai-panel--open {
		transform: translateY(0);
	}

	/* Resize handle (vertikal). Klickbarer Bereich ist 44 px hoch zur
	   Touch-Bedienbarkeit; sichtbar ist nur der 4-px-Balken. */
	.ai-panel__drag-handle {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 80px;
		height: 24px;
		margin: -8px auto 0;
		padding: 10px 0;
		border: none;
		background: transparent;
		cursor: ns-resize;
		touch-action: none;
		flex-shrink: 0;
		-webkit-user-select: none;
		user-select: none;
	}

	.ai-panel__drag-handle__bar {
		display: block;
		width: 36px;
		height: 4px;
		border-radius: 2px;
		background: var(--color-border, rgba(0, 0, 0, 0.18));
		transition:
			background 0.12s,
			transform 0.12s;
	}

	.ai-panel__drag-handle:hover .ai-panel__drag-handle__bar,
	.ai-panel__drag-handle:focus-visible .ai-panel__drag-handle__bar {
		background: var(--color-accent, #6366f1);
		transform: scaleX(1.2);
	}

	/* Sichtbarer Fokusring für Keyboard-User (das div hat keinen
	   Browser-Default wie button). */
	.ai-panel__drag-handle:focus-visible {
		outline: 2px solid var(--color-accent, #6366f1);
		outline-offset: 4px;
		border-radius: 4px;
	}

	.ai-panel__drag-handle:focus:not(:focus-visible) {
		outline: none;
	}

	.ai-panel--resizing .ai-panel__drag-handle__bar {
		background: var(--color-accent, #6366f1);
	}

	.ai-panel--resizing {
		transition: none;
		user-select: none;
		-webkit-user-select: none;
	}

	/* Close button */
	.ai-panel__close {
		position: absolute;
		top: var(--space-3, 12px);
		right: var(--space-3, 12px);
		display: flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		min-width: 44px;
		min-height: 44px;
		padding: 10px;
		margin: -10px;
		border: none;
		background: transparent;
		color: var(--color-text-muted, #888);
		cursor: pointer;
		border-radius: var(--radius-sm, 4px);
		transition:
			color 0.15s,
			background 0.15s;
	}

	.ai-panel__close:hover {
		color: var(--color-text, #111);
		background: var(--color-hover, rgba(0, 0, 0, 0.06));
	}

	/* Header */
	.ai-panel__header {
		display: flex;
		align-items: center;
		gap: var(--space-2, 8px);
		padding-right: 40px; /* room for close button */
	}

	.ai-panel__icon {
		color: var(--color-accent, #6366f1);
		flex-shrink: 0;
	}

	.ai-panel__title {
		font-size: 0.8125rem;
		font-weight: 600;
		color: var(--color-text-muted, #555);
		letter-spacing: 0.02em;
		text-transform: uppercase;
	}

	/* Preview area */
	.ai-panel__preview {
		min-height: 40px;
		overflow-y: auto;
		max-height: calc(60dvh - 160px);
	}

	/* Gerenderte Markdown-Vorschau (Headings, Listen, Codeblöcke …) */
	.ai-panel__rendered {
		font-size: 0.9375rem;
		line-height: 1.55;
		color: var(--color-text, #111);
		word-break: break-word;
	}

	.ai-panel__rendered :global(h1),
	.ai-panel__rendered :global(h2),
	.ai-panel__rendered :global(h3),
	.ai-panel__rendered :global(h4),
	.ai-panel__rendered :global(h5),
	.ai-panel__rendered :global(h6) {
		margin: 0.8em 0 0.3em;
		font-weight: 600;
		line-height: 1.25;
	}

	.ai-panel__rendered :global(h1) {
		font-size: 1.25rem;
	}
	.ai-panel__rendered :global(h2) {
		font-size: 1.125rem;
	}
	.ai-panel__rendered :global(h3) {
		font-size: 1rem;
	}

	.ai-panel__rendered :global(p) {
		margin: 0.5em 0;
	}

	.ai-panel__rendered :global(ul),
	.ai-panel__rendered :global(ol) {
		margin: 0.5em 0;
		padding-left: 1.5em;
	}

	.ai-panel__rendered :global(li) {
		margin: 0.15em 0;
	}

	.ai-panel__rendered :global(code) {
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.85em;
		background: var(--color-surface-raised, rgba(0, 0, 0, 0.05));
		padding: 0.1em 0.35em;
		border-radius: var(--radius-sm, 4px);
	}

	.ai-panel__rendered :global(pre) {
		margin: 0.6em 0;
		padding: 0.7em 0.9em;
		background: var(--color-surface-raised, rgba(0, 0, 0, 0.04));
		border-radius: var(--radius-md, 6px);
		overflow-x: auto;
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.85em;
		line-height: 1.5;
	}

	.ai-panel__rendered :global(pre code) {
		background: transparent;
		padding: 0;
		font-size: inherit;
	}

	.ai-panel__rendered :global(blockquote) {
		margin: 0.5em 0;
		padding-left: 0.9em;
		border-left: 3px solid var(--color-border, rgba(0, 0, 0, 0.15));
		color: var(--color-text-muted, #555);
	}

	.ai-panel__rendered :global(hr) {
		margin: 1em 0;
		border: 0;
		border-top: 1px solid var(--color-border, rgba(0, 0, 0, 0.12));
	}

	.ai-panel__rendered :global(a) {
		color: var(--color-accent, #6366f1);
		text-decoration: underline;
	}

	.ai-panel__rendered :global(table) {
		width: 100%;
		border-collapse: collapse;
		margin: 0.6em 0;
		font-size: 0.875rem;
	}

	.ai-panel__rendered :global(th),
	.ai-panel__rendered :global(td) {
		border: 1px solid var(--color-border, rgba(0, 0, 0, 0.12));
		padding: 0.35em 0.6em;
		text-align: left;
	}

	.ai-panel__rendered :global(th) {
		background: var(--color-surface-raised, rgba(0, 0, 0, 0.04));
		font-weight: 600;
	}

	/* Empty-result-Hint: Modell hat ein `done` ohne Inhalt geliefert. */
	.ai-panel__empty-result {
		display: flex;
		align-items: center;
		gap: var(--space-2, 8px);
		padding: var(--space-2, 8px) var(--space-3, 12px);
		background: var(--color-warning-bg, #fef3c7);
		color: var(--color-warning-text, #78350f);
		border-radius: var(--radius-sm, 6px);
		font-size: 0.875rem;
		line-height: 1.4;
	}

	/* Truncated-Hinweis */
	.ai-panel__truncated {
		display: flex;
		align-items: center;
		gap: var(--space-2, 8px);
		margin-top: var(--space-2, 8px);
		padding: 6px 10px;
		background: var(--color-warning-bg, #fef3c7);
		color: var(--color-warning-text, #78350f);
		border-radius: var(--radius-sm, 6px);
		font-size: 0.8125rem;
		line-height: 1.35;
	}

	/* Thinking animation */
	.ai-panel__thinking {
		display: flex;
		align-items: center;
		gap: 5px;
		padding: var(--space-2, 8px) 0;
	}

	.dot {
		display: inline-block;
		width: 7px;
		height: 7px;
		border-radius: 50%;
		background: var(--color-accent, #6366f1);
		animation: pulse-dot 1.2s ease-in-out infinite;
	}

	.dot:nth-child(2) {
		animation-delay: 0.2s;
	}
	.dot:nth-child(3) {
		animation-delay: 0.4s;
	}

	@keyframes pulse-dot {
		0%,
		80%,
		100% {
			opacity: 0.3;
			transform: scale(0.85);
		}
		40% {
			opacity: 1;
			transform: scale(1);
		}
	}

	/* Finalizing indicator – zeigt "Formatieren..." zwischen letztem Delta und Done */
	.ai-panel__finalizing {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-top: var(--space-2, 8px);
		padding: 6px 0;
		font-size: 0.8125rem;
		color: var(--color-text-muted, #666);
	}

	.ai-panel__finalizing-spinner {
		width: 12px;
		height: 12px;
		border: 1.5px solid var(--color-border, rgba(0, 0, 0, 0.15));
		border-top-color: var(--color-accent, #6366f1);
		border-radius: 50%;
		animation: ai-finalizing-spin 0.7s linear infinite;
	}

	@keyframes ai-finalizing-spin {
		to {
			transform: rotate(360deg);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.ai-panel__finalizing-spinner {
			animation: none;
			opacity: 0.5;
		}
	}

	/* Error */
	.ai-panel__error {
		display: flex;
		align-items: center;
		gap: var(--space-2, 8px);
		padding: var(--space-2, 8px) var(--space-3, 12px);
		background: var(--color-error-bg, #fef2f2);
		color: var(--color-error, #dc2626);
		border-radius: var(--radius-sm, 6px);
		font-size: 0.875rem;
	}

	.ai-panel__error-link {
		display: inline;
		margin-left: var(--space-2, 6px);
		color: var(--color-error, #dc2626);
		text-decoration: underline;
		font-weight: var(--font-weight-medium, 500);

		&:hover {
			opacity: 0.8;
		}
	}

	/* Input row */
	.ai-panel__input-row {
		display: flex;
		align-items: flex-end;
		gap: var(--space-2, 8px);
	}

	/* Wenn der User die Panel-Höhe explizit über das Resize-Handle gesetzt
	   hat, ist das Panel ggf. größer als der Inhalt. Das Eingabefeld soll
	   in diesem Fall nicht im oberen Drittel kleben — wir schieben es per
	   margin-top:auto ans untere Ende der Flex-Column. Default-Verhalten
	   (Panel = Content-Höhe) bleibt davon unberührt. */
	.ai-panel--has-explicit-height .ai-panel__input-row {
		margin-top: auto;
	}

	.ai-panel__textarea-wrap {
		position: relative;
		flex: 1;
	}

	.ai-panel__textarea {
		width: 100%;
		resize: none;
		border: 1px solid var(--color-border, rgba(0, 0, 0, 0.15));
		border-radius: var(--radius-md, 8px);
		padding: var(--space-2, 8px) var(--space-3, 12px);
		padding-bottom: calc(var(--space-2, 8px) + 18px);
		font-family: inherit;
		font-size: 0.9375rem;
		line-height: 1.5;
		color: var(--color-text, #111);
		background: var(--color-surface-raised, #fafafa);
		outline: none;
		transition:
			border-color 0.15s,
			box-shadow 0.15s;
		box-sizing: border-box;
	}

	.ai-panel__textarea:focus {
		border-color: var(--color-accent, #6366f1);
		box-shadow: 0 0 0 3px var(--color-accent-alpha, rgba(99, 102, 241, 0.15));
	}

	.ai-panel__textarea:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}

	.ai-panel__char-count {
		position: absolute;
		bottom: var(--space-1, 4px);
		right: var(--space-2, 8px);
		font-size: 0.6875rem;
		color: var(--color-text-subtle, #aaa);
		pointer-events: none;
		user-select: none;
	}

	/* Send / Cancel buttons */
	.ai-panel__btn {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: var(--space-1, 4px);
		flex-shrink: 0;
		border: none;
		border-radius: var(--radius-md, 8px);
		cursor: pointer;
		font-size: 0.8125rem;
		font-weight: 500;
		transition:
			background 0.15s,
			color 0.15s,
			opacity 0.15s;
		min-width: 44px;
		min-height: 44px;
	}

	.ai-panel__btn--send {
		width: 44px;
		height: 44px;
		background: var(--color-accent, #6366f1);
		color: #fff;
	}

	.ai-panel__btn--send:hover:not(:disabled) {
		background: var(--color-accent-hover, #4f46e5);
	}

	.ai-panel__btn--send:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}

	.ai-panel__btn--cancel {
		height: 44px;
		padding: 0 var(--space-3, 12px);
		background: var(--color-error-bg, #fef2f2);
		color: var(--color-error, #dc2626);
	}

	.ai-panel__btn--cancel:hover {
		background: #fde8e8;
	}

	/* Action buttons (insert / replace / discard) */
	.ai-panel__actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2, 8px);
	}

	.ai-panel__hint {
		flex-basis: 100%;
		padding: var(--space-2, 8px) var(--space-3, 12px);
		border-radius: var(--radius-md, 8px);
		background: var(--color-warning-bg, #fef3c7);
		color: var(--color-warning-text, #78350f);
		font-size: 0.8125rem;
		line-height: 1.35;
	}

	.ai-panel__action-btn {
		flex: 1;
		min-width: 120px;
		min-height: 44px;
		padding: var(--space-2, 8px) var(--space-3, 12px);
		border-radius: var(--radius-md, 8px);
		font-size: 0.875rem;
		font-weight: 500;
		cursor: pointer;
		border: 1px solid transparent;
		transition:
			background 0.15s,
			color 0.15s,
			opacity 0.15s,
			border-color 0.15s;
	}

	.ai-panel__action-btn--primary {
		background: var(--color-accent, #6366f1);
		color: #fff;
	}

	.ai-panel__action-btn--primary:hover:not(:disabled) {
		background: var(--color-accent-hover, #4f46e5);
	}

	.ai-panel__action-btn--primary:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}

	.ai-panel__action-btn--ghost {
		background: transparent;
		color: var(--color-text-muted, #555);
		border-color: var(--color-border, rgba(0, 0, 0, 0.15));
	}

	.ai-panel__action-btn--ghost:hover {
		background: var(--color-hover, rgba(0, 0, 0, 0.05));
		color: var(--color-text, #111);
	}

	/* Mobile adjustments */
	@media (max-width: 479px) {
		.ai-panel {
			padding-left: var(--space-3, 12px);
			padding-right: var(--space-3, 12px);
		}

		.ai-panel__action-btn {
			min-width: 100px;
		}
	}

	/* Context mode chips (in header) */
	.ai-panel__context-chips {
		display: flex;
		align-items: center;
		gap: 4px;
		margin-left: auto;
		flex-shrink: 0;
	}

	.ai-panel__chip {
		padding: 3px 10px;
		border-radius: 999px;
		border: 1px solid var(--color-border, rgba(0, 0, 0, 0.15));
		background: transparent;
		color: var(--color-text-muted, #777);
		font-size: 0.75rem;
		font-weight: 500;
		cursor: pointer;
		line-height: 1.4;
		min-height: 26px;
		transition:
			background 0.12s,
			color 0.12s,
			border-color 0.12s;
		white-space: nowrap;
	}

	.ai-panel__chip:hover {
		background: var(--color-hover, rgba(0, 0, 0, 0.05));
		color: var(--color-text, #111);
	}

	.ai-panel__chip--active {
		background: var(--color-accent-alpha, rgba(99, 102, 241, 0.12));
		border-color: var(--color-accent, #6366f1);
		color: var(--color-accent, #6366f1);
	}

	/* Context preview bar */
	.ai-panel__context-preview {
		display: flex;
		align-items: baseline;
		gap: 6px;
		padding: 6px 10px;
		background: var(--color-surface-raised, #f5f5f5);
		border-radius: var(--radius-sm, 6px);
		border-left: 3px solid var(--color-accent, #6366f1);
		font-size: 0.8125rem;
		line-height: 1.4;
		overflow: hidden;
	}

	.ai-panel__context-preview__label {
		flex-shrink: 0;
		font-weight: 600;
		color: var(--color-accent, #6366f1);
		font-size: 0.75rem;
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}

	.ai-panel__context-preview__text {
		color: var(--color-text-muted, #666);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-style: italic;
	}

	.ai-panel__context-hint {
		font-size: 0.8125rem;
		color: var(--color-text-subtle, #aaa);
		padding: 4px 2px;
	}

	/* Quick prompt chips */
	.ai-panel__quick-prompts {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.ai-panel__quick-chip {
		padding: 4px 12px;
		border-radius: 999px;
		border: 1px solid var(--color-border, rgba(0, 0, 0, 0.12));
		background: transparent;
		color: var(--color-text-muted, #666);
		font-size: 0.8125rem;
		cursor: pointer;
		min-height: 30px;
		transition:
			background 0.12s,
			color 0.12s,
			border-color 0.12s;
		white-space: nowrap;
	}

	.ai-panel__quick-chip:hover {
		background: var(--color-accent-alpha, rgba(99, 102, 241, 0.08));
		border-color: var(--color-accent, #6366f1);
		color: var(--color-accent, #6366f1);
	}

	/* ── Desktop: right side panel instead of bottom sheet ──────────────────── */
	@media (min-width: 1024px) {
		.ai-panel {
			bottom: 0;
			left: auto;
			right: 0;
			top: 0;
			width: 360px;
			max-height: none;
			border-radius: 0;
			border: none;
			border-left: 1px solid var(--color-border, rgba(0, 0, 0, 0.12));
			box-shadow: -4px 0 16px rgba(0, 0, 0, 0.06);
			/* Slide in from right instead of up */
			transform: translateX(100%);
			/* Remove bottom safe-area padding — full-height panel, not bottom sheet */
			padding-bottom: var(--space-3, 12px);
			overflow-y: hidden;
		}

		.ai-panel--open {
			transform: translateX(0);
		}

		/* Hide the bottom-sheet vertical drag handle — no height resize on desktop */
		.ai-panel__drag-handle {
			display: none;
		}

		/* Preview expands to fill remaining height; scrolls internally */
		.ai-panel__preview {
			flex: 1;
			max-height: none;
			overflow-y: auto;
		}

		/* Push input row to the bottom when preview fills space */
		.ai-panel__input-row {
			flex-shrink: 0;
		}
	}
</style>
