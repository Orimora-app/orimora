/**
 * Reactive revision-diff state (Svelte 5 runes).
 *
 * Holds the selection (which revisions, highlight on/off) and the fetched diff
 * result, plus the load/retry/reset glue. The page owns the editor remount and
 * binds `selection` to the revision list; this class owns everything else.
 * Pure parsing/activation logic lives in `./revision-diff`.
 */
import * as m from '$lib/paraglide/messages.js';
import {
	isDiffActive,
	parseRevisionDiffResponse,
	type RevisionDiffFromTo,
	type RevisionDiffSelection,
	type RevisionInlinePart,
} from './revision-diff';

/** A cancellation token threaded through an async load so a superseded fetch
 * cannot write stale state. */
export interface DiffLoadSignal {
	cancelled: boolean;
}

export class RevisionDiffState {
	selection = $state<RevisionDiffSelection>({
		highlightChanges: false,
		selectedRevisionId: null,
		headRevisionId: null,
	});

	parts = $state<RevisionInlinePart[]>([]);
	markdownPair = $state<{ from: string; to: string } | null>(null);
	loading = $state(false);
	error = $state<string | null>(null);
	fromTo = $state<RevisionDiffFromTo | null>(null);
	/** Bump to force a re-fetch (the page's load effect reads this). */
	retryKey = $state(0);

	/** Whether a renderable diff is requested (drives the page's editor remount). */
	get active(): boolean {
		return isDiffActive(this.selection);
	}

	/** Clear the fetched result without touching the selection. */
	clearResult(): void {
		this.parts = [];
		this.markdownPair = null;
		this.loading = false;
		this.error = null;
		this.fromTo = null;
	}

	/** Full reset — selection and result (e.g. on document switch / restore). */
	reset(): void {
		this.selection = {
			highlightChanges: false,
			selectedRevisionId: null,
			headRevisionId: null,
		};
		this.clearResult();
		this.retryKey = 0;
	}

	/** Exit the diff view (keep the chosen head): used by the in-diff restore. */
	close(): void {
		this.selection.highlightChanges = false;
		this.selection.selectedRevisionId = null;
		this.clearResult();
	}

	retry(): void {
		this.retryKey++;
	}

	/**
	 * Fetch the diff for the current selection. Guarded by `signal` so a stale
	 * response (superseded selection / unmount) cannot overwrite newer state.
	 */
	async load(documentId: string, signal: DiffLoadSignal): Promise<void> {
		const { selectedRevisionId, headRevisionId } = this.selection;
		if (!selectedRevisionId || !headRevisionId) return;

		this.loading = true;
		this.error = null;
		try {
			const params = new URLSearchParams({
				documentId,
				fromId: selectedRevisionId,
				toId: headRevisionId,
				view: 'inline',
			});
			const res = await fetch(`/api/documents.revisionDiff?${params}`);
			const json = await res.json();
			if (signal.cancelled) return;
			const result = parseRevisionDiffResponse(res.ok, res.status, json);
			this.parts = result.parts;
			this.fromTo = result.fromTo;
			this.markdownPair = result.markdownPair;
		} catch (e) {
			if (!signal.cancelled) {
				this.error = e instanceof Error ? e.message : m.doc_diff_loading();
				this.parts = [];
				this.markdownPair = null;
				this.fromTo = null;
			}
		} finally {
			if (!signal.cancelled) this.loading = false;
		}
	}
}
