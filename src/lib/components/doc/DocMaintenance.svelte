<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import { rateMaintenance, type MaintenanceState } from '#lib/maintenance-state.ts';
	import { apiPostOrThrow } from '#lib/utils/api.ts';
	import { toast } from '#lib/stores/toast.svelte.ts';

	/** The maintenance view as the page load or the confirm route delivers it. */
	interface MaintenanceView {
		verifiedAt: Date | string;
		horizonDays: number;
		exempt: boolean;
		changedSinceVerified: boolean;
		lastReview: { reviewedAt: Date | string; reviewerName: string | null } | null;
		repeatedConfirmations: boolean;
	}

	const stateLabels: Record<MaintenanceState, () => string> = {
		current: m.doc_maintenance_state_current,
		overdue: m.doc_maintenance_state_overdue,
		stale: m.doc_maintenance_state_stale,
		unrated: m.doc_maintenance_state_unrated,
	};

	let {
		documentId,
		maintenance,
		canConfirm,
	}: { documentId: string; maintenance: MaintenanceView; canConfirm: boolean } = $props();

	// The state after a confirmation in this view, until the page loads again.
	let confirmed = $state.raw<{ documentId: string; view: MaintenanceView } | null>(null);
	let confirming = $state(false);

	const view = $derived(confirmed?.documentId === documentId ? confirmed.view : maintenance);
	const verifiedAt = $derived(new Date(view.verifiedAt));
	const rating = $derived(
		rateMaintenance({
			verifiedAt,
			horizonDays: view.horizonDays,
			now: new Date(),
			exempt: view.exempt,
		})
	);
	const stateLabel = $derived(stateLabels[rating.state]());
	// The verification is the latest review, unless a change of the responsible person came later.
	const verifyingReview = $derived(
		view.lastReview && new Date(view.lastReview.reviewedAt).getTime() === verifiedAt.getTime()
			? view.lastReview
			: null
	);
	const reason = $derived.by(() => {
		if (rating.ageDays === null) return m.doc_maintenance_unrated_reason();
		const when = new Intl.RelativeTimeFormat(getLocale(), { numeric: 'auto' }).format(
			-rating.ageDays,
			'day'
		);
		if (!verifyingReview) return m.doc_maintenance_verified({ when });
		return verifyingReview.reviewerName
			? m.doc_maintenance_confirmed_by({ when, name: verifyingReview.reviewerName })
			: m.doc_maintenance_confirmed({ when });
	});

	async function confirm(): Promise<void> {
		confirming = true;
		try {
			const result = await apiPostOrThrow<{ maintenance: MaintenanceView | null }>(
				'/api/documents.review.confirm',
				{ documentId }
			);
			if (result.maintenance) confirmed = { documentId, view: result.maintenance };
			toast.success(m.doc_maintenance_confirm_done());
		} catch {
			// The server's message is not translated; the reason is in its log.
			toast.error(m.doc_maintenance_confirm_failed());
		} finally {
			confirming = false;
		}
	}
</script>

<div class="doc-maintenance" role="group" aria-label={m.doc_maintenance_label()}>
	<span class={['doc-maintenance__state', `doc-maintenance__state--${rating.state}`]}>
		<span class="doc-maintenance__dot" aria-hidden="true"></span>
		{stateLabel}
	</span>
	<span>
		{reason}
		{#if rating.horizonDays !== null}
			<span class="doc-maintenance__sep" aria-hidden="true">·</span>
			{m.doc_maintenance_horizon({ days: String(rating.horizonDays) })}
		{/if}
	</span>
	{#if view.changedSinceVerified && rating.state !== 'unrated'}
		<span class="doc-maintenance__note">{m.doc_maintenance_changed_since()}</span>
	{/if}
	{#if view.repeatedConfirmations && rating.state !== 'unrated'}
		<span class="doc-maintenance__note">{m.doc_maintenance_repeated()}</span>
	{/if}
	{#if canConfirm && rating.state !== 'unrated'}
		<button
			type="button"
			class="doc-maintenance__confirm"
			title={m.doc_maintenance_confirm_title()}
			disabled={confirming}
			onclick={confirm}
		>
			{m.doc_maintenance_confirm()}
		</button>
	{/if}
</div>

<style>
	.doc-maintenance {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		column-gap: var(--space-2);
		row-gap: var(--space-1);
		margin-block-start: var(--space-1);
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
	}

	.doc-maintenance__state {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		padding-block: var(--space-1);
		padding-inline: var(--space-2);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-full);
		color: var(--color-text-secondary);
		font-weight: var(--font-weight-medium);
	}

	.doc-maintenance__dot {
		inline-size: var(--space-2);
		block-size: var(--space-2);
		border-radius: var(--radius-full);
		background: var(--color-text-tertiary);
	}

	.doc-maintenance__state--current .doc-maintenance__dot {
		background: var(--color-success);
	}

	.doc-maintenance__state--overdue .doc-maintenance__dot {
		background: var(--color-warning);
	}

	.doc-maintenance__state--stale .doc-maintenance__dot {
		background: var(--color-danger);
	}

	.doc-maintenance__sep {
		opacity: 0.6;
	}

	.doc-maintenance__note {
		color: var(--color-text-secondary);
	}

	.doc-maintenance__confirm {
		min-block-size: var(--touch-target);
		min-inline-size: var(--touch-target);
		padding-inline: var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: transparent;
		color: var(--color-text-secondary);
		font: inherit;
		font-weight: var(--font-weight-medium);
		cursor: pointer;
	}

	.doc-maintenance__confirm:hover:not(:disabled) {
		background: var(--bg-hover);
	}

	.doc-maintenance__confirm:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	.doc-maintenance__confirm:disabled {
		opacity: 0.6;
		cursor: default;
	}
</style>
