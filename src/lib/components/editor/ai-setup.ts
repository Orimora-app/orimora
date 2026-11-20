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

export interface AiSetupState {
	/** Whether the team has at least one text provider (keyless local ones count). */
	configured: boolean;
	/** Whether this user may add a provider; decides what the notice offers. */
	canManage: boolean;
}

/** Assumed when the lookup itself fails: a broken lookup must not lock the feature. */
const AI_SETUP_UNKNOWN: AiSetupState = { configured: true, canManage: true };

/**
 * Whether AI is set up for the team and whether this user could set it up.
 * On a failed or unexpected lookup the feature stays usable and the request
 * then reports the real state.
 */
export async function loadAiSetupState(fetchFn: typeof fetch = fetch): Promise<AiSetupState> {
	try {
		const res = await fetchFn('/api/ai.configs', { headers: { Accept: 'application/json' } });
		if (!res.ok) return AI_SETUP_UNKNOWN;
		const body = (await res.json()) as { configured?: unknown; canManage?: unknown };
		if (typeof body.configured !== 'boolean') return AI_SETUP_UNKNOWN;
		return { configured: body.configured, canManage: body.canManage !== false };
	} catch {
		return AI_SETUP_UNKNOWN;
	}
}

/** Builds the (initially hidden) setup notice shown in place of the prompt UI. */
export function createAiSetupNotice(): HTMLDivElement {
	const notice = el('div', 'ai-inline-popup__empty');
	const title = el('strong', undefined, m.ai_setup_title());
	const desc = el('span', 'ai-inline-popup__empty-desc', m.ai_setup_desc());
	desc.dataset['role'] = 'desc';
	const action = el('a', 'ai-inline-popup__empty-action', m.ai_setup_action());
	action.href = AI_SETTINGS_URL;
	action.dataset['role'] = 'action';
	notice.append(title, desc, action);
	return notice;
}

/**
 * Shows the notice and hides the controls that cannot work without a provider.
 * A user who may not add a provider is told to ask an admin instead of being
 * sent to a settings page they cannot use.
 */
export function showAiSetupNotice(
	notice: HTMLElement,
	controls: HTMLElement[],
	canManage = true
): void {
	const desc = notice.querySelector<HTMLElement>('[data-role="desc"]');
	const action = notice.querySelector<HTMLElement>('[data-role="action"]');
	if (desc) desc.textContent = canManage ? m.ai_setup_desc() : m.ai_setup_desc_member();
	if (action) action.hidden = !canManage;
	notice.dataset['visible'] = 'true';
	for (const control of controls) control.hidden = true;
}
