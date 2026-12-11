<script lang="ts">
	/**
	 * Creates an API key: name, scopes and, in the same step, which collections
	 * the key reaches. A key acts as its owner, so "everything" means everything
	 * the user may access, and the list offers only collections they can see.
	 *
	 * When the action asks for re-verification, the prompt appears below the
	 * form; once confirmed, the same form is sent again with what was typed.
	 */
	import { enhance } from '$app/forms';
	import * as m from '#lib/paraglide/messages.js';
	import { copyTextToClipboard } from '#lib/browser/clipboard.ts';
	import { toast } from '#lib/stores/toast.svelte.ts';
	import StepUpInline from '#lib/components/settings/StepUpInline.svelte';

	type AccessLevel = 'none' | 'read' | 'read_write';

	/** What the `createApiKey` action may hand back (see the page's server file). */
	interface CreateResult {
		apiKeySuccess?: boolean;
		newToken?: string;
		apiKeyError?: string;
		stepUpRequired?: boolean;
		stepUpFactors?: { totp: boolean; passkey: boolean };
	}

	let {
		form,
		scopes,
		collections,
	}: {
		form: CreateResult | null;
		scopes: readonly string[];
		collections: Array<{ id: string; name: string; icon: string | null }>;
	} = $props();

	let formEl = $state<HTMLFormElement | null>(null);
	let accessMode = $state<'all' | 'selected'>('all');

	const ACCESS_LEVELS: Array<{ value: AccessLevel; label: () => string }> = [
		{ value: 'none', label: () => m.api_scopes_access_none() },
		{ value: 'read', label: () => m.api_scopes_access_read() },
		{ value: 'read_write', label: () => m.api_scopes_access_read_write() },
	];

	const ERROR_MESSAGES: Record<string, () => string> = {
		forbidden: () => m.api_key_error_forbidden(),
		name_required: () => m.api_key_error_name_required(),
		no_collections: () => m.api_key_error_no_collections(),
		collection_not_allowed: () => m.api_key_error_collection_not_allowed(),
		invalid: () => m.api_key_error_invalid(),
	};

	const errorMessage = $derived(
		form?.apiKeyError ? (ERROR_MESSAGES[form.apiKeyError]?.() ?? form.apiKeyError) : null
	);

	async function copyToken(token: string): Promise<void> {
		const ok = await copyTextToClipboard(token);
		if (ok) toast.success(m.mcp_toast_copied());
		else toast.error(m.mcp_toast_copy_failed());
	}
</script>

<!-- Above the form, next to its button: the collection list below can be long. -->
{#if form?.stepUpRequired && form.stepUpFactors}
	<StepUpInline factors={form.stepUpFactors} onverified={() => formEl?.requestSubmit()} />
{:else if errorMessage}
	<p class="form-msg form-msg--error" role="alert">{errorMessage}</p>
{/if}

{#if form?.apiKeySuccess && form.newToken}
	<div class="secret-reveal" role="alert">
		<p class="secret-reveal__label">{m.settings_developers_copy_token()}</p>
		<code class="secret-reveal__value">{form.newToken}</code>
		<button class="btn-sm" type="button" onclick={() => void copyToken(form?.newToken ?? '')}>
			{m.settings_developers_copy()}
		</button>
	</div>
{/if}

<form
	bind:this={formEl}
	method="POST"
	action="?/createApiKey"
	class="create-key-form"
	use:enhance={() =>
		async ({ result, update }) => {
			// Reset only once the key exists; a refusal keeps what was typed.
			await update({ reset: result.type === 'success' });
			if (result.type === 'success') accessMode = 'all';
		}}
>
	<div class="create-row">
		<input
			class="field-input"
			type="text"
			name="name"
			placeholder={m.settings_developers_key_placeholder()}
			aria-label={m.settings_developers_key_placeholder()}
			maxlength="100"
			required
		/>
		<button class="btn-primary" type="submit">
			{m.settings_developers_generate_key()}
		</button>
	</div>

	<fieldset class="picker">
		<legend class="picker__legend">{m.settings_developers_permissions()}</legend>
		<div class="picker__scopes">
			{#each scopes as scope (scope)}
				<label class="scope-label">
					<input
						type="checkbox"
						name="scopes"
						value={scope}
						checked={scope !== 'admin'}
					/>
					<span class="scope-label__text">{scope}</span>
					<span class="scope-label__desc">
						{#if scope === 'read'}{m.settings_developers_scope_read()}{/if}
						{#if scope === 'write'}{m.settings_developers_scope_write()}{/if}
						{#if scope === 'admin'}{m.settings_developers_scope_admin()}{/if}
					</span>
				</label>
			{/each}
		</div>
	</fieldset>

	<fieldset class="picker">
		<legend class="picker__legend">{m.api_key_access_legend()}</legend>
		<label class="mode">
			<input type="radio" name="accessMode" value="all" bind:group={accessMode} />
			<span class="mode__text">
				<span class="mode__title">{m.api_key_access_all()}</span>
				<span class="mode__desc">{m.api_key_access_all_desc()}</span>
			</span>
		</label>
		<label class="mode">
			<input type="radio" name="accessMode" value="selected" bind:group={accessMode} />
			<span class="mode__text">
				<span class="mode__title">{m.api_key_access_selected()}</span>
				<span class="mode__desc">{m.api_key_access_selected_desc()}</span>
			</span>
		</label>

		{#if accessMode === 'selected'}
			{#if collections.length === 0}
				<p class="picker__empty">{m.api_key_access_empty()}</p>
			{:else}
				<ul class="collection-list">
					{#each collections as collection (collection.id)}
						<li class="collection-row">
							<span class="collection-row__icon" aria-hidden="true">
								{collection.icon ?? '📁'}
							</span>
							<span class="collection-row__name">{collection.name}</span>
							<select
								class="collection-row__select"
								name="collection:{collection.id}"
								aria-label={m.api_key_access_for({ name: collection.name })}
							>
								{#each ACCESS_LEVELS as level (level.value)}
									<option value={level.value}>{level.label()}</option>
								{/each}
							</select>
						</li>
					{/each}
				</ul>
			{/if}
		{/if}
	</fieldset>
</form>

<style>
	.create-key-form {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		margin-block-end: var(--space-4);
	}

	.create-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
	}

	.field-input {
		flex: 1 1 14rem;
		min-inline-size: 0;
		box-sizing: border-box;
		min-block-size: var(--touch-target);
		padding: 0 var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg);
		color: var(--color-text);
		font-size: var(--text-sm);
		font-family: inherit;

		&:focus-visible {
			outline: none;
			border-color: var(--color-accent);
			box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-accent) 25%, transparent);
		}
	}

	.btn-primary {
		min-block-size: var(--touch-target);
		padding: var(--space-2) var(--space-5);
		border: none;
		border-radius: var(--radius-md);
		background: var(--color-accent);
		color: var(--color-text-inverse);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		font-family: inherit;
		white-space: nowrap;
		cursor: pointer;

		&:hover {
			filter: brightness(1.05);
		}
	}

	.btn-sm {
		box-sizing: border-box;
		min-block-size: var(--touch-target);
		min-inline-size: var(--touch-target);
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg);
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
		font-family: inherit;
		cursor: pointer;
	}

	.btn-primary:focus-visible,
	.btn-sm:focus-visible,
	.collection-row__select:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	.picker {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		min-inline-size: 0;
		margin: 0;
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
	}

	.picker__legend {
		padding: 0 var(--space-1);
		font-size: var(--text-sm);
		font-weight: 600;
	}

	.picker__scopes {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-3);
	}

	.picker__empty {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}

	.scope-label {
		display: flex;
		align-items: baseline;
		gap: var(--space-1);
		min-block-size: var(--touch-target);
		padding-block: var(--space-1);
		font-size: var(--text-sm);
		cursor: pointer;
	}

	.scope-label__text {
		font-family: var(--font-mono);
		font-size: var(--text-xs);
		font-weight: 600;
		text-transform: uppercase;
	}

	.scope-label__desc,
	.mode__desc {
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
	}

	.mode {
		display: flex;
		align-items: flex-start;
		gap: var(--space-2);
		min-block-size: var(--touch-target);
		padding-block: var(--space-2);
		cursor: pointer;
	}

	.mode__text {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.mode__title {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
	}

	.collection-list {
		display: flex;
		flex-direction: column;
		margin: 0;
		padding: 0;
		list-style: none;
		border-block-start: 1px solid var(--color-border);
	}

	.collection-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		padding-block: var(--space-2);
		border-block-end: 1px solid var(--color-border);
	}

	.collection-row:last-child {
		border-block-end: none;
	}

	.collection-row__name {
		flex: 1 1 8rem;
		min-inline-size: 0;
		overflow-wrap: anywhere;
		font-size: var(--text-sm);
	}

	.collection-row__select {
		min-block-size: var(--touch-target);
		max-inline-size: 100%;
		padding: 0 var(--space-2);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg);
		color: var(--color-text);
		font-size: var(--text-sm);
		font-family: inherit;
	}

	.form-msg {
		margin: var(--space-2) 0;
		font-size: var(--text-sm);
	}

	.form-msg--error {
		color: var(--color-danger);
	}

	.secret-reveal {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		margin: var(--space-3) 0;
		padding: var(--space-3);
		border: 1px solid color-mix(in srgb, var(--color-warning) 35%, transparent);
		border-radius: var(--radius-md);
		background: var(--color-warning-subtle);
	}

	.secret-reveal__label {
		inline-size: 100%;
		margin: 0;
		font-size: var(--text-sm);
		font-weight: var(--font-weight-semibold);
		color: var(--color-warning);
	}

	.secret-reveal__value {
		flex: 1;
		padding: var(--space-2);
		border-radius: var(--radius-sm);
		background: var(--color-bg-secondary);
		font-family: var(--font-mono);
		font-size: var(--text-xs);
		word-break: break-all;
	}
</style>
