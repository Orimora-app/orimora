<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { m } from '#lib/paraglide/messages.js';
	import type { WorkspaceTemplateId } from '#lib/server/workspace-templates/types.ts';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	let submitting = $state(false);
	// Only the starting value comes from the server; after that the choice is the user's.
	let language = $state(untrack(() => data.defaultLanguage));

	/** Each language under its own name, so it is readable in any interface language. */
	const LANGUAGE_NAMES: Record<PageData['languages'][number], string> = {
		en: 'English',
		de: 'Deutsch',
	};

	const COPY: Record<WorkspaceTemplateId, { title: () => string; description: () => string }> = {
		brain: { title: m.structure_brain_title, description: m.structure_brain_desc },
		para: { title: m.structure_para_title, description: m.structure_para_desc },
		handbook: { title: m.structure_handbook_title, description: m.structure_handbook_desc },
	};
</script>

<svelte:head>
	<title>{m.structure_page_title()}</title>
</svelte:head>

<div class="structure-page">
	<h1>{m.structure_heading()}</h1>
	<p class="intro">{m.structure_intro()}</p>

	<form
		method="POST"
		use:enhance={() => {
			submitting = true;
			return async ({ update }) => {
				await update();
				submitting = false;
			};
		}}
	>
		{#if form?.error}
			<p class="error" role="alert">
				{form.error === 'none' ? m.structure_error_none() : m.structure_error_access()}
			</p>
		{/if}

		<label class="language">
			<span class="language-label">{m.structure_language_label()}</span>
			<select name="language" bind:value={language}>
				{#each data.languages as code (code)}
					<option value={code}>{LANGUAGE_NAMES[code]}</option>
				{/each}
			</select>
			<span class="language-hint">{m.structure_language_hint()}</span>
		</label>

		<ul class="options">
			{#each data.templates as template (template.id)}
				{@const copy = COPY[template.id]}
				<li>
					<label class="option">
						<input type="checkbox" name="template" value={template.id} />
						<span class="option-text">
							<span class="option-title">{copy.title()}</span>
							<span class="option-desc">{copy.description()}</span>
							<span class="option-creates">
								{m.structure_creates({
									collections: template.collections[language].join(', '),
								})}
							</span>
						</span>
					</label>
				</li>
			{/each}
		</ul>

		<p class="note">{m.structure_reuse_note()}</p>

		<div class="actions">
			<button type="submit" class="primary" disabled={submitting}>
				{m.structure_submit()}
			</button>
			<button type="submit" name="skip" value="1" class="secondary" disabled={submitting}>
				{m.structure_skip()}
			</button>
		</div>
	</form>
</div>

<style>
	.structure-page {
		max-width: 680px;
		margin-inline: auto;
		padding: var(--space-8) var(--space-4);
	}

	h1 {
		margin: 0;
		font-size: var(--text-2xl);
		color: var(--color-text);
	}

	.intro {
		margin: var(--space-2) 0 var(--space-6);
		line-height: 1.5;
		color: var(--color-text-secondary);
	}

	.language {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr);
		align-items: center;
		gap: var(--space-1) var(--space-3);
		margin-bottom: var(--space-5);
	}

	.language-label {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text);
	}

	.language select {
		justify-self: start;
		min-height: var(--touch-target);
	}

	.language-hint {
		grid-column: 1 / -1;
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
	}

	.options {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.option {
		display: flex;
		align-items: flex-start;
		gap: var(--space-3);
		min-height: var(--touch-target);
		padding: var(--space-4);
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		cursor: pointer;
		transition: border-color var(--transition-fast);
	}

	.option:hover {
		border-color: var(--color-border-strong);
	}

	.option:has(input:checked) {
		border-color: var(--color-accent);
		box-shadow: 0 0 0 1px var(--color-accent);
	}

	.option:has(input:focus-visible) {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	.option input {
		flex-shrink: 0;
		width: 18px;
		height: 18px;
		margin: 2px 0 0;
		accent-color: var(--color-accent);
	}

	.option-text {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		min-width: 0;
	}

	.option-title {
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}

	.option-desc {
		font-size: var(--text-sm);
		line-height: 1.5;
		color: var(--color-text-secondary);
	}

	.option-creates {
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
	}

	.note {
		margin: var(--space-4) 0 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}

	.error {
		margin: 0 0 var(--space-4);
		padding: var(--space-3) var(--space-4);
		border: 1px solid var(--color-danger);
		border-radius: var(--radius-md);
		color: var(--color-danger);
		font-size: var(--text-sm);
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-3);
		margin-top: var(--space-6);
	}

	.actions button {
		min-height: var(--touch-target);
		padding: 0 var(--space-5);
		border-radius: var(--radius-md);
		font: inherit;
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		cursor: pointer;
	}

	.actions button:disabled {
		opacity: 0.6;
		cursor: default;
	}

	.primary {
		border: none;
		background: var(--color-accent);
		color: var(--color-text-inverse);
	}

	.primary:hover:not(:disabled) {
		background: var(--color-accent-hover);
	}

	.secondary {
		border: 1px solid var(--color-border);
		background: transparent;
		color: var(--color-text);
	}

	.secondary:hover:not(:disabled) {
		background: var(--color-bg-secondary);
	}
</style>
