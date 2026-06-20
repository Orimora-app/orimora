/**
 * Pure, framework-free logic for the AI assistant panel.
 *
 * The reactive glue lives in `ai-assistant.svelte.ts`; everything that can be
 * tested without runes lives here (state-transition decisions, guards, text
 * helpers) so it stays under unit-test coverage.
 */

export type PanelState = 'idle' | 'streaming' | 'finalizing' | 'done' | 'partial' | 'error';
export type ContextMode = 'none' | 'selection' | 'document';

/** Maximum prompt length accepted by the panel. */
export const MAX_CHARS = 4000;

/** Maximum length of the context preview shown in the UI. */
export const CONTEXT_PREVIEW_MAX = 120;

/** Whether the panel is mid-request (stream open or server finalizing). */
export function isBusyState(state: PanelState): boolean {
	return state === 'streaming' || state === 'finalizing';
}

/** Whether the current message may be submitted. */
export function canSubmitMessage(state: PanelState, message: string, maxChars: number): boolean {
	return state === 'idle' && message.trim().length > 0 && message.length <= maxChars;
}

/**
 * Panel state after `streamAiChat` resolves normally.
 * - not partial → the server finished (`done`).
 * - partial (cancelled / network end) → keep as `partial` if content exists,
 *   otherwise fall back to `idle`.
 */
export function nextStateAfterResult(partial: boolean, hasContent: boolean): PanelState {
	if (!partial) return 'done';
	return hasContent ? 'partial' : 'idle';
}

/** Panel state after a user-triggered abort: keep partial content, else idle. */
export function nextStateAfterAbort(hasContent: boolean): PanelState {
	return hasContent ? 'partial' : 'idle';
}

/**
 * Panel state after a server `error` event. A partial answer with content stays
 * insertable (`partial`); otherwise it is a hard `error`.
 */
export function nextStateAfterError(partial: boolean, hasContent: boolean): PanelState {
	return partial && hasContent ? 'partial' : 'error';
}

/** Truncates context text for the small UI preview. */
export function contextPreviewText(text: string, max = CONTEXT_PREVIEW_MAX): string {
	if (!text) return '';
	return text.length > max ? text.slice(0, max - 3) + '…' : text;
}
