<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import type { PersonalMaintenanceScore } from '#lib/server/services/maintenance-score.ts';

	interface Props {
		score: PersonalMaintenanceScore;
		/** The team and collection values; only for those who may see them. */
		overviewHref?: string | null;
	}

	let { score, overviewHref = null }: Props = $props();

	const SCORE_MAX = 100;

	const documentCount = $derived(
		score.counts.current + score.counts.overdue + score.counts.stale + score.counts.unrated
	);
	const states = $derived([
		{ key: 'current', label: m.home_kaizen_current(), count: score.counts.current },
		{ key: 'overdue', label: m.home_kaizen_overdue(), count: score.counts.overdue },
		{ key: 'stale', label: m.home_kaizen_stale(), count: score.counts.stale },
	]);
</script>

{#if documentCount > 0 || overviewHref}
	<section class="maintenance-card" aria-labelledby="maintenance-heading">
		<div class="maintenance-card__head">
			<h2 id="maintenance-heading" class="maintenance-card__title">
				{m.home_kaizen_title()}
			</h2>
			{#if score.score !== null}
				<span class="maintenance-card__score">
					{m.home_kaizen_score_label({ score: String(score.score) })}
				</span>
			{/if}
		</div>
		<p class="maintenance-card__subtitle">{m.home_kaizen_subtitle()}</p>

		{#if score.score === null}
			<p class="maintenance-card__subtitle">{m.home_kaizen_no_score()}</p>
		{:else}
			<div
				class="maintenance-card__track"
				role="progressbar"
				aria-labelledby="maintenance-heading"
				aria-valuenow={score.score}
				aria-valuemin="0"
				aria-valuemax={SCORE_MAX}
			>
				<div class="maintenance-card__fill" style:inline-size="{score.score}%"></div>
			</div>
			<dl class="maintenance-card__states">
				{#each states as state (state.key)}
					<div
						class={['maintenance-card__state', `maintenance-card__state--${state.key}`]}
					>
						<dt>
							<span class="maintenance-card__dot" aria-hidden="true"></span>
							{state.label}
						</dt>
						<dd>{state.count}</dd>
					</div>
				{/each}
			</dl>
		{/if}

		{#if score.counts.unrated > 0}
			<p class="maintenance-card__unrated">
				{m.home_kaizen_unrated({ count: String(score.counts.unrated) })}
			</p>
		{/if}

		{#if score.attention.length > 0}
			<h3 class="maintenance-card__attention-title">{m.home_kaizen_attention()}</h3>
			<ul class="maintenance-card__attention">
				{#each score.attention as doc (doc.id)}
					<li>
						<a href="/doc/{doc.id}" class="maintenance-card__link">
							<span aria-hidden="true">{doc.emoji ?? '📄'}</span>
							<span class="maintenance-card__doc-title">{doc.title}</span>
							<span
								class={[
									'maintenance-card__state',
									`maintenance-card__state--${doc.state}`,
								]}
							>
								<span class="maintenance-card__dot" aria-hidden="true"></span>
								{m.home_kaizen_attention_age({ days: String(doc.ageDays) })}
							</span>
						</a>
					</li>
				{/each}
			</ul>
		{/if}

		{#if overviewHref}
			<a href={overviewHref} class="maintenance-card__overview">
				{m.home_kaizen_overview_link()}
			</a>
		{/if}
	</section>
{/if}

<style>
	.maintenance-card {
		margin-block-end: var(--space-8);
		padding: var(--space-4) var(--space-5);
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
	}

	.maintenance-card__head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: var(--space-3);
	}

	.maintenance-card__title {
		margin: 0;
		font-size: var(--text-sm);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}

	.maintenance-card__score {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		font-variant-numeric: tabular-nums;
	}

	.maintenance-card__subtitle,
	.maintenance-card__unrated {
		margin: var(--space-1) 0 0;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}

	.maintenance-card__track {
		block-size: var(--space-2);
		margin-block-start: var(--space-3);
		border-radius: var(--radius-full);
		background: var(--color-bg-overlay);
		overflow: hidden;
	}

	.maintenance-card__fill {
		block-size: 100%;
		border-radius: var(--radius-full);
		background: var(--color-accent);
	}

	.maintenance-card__states {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: var(--space-3);
		margin: var(--space-3) 0 0;
	}

	.maintenance-card__states dt,
	.maintenance-card__link .maintenance-card__state {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}

	.maintenance-card__states dd {
		margin: 0;
		font-size: var(--text-sm);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		font-variant-numeric: tabular-nums;
	}

	.maintenance-card__dot {
		inline-size: var(--space-2);
		block-size: var(--space-2);
		flex-shrink: 0;
		border-radius: var(--radius-full);
	}

	.maintenance-card__state--current .maintenance-card__dot {
		background: var(--color-success);
	}

	.maintenance-card__state--overdue .maintenance-card__dot {
		background: var(--color-warning);
	}

	.maintenance-card__state--stale .maintenance-card__dot {
		background: var(--color-danger);
	}

	.maintenance-card__attention-title {
		margin: var(--space-4) 0 var(--space-1);
		font-size: var(--text-xs);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text-secondary);
	}

	.maintenance-card__overview {
		display: inline-flex;
		align-items: center;
		min-block-size: var(--touch-target);
		margin-block-start: var(--space-2);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-accent);
		text-decoration: none;
	}

	.maintenance-card__overview:hover {
		text-decoration: underline;
	}

	.maintenance-card__overview:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	.maintenance-card__attention {
		list-style: none;
		margin: 0;
		padding: 0;
	}

	.maintenance-card__link {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-block-size: var(--touch-target);
		color: inherit;
		text-decoration: none;
		font-size: var(--text-sm);
	}

	.maintenance-card__link:hover .maintenance-card__doc-title {
		text-decoration: underline;
	}

	.maintenance-card__link:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	.maintenance-card__doc-title {
		flex: 1;
		min-inline-size: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.maintenance-card__link .maintenance-card__state {
		flex-shrink: 0;
		white-space: nowrap;
	}
</style>
