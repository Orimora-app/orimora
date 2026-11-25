import { m } from '#lib/paraglide/messages.js';
import { formatShortcut } from '#lib/utils/platform.ts';

/**
 * Stops of the product tour. Each stop points at an element that carries
 * `data-tour="<anchor>"` in the app shell or on the home page; a stop without
 * an anchor is shown centred. `tour-steps.test.ts` fails when an anchor named
 * here no longer exists in the markup, so a redesign cannot silently leave
 * the tour pointing at nothing.
 *
 * The stops explain what sets Orimora apart. What to set up is the job of the
 * setup list on the home page.
 */
export interface TourStep {
	id: string;
	anchor: string | null;
	title: () => string;
	body: () => string;
}

export const TOUR_ANCHORS = ['sidebar', 'search', 'import', 'account'] as const;

export const TOUR_STEPS: TourStep[] = [
	{
		id: 'documents',
		anchor: 'sidebar',
		title: () => m.tour_documents_title(),
		body: () => m.tour_documents_body(),
	},
	{
		id: 'search',
		anchor: 'search',
		title: () => m.tour_search_title(),
		body: () => m.tour_search_body({ shortcut: formatShortcut('mod', 'k') }),
	},
	{
		id: 'markdown',
		anchor: 'import',
		title: () => m.tour_markdown_title(),
		body: () => m.tour_markdown_body(),
	},
	{
		id: 'ai',
		anchor: 'account',
		title: () => m.tour_ai_title(),
		body: () => m.tour_ai_body(),
	},
	{
		id: 'yours',
		anchor: null,
		title: () => m.tour_yours_title(),
		body: () => m.tour_yours_body(),
	},
];
