<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { enhance } from '$app/forms';
	import { refreshAll } from '$app/navigation';
	import type { ActionData } from './$types';

	interface Props {
		form: ActionData;
	}

	let { form }: Props = $props();

	let step = $state(1);
	let teamName = $state(((form as Record<string, unknown> | null)?.teamName as string) ?? '');
	let collectionName = $state(
		((form as Record<string, unknown> | null)?.collectionName as string) ?? ''
	);
	let emails = $state('');
	let isSubmitting = $state(false);

	let isTeamDisabled = $derived(isSubmitting || teamName.trim().length < 2);
	let isCollectionDisabled = $derived(isSubmitting || collectionName.trim().length < 1);
	let slugPreview = $derived(
		teamName.trim()
			? teamName
					.trim()
					.toLowerCase()
					.replace(/[^a-z0-9]+/g, '-')
					.replace(/^-|-$/g, '')
			: ''
	);

	$effect(() => {
		if (form?.step === 'team' && form?.success) {
			step = 2;
			isSubmitting = false;
		} else if (form?.step === 'collection' && form?.success) {
			step = 3;
			isSubmitting = false;
		} else if (form?.error) {
			isSubmitting = false;
		}
	});
</script>

<svelte:head>
	<title>{m.onboarding_title()}</title>
</svelte:head>

<div class="onboarding-page">
	<div class="onboarding-card">
		<div
			class="step-indicator"
			aria-label={m.onboarding_step_aria({ current: String(step), total: '3' })}
		>
			{#each [1, 2, 3] as s}
				<span
					class="step"
					class:active={s === step}
					class:done={s < step}
					aria-current={s === step ? 'step' : undefined}
				>
					{s}
				</span>
			{/each}
		</div>

		{#if step === 1}
			<h1>{m.onboarding_heading()}</h1>
			<p class="subtitle">{m.onboarding_subtitle()}</p>

			<form
				method="POST"
				action="?/createTeam"
				use:enhance={() => {
					isSubmitting = true;
					return async ({ result, update }) => {
						await update();
						if (result.type === 'success') await refreshAll();
					};
				}}
			>
				<div class="field">
					<label for="teamName">{m.onboarding_workspace_name()}</label>
					<input
						id="teamName"
						type="text"
						name="teamName"
						bind:value={teamName}
						placeholder={m.onboarding_name_placeholder()}
						autocomplete="organization"
						required
						minlength="2"
						maxlength="50"
						aria-invalid={form?.step === 'team' && form?.error ? 'true' : undefined}
						aria-describedby={form?.step === 'team' && form?.error
							? 'teamName-error'
							: 'teamName-hint'}
					/>
					{#if form?.step === 'team' && form?.error}
						<span id="teamName-error" class="field-error" role="alert">
							{form.error}
						</span>
					{:else}
						<span id="teamName-hint" class="field-hint">
							{slugPreview
								? m.onboarding_url_preview({ slug: slugPreview })
								: m.onboarding_name_hint()}
						</span>
					{/if}
				</div>

				<button type="submit" class="btn-primary" disabled={isTeamDisabled}>
					{isSubmitting ? m.onboarding_creating() : m.onboarding_next()}
				</button>
			</form>
		{:else if step === 2}
			<h1>{m.onboarding_collection_heading()}</h1>
			<p class="subtitle">{m.onboarding_collection_subtitle()}</p>

			<form
				method="POST"
				action="?/createCollection"
				use:enhance={() => {
					isSubmitting = true;
					return async ({ update }) => {
						await update();
					};
				}}
			>
				<div class="field">
					<label for="collectionName">{m.onboarding_collection_name()}</label>
					<input
						id="collectionName"
						type="text"
						name="collectionName"
						bind:value={collectionName}
						placeholder={m.onboarding_collection_placeholder()}
						required
						minlength="1"
						maxlength="100"
						aria-invalid={form?.step === 'collection' && form?.error
							? 'true'
							: undefined}
					/>
					{#if form?.step === 'collection' && form?.error}
						<span class="field-error" role="alert">{form.error}</span>
					{/if}
				</div>

				<div class="form-actions">
					<button type="submit" class="btn-primary" disabled={isCollectionDisabled}>
						{isSubmitting ? m.onboarding_collection_creating() : m.onboarding_next()}
					</button>
				</div>
			</form>
			<form method="POST" action="?/skip" class="skip-form">
				<button type="submit" class="btn-skip">{m.onboarding_skip()}</button>
			</form>
		{:else}
			<h1>{m.onboarding_invite_heading()}</h1>
			<p class="subtitle">{m.onboarding_invite_subtitle()}</p>

			<form
				method="POST"
				action="?/inviteMembers"
				use:enhance={() => {
					isSubmitting = true;
					return async ({ update }) => {
						await update();
					};
				}}
			>
				<div class="field">
					<label for="emails">{m.onboarding_invite_emails()}</label>
					<textarea
						id="emails"
						name="emails"
						bind:value={emails}
						placeholder={m.onboarding_invite_placeholder()}
						rows="3"
						maxlength="2000"></textarea>
					<span class="field-hint">{m.onboarding_invite_hint()}</span>
				</div>

				<div class="form-actions">
					<button type="submit" class="btn-primary" disabled={isSubmitting}>
						{isSubmitting ? m.onboarding_invite_sending() : m.onboarding_invite_send()}
					</button>
				</div>
			</form>
			<form method="POST" action="?/skip" class="skip-form">
				<button type="submit" class="btn-skip">{m.onboarding_skip()}</button>
			</form>
		{/if}
	</div>
</div>

<style>
	.onboarding-page {
		display: flex;
		align-items: center;
		justify-content: center;
		min-height: 100dvh;
		padding: var(--space-8);
	}

	.onboarding-card {
		width: 100%;
		max-width: 440px;
	}

	.step-indicator {
		display: flex;
		gap: var(--space-2);
		margin-bottom: var(--space-6);
	}

	.step {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		border-radius: var(--radius-full, 50%);
		background: var(--color-bg-tertiary);
		font-size: var(--text-xs);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text-secondary);
		transition:
			background var(--transition-fast),
			color var(--transition-fast);
	}

	.step.active {
		background: var(--color-accent);
		color: var(--color-on-accent, #fff);
	}

	.step.done {
		background: var(--color-success, #0f9b6a);
		color: white;
	}

	h1 {
		font-size: var(--text-2xl);
		margin-bottom: var(--space-2);
	}

	.subtitle {
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
		margin-bottom: var(--space-8);
	}

	.field {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		margin-bottom: var(--space-6);
	}

	label {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
	}

	input[type='text'],
	textarea {
		width: 100%;
		padding: var(--space-3) var(--space-4);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		background: var(--color-bg);
		color: var(--color-text);
		font-size: var(--text-base);
		font-family: inherit;
		transition: border-color var(--transition-fast);
	}

	input[type='text']:focus,
	textarea:focus {
		outline: none;
		border-color: var(--color-accent);
		box-shadow: 0 0 0 3px var(--color-accent-subtle, rgba(59, 130, 246, 0.15));
	}

	input[aria-invalid='true'] {
		border-color: var(--color-danger);
	}

	textarea {
		resize: vertical;
		min-height: 80px;
	}

	.field-error {
		font-size: var(--text-xs);
		color: var(--color-danger);
	}

	.field-hint {
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
		font-family: var(--font-mono, monospace);
	}

	.btn-primary {
		width: 100%;
		padding: var(--space-3) var(--space-4);
		background: var(--color-accent);
		color: var(--color-on-accent, #fff);
		border: none;
		border-radius: var(--radius-md);
		font-size: var(--text-base);
		font-weight: var(--font-weight-medium);
		cursor: pointer;
		min-height: var(--touch-target);
		transition:
			background var(--transition-fast),
			opacity var(--transition-fast);
	}

	.btn-primary:hover:not(:disabled) {
		background: var(--color-accent-hover, color-mix(in srgb, var(--color-accent) 80%, black));
	}

	.btn-primary:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.form-actions {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	.skip-form {
		display: contents;
	}

	.btn-skip {
		width: 100%;
		padding: var(--space-3) var(--space-4);
		background: transparent;
		color: var(--color-text-secondary);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		cursor: pointer;
		min-height: var(--touch-target);
		transition:
			background var(--transition-fast),
			color var(--transition-fast);
	}

	.btn-skip:hover {
		background: var(--color-bg-secondary);
		color: var(--color-text);
	}
</style>
