/**
 * "AI is not set up yet" handling for the inline AI popups (slash command and
 * selection bubble).
 *
 * The AI entry points are always visible in the editor, so a team without a
 * configured provider must get a pointer to the settings instead of a failed
 * request. The popups ask once on open and switch into a setup notice; the
 * typed error from `streamAiChat` covers the case where the lookup was
 * unavailable or the last provider was removed in the meantime.
 */

import { el } from './inline-popup-dom';
import * as m from '$lib/paraglide/messages.js';

const AI_SETTINGS_URL = '/settings/ai';

/**
 * Whether the team has at least one text provider. Mirrors the server, which
 * runs a request against any existing config (keyless local providers count).
 *
 * Answers `true` when the lookup itself fails: a broken lookup must not lock
 * the feature, and the request then reports the real state.
 */
export async function teamHasAiProvider(fetchFn: typeof fetch = fetch): Promise<boolean> {
	try {
		const res = await fetchFn('/api/ai.configs', { headers: { Accept: 'application/json' } });
		if (!res.ok) return true;
		const body = (await res.json()) as { configs?: unknown[] };
		return !Array.isArray(body.configs) || body.configs.length > 0;
	} catch {
		return true;
	}
}

/** Builds the (initially hidden) setup notice shown in place of the prompt UI. */
export function createAiSetupNotice(): HTMLDivElement {
	const notice = el('div', 'ai-inline-popup__empty');
	const title = el('strong', undefined, m.ai_setup_title());
	const desc = el('span', 'ai-inline-popup__empty-desc', m.ai_setup_desc());
	const action = el('a', 'ai-inline-popup__empty-action', m.ai_setup_action());
	action.href = AI_SETTINGS_URL;
	notice.append(title, desc, action);
	return notice;
}

/** Shows the notice and hides the controls that cannot work without a provider. */
export function showAiSetupNotice(notice: HTMLElement, controls: HTMLElement[]): void {
	notice.dataset['visible'] = 'true';
	for (const control of controls) control.hidden = true;
}
