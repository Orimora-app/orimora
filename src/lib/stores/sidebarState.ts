/**
 * Persisted sidebar layout — which sections and tree nodes are open, and
 * whether the sidebar itself is shown. Kept per device in localStorage (like
 * the panel widths), because it is layout state rather than an account setting.
 * Pure helpers; the components own the reactive state.
 */

export const SIDEBAR_STATE_STORAGE_KEY = 'sidebar-state';

/** Upper bound per ID list so the stored value stays small. */
export const MAX_EXPANDED_IDS = 200;

export interface SidebarState {
	/** Desktop sidebar shown (false = collapsed away). */
	open: boolean;
	tagsExpanded: boolean;
	starsExpanded: boolean;
	pinsExpanded: boolean;
	expandedCollections: string[];
	expandedDocs: string[];
}

type SidebarStorage = Pick<Storage, 'getItem' | 'setItem'>;

export function defaultSidebarState(): SidebarState {
	return {
		open: true,
		tagsExpanded: true,
		starsExpanded: true,
		pinsExpanded: true,
		expandedCollections: [],
		expandedDocs: [],
	};
}

function readFlag(value: unknown, fallback: boolean): boolean {
	return typeof value === 'boolean' ? value : fallback;
}

/** Keeps the most recently added IDs when the list exceeds the bound. */
function readIds(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const ids = value.filter((id): id is string => typeof id === 'string' && id.length > 0);
	return [...new Set(ids)].slice(-MAX_EXPANDED_IDS);
}

/** Parse a stored value; anything missing or malformed falls back to the default. */
export function parseSidebarState(stored: string | null): SidebarState {
	const defaults = defaultSidebarState();
	if (!stored) return defaults;
	let raw: unknown;
	try {
		raw = JSON.parse(stored);
	} catch {
		// Corrupt value — start from the defaults.
		return defaults;
	}
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaults;
	const record = raw as Record<string, unknown>;
	return {
		open: readFlag(record.open, defaults.open),
		tagsExpanded: readFlag(record.tagsExpanded, defaults.tagsExpanded),
		starsExpanded: readFlag(record.starsExpanded, defaults.starsExpanded),
		pinsExpanded: readFlag(record.pinsExpanded, defaults.pinsExpanded),
		expandedCollections: readIds(record.expandedCollections),
		expandedDocs: readIds(record.expandedDocs),
	};
}

export function readSidebarState(storage: SidebarStorage): SidebarState {
	try {
		return parseSidebarState(storage.getItem(SIDEBAR_STATE_STORAGE_KEY));
	} catch {
		// Storage disabled (private mode) — behave as if nothing was stored.
		return defaultSidebarState();
	}
}

/**
 * Merge `patch` into the stored state. Two components write here (the app
 * shell owns `open`, the sidebar the rest), so each writes only its own keys.
 */
export function patchSidebarState(storage: SidebarStorage, patch: Partial<SidebarState>): void {
	const next = { ...readSidebarState(storage), ...patch };
	next.expandedCollections = readIds(next.expandedCollections);
	next.expandedDocs = readIds(next.expandedDocs);
	try {
		storage.setItem(SIDEBAR_STATE_STORAGE_KEY, JSON.stringify(next));
	} catch {
		// Storage disabled or over quota — the layout simply is not remembered.
	}
}
