<script lang="ts">
	import { enhance } from '$app/forms';
	import type { PageData, ActionData } from './$types';
	import * as m from '#lib/paraglide/messages.js';

	let { data, form }: { data: PageData; form: ActionData } = $props();
</script>

<svelte:head>
	<title>{m.settings_maintenance_title()}</title>
</svelte:head>

<div class="maintenance-settings">
	<h1 class="page-title">{m.settings_maintenance_title()}</h1>
	<p class="lead">{m.settings_maintenance_lead()}</p>
	<p class="lead">
		<a class="overview-link" href="/maintenance">{m.settings_maintenance_overview_link()}</a>
	</p>

	<section class="card">
		<h2 class="card-title">{m.settings_maintenance_horizon_title()}</h2>
		<p class="card-description">{m.settings_maintenance_horizon_desc()}</p>
		<form
			method="POST"
			action="?/updateHorizon"
			use:enhance={() =>
				async ({ update }) => {
					await update({ reset: false });
				}}
			class="form-stack"
		>
			<div class="field">
				<label for="maintenance-horizon" class="field-label">
					{m.settings_maintenance_horizon_label()}
				</label>
				<input
					id="maintenance-horizon"
					name="horizonDays"
					type="number"
					inputmode="numeric"
					class="field-input"
					value={data.horizonDays}
					min={data.horizonBounds.min}
					max={data.horizonBounds.max}
					step="1"
					required
					aria-describedby="maintenance-horizon-hint"
				/>
				<span id="maintenance-horizon-hint" class="field-hint">
					{m.settings_maintenance_horizon_hint({
						min: String(data.horizonBounds.min),
						max: String(data.horizonBounds.max),
					})}
				</span>
			</div>
			{#if form?.horizonError === 'forbidden'}
				<p class="form-msg form-msg--error" role="alert">
					{m.settings_maintenance_forbidden()}
				</p>
			{:else if form?.horizonError}
				<p class="form-msg form-msg--error" role="alert">
					{m.settings_maintenance_horizon_invalid({
						min: String(data.horizonBounds.min),
						max: String(data.horizonBounds.max),
					})}
				</p>
			{/if}
			{#if form?.horizonSuccess}
				<p class="form-msg form-msg--success" role="status">
					{m.settings_maintenance_saved()}
				</p>
			{/if}
			<div>
				<button type="submit" class="btn-primary">{m.save()}</button>
			</div>
		</form>
	</section>
</div>

<style>
	.page-title {
		margin: 0 0 var(--space-2);
		font-size: var(--text-xl);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		line-height: var(--line-height-tight);
	}

	.lead {
		margin: 0 0 var(--space-6);
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}

	.overview-link {
		display: inline-flex;
		align-items: center;
		min-block-size: var(--touch-target);
		font-weight: var(--font-weight-medium);
		color: var(--color-accent);
		text-decoration: none;
	}

	.overview-link:hover {
		text-decoration: underline;
	}

	.overview-link:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	.card {
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		padding: var(--space-6) var(--space-8);
	}

	.card-title {
		margin: 0 0 var(--space-2);
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		line-height: var(--line-height-tight);
	}

	.card-description {
		margin: 0 0 var(--space-4);
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}

	.form-stack,
	.field {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.form-stack {
		gap: var(--space-4);
	}

	.field-label {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text);
	}

	.field-input {
		box-sizing: border-box;
		min-block-size: var(--touch-target);
		max-inline-size: calc(var(--space-16) * 2);
		padding: 0 var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg);
		color: var(--color-text);
		font-size: var(--text-sm);
	}

	.field-input:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	.field-hint {
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}

	.btn-primary {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-block-size: var(--touch-target);
		padding: var(--space-2) var(--space-5);
		border: none;
		border-radius: var(--radius-md);
		background: var(--color-accent);
		color: var(--color-text-inverse);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		cursor: pointer;
	}

	.btn-primary:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	.form-msg {
		margin: 0;
		font-size: var(--text-sm);
	}

	.form-msg--success {
		color: var(--color-success);
	}

	.form-msg--error {
		color: var(--color-danger);
	}

	@media (max-width: 480px) {
		.card {
			padding: var(--space-4);
		}
	}
</style>
