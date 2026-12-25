<script lang="ts">
	import { refreshAll } from '$app/navigation';
	import * as m from '#lib/paraglide/messages.js';
	import type { LlmConfigPublic } from '#lib/server/services/llm-configs.ts';
	import type { ImageProviderName } from '#lib/server/db/schema/llm-configs.ts';

	interface Props {
		configs: LlmConfigPublic[];
		availableProviders: readonly ImageProviderName[];
	}

	let { configs, availableProviders }: Props = $props();

	const PROVIDER_LABELS: Record<ImageProviderName, string> = {
		openai: 'OpenAI',
		replicate: 'Replicate',
	};

	const PROVIDER_COLORS: Record<ImageProviderName, string> = {
		openai: 'green',
		replicate: 'blue',
	};

	const DEFAULT_MODELS: Record<ImageProviderName, string> = {
		openai: 'gpt-image-2',
		replicate: 'bytedance/seedream-4',
	};

	interface ModelOption {
		value: string;
		label: string;
		note?: string;
	}

	const MODEL_SUGGESTIONS: Record<ImageProviderName, ModelOption[]> = {
		openai: [
			{
				value: 'gpt-image-2',
				label: 'gpt-image-2',
				note: 'Best for text-in-image · default',
			},
		],
		replicate: [
			{
				value: 'bytedance/seedream-4',
				label: 'Seedream 4',
				note: 'High quality · 4K · default',
			},
		],
	};

	const CUSTOM_VALUE = '__custom__';

	// ── Add-form state ───────────────────────────────────────────────────────
	let showAddForm = $state(false);
	let addLabel = $state('');
	let addProvider = $state<ImageProviderName | ''>('');
	let addModelSelect = $state('');
	let addModelCustom = $state('');
	let addApiKey = $state('');
	let addIsDefault = $state(false);
	let addSubmitting = $state(false);
	let addError = $state<string | null>(null);

	const showCustomModelInput = $derived(addModelSelect === CUSTOM_VALUE);

	const currentModelSuggestions = $derived(
		addProvider !== '' ? MODEL_SUGGESTIONS[addProvider] : []
	);

	const resolvedModel = $derived(
		showCustomModelInput
			? addModelCustom.trim()
			: addModelSelect || (addProvider ? DEFAULT_MODELS[addProvider] : '')
	);

	const showOpenAIHint = $derived(addProvider === 'openai');
	const showReplicateHint = $derived(addProvider === 'replicate');

	$effect(() => {
		if (addProvider !== '') {
			const sugs = MODEL_SUGGESTIONS[addProvider] ?? [];
			const first = sugs[0];
			addModelSelect = first ? first.value : CUSTOM_VALUE;
			addModelCustom = '';
		}
	});

	function resetAddForm() {
		addLabel = '';
		addProvider = '';
		addModelSelect = '';
		addModelCustom = '';
		addApiKey = '';
		addIsDefault = false;
		addError = null;
		showAddForm = false;
	}

	async function submitAdd(e: SubmitEvent) {
		e.preventDefault();
		addError = null;

		if (!addProvider) {
			addError = m.settings_ai_error_select_provider();
			return;
		}
		const model = resolvedModel;
		if (!model) {
			addError = m.settings_ai_error_select_model();
			return;
		}

		addSubmitting = true;
		try {
			const res = await fetch('/api/ai.imageConfigs', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					label: addLabel.trim(),
					provider: addProvider,
					model,
					apiKey: addApiKey.trim() || null,
					isDefault: addIsDefault,
				}),
			});
			if (!res.ok) {
				const body = (await res.json().catch(() => ({}))) as { message?: string };
				addError = body.message ?? m.settings_ai_error_http({ status: String(res.status) });
				return;
			}
			resetAddForm();
			await refreshAll();
		} catch {
			addError = m.settings_ai_error_network();
		} finally {
			addSubmitting = false;
		}
	}

	// ── List actions ─────────────────────────────────────────────────────────
	type TestState =
		| { status: 'idle' }
		| { status: 'loading' }
		| { status: 'ok'; ms: number }
		| { status: 'error'; message: string };

	let testStates = $state<Record<string, TestState>>({});
	let deletingId = $state<string | null>(null);
	let settingDefaultId = $state<string | null>(null);
	let confirmDeleteId = $state<string | null>(null);
	let actionError = $state<Record<string, string | null>>({});

	async function testConnection(id: string) {
		testStates[id] = { status: 'loading' };
		try {
			const start = performance.now();
			const res = await fetch('/api/ai.imageConfigs', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'test', id }),
			});
			const ms = Math.round(performance.now() - start);
			if (!res.ok) {
				const err = (await res.json().catch(() => ({}))) as { message?: string };
				testStates[id] = {
					status: 'error',
					message:
						err?.message ?? m.settings_ai_error_http({ status: String(res.status) }),
				};
				return;
			}
			const data = (await res.json()) as {
				ok?: boolean;
				latencyMs?: number;
				error?: string;
			};
			if (data?.ok === false) {
				testStates[id] = {
					status: 'error',
					message: data?.error ?? m.settings_ai_test_failed(),
				};
			} else {
				testStates[id] = { status: 'ok', ms: data?.latencyMs ?? ms };
			}
		} catch {
			testStates[id] = { status: 'error', message: m.settings_ai_error_network_short() };
		}
	}

	async function setDefault(id: string) {
		settingDefaultId = id;
		try {
			const res = await fetch('/api/ai.imageConfigs', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'update', id, isDefault: true }),
			});
			if (!res.ok) {
				actionError[id] = m.settings_ai_error_http({ status: String(res.status) });
				return;
			}
			actionError[id] = null;
			await refreshAll();
		} catch {
			actionError[id] = m.settings_ai_error_network_short();
		} finally {
			settingDefaultId = null;
		}
	}

	async function deleteConfig(id: string) {
		if (confirmDeleteId !== id) {
			confirmDeleteId = id;
			return;
		}
		deletingId = id;
		try {
			const res = await fetch('/api/ai.imageConfigs', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'delete', id }),
			});
			if (!res.ok) {
				actionError[id] = m.settings_ai_error_http({ status: String(res.status) });
				return;
			}
			actionError[id] = null;
			confirmDeleteId = null;
			await refreshAll();
		} catch {
			actionError[id] = m.settings_ai_error_network_short();
		} finally {
			deletingId = null;
		}
	}

	function cancelDelete() {
		confirmDeleteId = null;
	}
</script>

<section class="image-section" aria-labelledby="image-section-title">
	<header class="image-section__header">
		<div class="image-section__text">
			<div class="image-section__title-row">
				<svg
					class="image-section__icon"
					width="20"
					height="20"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
					aria-hidden="true"
				>
					<rect x="3" y="3" width="18" height="18" rx="2" />
					<circle cx="8.5" cy="8.5" r="1.5" />
					<polyline points="21 15 16 10 5 21" />
				</svg>
				<h2 id="image-section-title" class="image-section__title">
					{m.settings_ai_section_image_title()}
				</h2>
				<span class="kind-badge kind-badge--image">{m.settings_ai_image_kind_badge()}</span>
			</div>
			<p class="image-section__desc">{m.settings_ai_section_image_desc()}</p>
		</div>
		{#if !showAddForm && configs.length > 0}
			<button class="btn-primary" type="button" onclick={() => (showAddForm = true)}>
				<svg
					width="16"
					height="16"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					aria-hidden="true"
				>
					<line x1="12" y1="5" x2="12" y2="19" />
					<line x1="5" y1="12" x2="19" y2="12" />
				</svg>
				{m.settings_ai_image_add_provider()}
			</button>
		{/if}
	</header>

	{#if showAddForm}
		<div class="add-form-card">
			<h3 class="add-form-title">{m.settings_ai_image_new_provider()}</h3>
			<form class="add-form" onsubmit={submitAdd}>
				<div class="field-group">
					<label class="field-label" for="img-add-label">{m.settings_ai_label()}</label>
					<input
						id="img-add-label"
						class="field-input"
						type="text"
						bind:value={addLabel}
						placeholder={m.settings_ai_image_label_placeholder()}
						maxlength="100"
						required
						autocomplete="off"
					/>
				</div>

				<div class="field-group">
					<label class="field-label" for="img-add-provider">
						{m.settings_ai_image_provider()}
					</label>
					<select
						id="img-add-provider"
						class="field-input"
						bind:value={addProvider}
						required
					>
						<option value="" disabled>{m.settings_ai_image_select_provider()}</option>
						{#each availableProviders as p (p)}
							<option value={p}>{PROVIDER_LABELS[p]}</option>
						{/each}
					</select>
				</div>

				{#if addProvider !== ''}
					<div class="field-group">
						<label class="field-label" for="img-add-model">
							{m.settings_ai_image_model()}
						</label>
						{#if currentModelSuggestions.length > 0}
							<select
								id="img-add-model"
								class="field-input"
								bind:value={addModelSelect}
								required
							>
								{#each currentModelSuggestions as sug (sug.value)}
									<option value={sug.value}>
										{sug.label}{sug.note ? ` – ${sug.note}` : ''}
									</option>
								{/each}
								<option value={CUSTOM_VALUE}>{m.settings_ai_custom_model()}</option>
							</select>
						{/if}
						{#if showCustomModelInput}
							<input
								class="field-input"
								type="text"
								bind:value={addModelCustom}
								placeholder={m.settings_ai_custom_model_placeholder()}
								required
								style="margin-top: 6px;"
							/>
						{/if}
						{#if showReplicateHint}
							<p class="field-hint">{m.settings_ai_image_replicate_hint()}</p>
						{/if}
					</div>

					<div class="field-group">
						<label class="field-label" for="img-add-key">
							{m.settings_ai_api_key()}
						</label>
						<input
							id="img-add-key"
							class="field-input"
							type="password"
							bind:value={addApiKey}
							placeholder="sk-..."
							autocomplete="off"
						/>
						{#if showOpenAIHint}
							<p class="field-hint">{m.settings_ai_image_openai_hint()}</p>
						{/if}
					</div>

					<label class="checkbox-row">
						<input type="checkbox" bind:checked={addIsDefault} />
						<span>{m.settings_ai_image_set_default()}</span>
					</label>
				{/if}

				{#if addError}
					<p class="form-error" role="alert">{addError}</p>
				{/if}

				<div class="form-actions">
					<button type="button" class="btn-secondary" onclick={resetAddForm}>
						{m.cancel()}
					</button>
					<button type="submit" class="btn-primary" disabled={addSubmitting}>
						{addSubmitting
							? m.settings_ai_adding()
							: m.settings_ai_image_add_provider()}
					</button>
				</div>
			</form>
		</div>
	{/if}

	{#if configs.length === 0 && !showAddForm}
		<div class="empty-state">
			<div class="empty-state__icon" aria-hidden="true">
				<svg
					width="48"
					height="48"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="1.5"
					stroke-linecap="round"
					stroke-linejoin="round"
				>
					<rect x="3" y="3" width="18" height="18" rx="2" />
					<circle cx="8.5" cy="8.5" r="1.5" />
					<polyline points="21 15 16 10 5 21" />
				</svg>
			</div>
			<h3 class="empty-state__title">{m.settings_ai_image_empty_title()}</h3>
			<p class="empty-state__desc">{m.settings_ai_image_empty_desc()}</p>
			<button type="button" class="btn-primary" onclick={() => (showAddForm = true)}>
				{m.settings_ai_image_add_first()}
			</button>
		</div>
	{:else if configs.length > 0}
		<ul class="configs-list">
			{#each configs as cfg (cfg.id)}
				{@const cardError = actionError[cfg.id]}
				{@const isDeleting = deletingId === cfg.id}
				{@const isConfirmingDelete = confirmDeleteId === cfg.id}
				{@const testState = testStates[cfg.id] ?? { status: 'idle' }}
				<li class="config-card" data-provider={cfg.provider}>
					<div class="config-card__head">
						<div class="config-card__title-block">
							<span
								class="provider-dot"
								data-color={PROVIDER_COLORS[cfg.provider as ImageProviderName] ??
									'gray'}
								aria-hidden="true"
							></span>
							<div>
								<div class="config-card__label-row">
									<span class="config-card__label">{cfg.label}</span>
									<span class="kind-badge kind-badge--image">
										{m.settings_ai_image_kind_badge()}
									</span>
									{#if cfg.isDefault}
										<span class="badge badge--default">
											{m.settings_ai_badge_default()}
										</span>
									{/if}
									{#if !cfg.hasKey}
										<span
											class="badge badge--warning"
											title={m.settings_ai_badge_no_key_title()}
										>
											{m.settings_ai_badge_no_key()}
										</span>
									{/if}
								</div>
								<span class="config-card__provider">
									{PROVIDER_LABELS[cfg.provider as ImageProviderName] ??
										cfg.provider}
								</span>
							</div>
						</div>

						<div class="config-card__actions">
							{#if cfg.hasKey}
								<button
									type="button"
									class="btn-ghost"
									onclick={() => testConnection(cfg.id)}
									disabled={testState.status === 'loading'}
									title={m.settings_ai_test_title()}
								>
									{testState.status === 'loading'
										? m.settings_ai_testing()
										: m.settings_ai_test()}
								</button>
							{/if}
							{#if !cfg.isDefault}
								<button
									type="button"
									class="btn-ghost"
									onclick={() => setDefault(cfg.id)}
									disabled={settingDefaultId === cfg.id}
									title={m.settings_ai_image_set_default()}
								>
									{m.settings_ai_image_set_default_btn()}
								</button>
							{/if}
							{#if isConfirmingDelete}
								<button
									type="button"
									class="btn-danger"
									onclick={() => deleteConfig(cfg.id)}
									disabled={isDeleting}
								>
									{isDeleting
										? m.settings_ai_deleting()
										: m.settings_ai_confirm_delete()}
								</button>
								<button
									type="button"
									class="btn-ghost"
									onclick={cancelDelete}
									disabled={isDeleting}
								>
									{m.cancel()}
								</button>
							{:else}
								<button
									type="button"
									class="btn-ghost btn-ghost--danger"
									onclick={() => deleteConfig(cfg.id)}
									title={m.settings_ai_delete_title()}
									aria-label={m.settings_ai_delete_title()}
								>
									<svg
										width="14"
										height="14"
										viewBox="0 0 24 24"
										fill="none"
										stroke="currentColor"
										stroke-width="2"
										stroke-linecap="round"
										aria-hidden="true"
									>
										<polyline points="3 6 5 6 21 6" />
										<path
											d="M19 6l-2 14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2L5 6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"
										/>
									</svg>
								</button>
							{/if}
						</div>
					</div>

					<dl class="config-card__details">
						<div>
							<dt>{m.settings_ai_detail_model()}</dt>
							<dd><code>{cfg.model}</code></dd>
						</div>
						{#if cfg.baseUrl}
							<div>
								<dt>{m.settings_ai_detail_base_url()}</dt>
								<dd><code>{cfg.baseUrl}</code></dd>
							</div>
						{/if}
						<div>
							<dt>{m.settings_ai_detail_api_key()}</dt>
							<dd>
								{cfg.hasKey
									? m.settings_ai_key_configured()
									: m.settings_ai_key_not_set()}
							</dd>
						</div>
					</dl>

					{#if testState.status === 'ok'}
						<p class="test-result test-result--ok" role="status">
							<svg
								width="14"
								height="14"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="2.5"
								stroke-linecap="round"
								aria-hidden="true"
							>
								<polyline points="20 6 9 17 4 12" />
							</svg>
							{m.settings_ai_test_ok({ ms: String(testState.ms) })}
						</p>
					{:else if testState.status === 'error'}
						<p class="test-result test-result--error" role="alert">
							<svg
								width="14"
								height="14"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								stroke-linecap="round"
								aria-hidden="true"
							>
								<line x1="18" y1="6" x2="6" y2="18" />
								<line x1="6" y1="6" x2="18" y2="18" />
							</svg>
							{testState.message}
						</p>
					{/if}

					{#if cardError}
						<p class="test-result test-result--error" role="alert">{cardError}</p>
					{/if}

					{#if isConfirmingDelete}
						<p class="delete-warning" role="alert">
							{m.settings_ai_delete_warning()}
						</p>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
</section>

<style>
	.image-section {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
		padding-top: var(--space-6);
		border-top: 1px solid var(--color-border);
	}

	.image-section__header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: var(--space-4);
		flex-wrap: wrap;
	}

	.image-section__text {
		flex: 1;
		min-width: 0;
	}

	.image-section__title-row {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		margin-bottom: var(--space-1);
	}

	.image-section__icon {
		color: var(--color-accent, #2563eb);
		flex-shrink: 0;
	}

	.image-section__title {
		margin: 0;
		font-size: var(--text-lg);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}

	.image-section__desc {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		max-width: 60ch;
	}

	/* ── Kind discriminator badge ── */
	.kind-badge {
		display: inline-flex;
		align-items: center;
		padding: 2px 8px;
		border-radius: 4px;
		font-size: 10px;
		font-weight: var(--font-weight-semibold);
		text-transform: uppercase;
		letter-spacing: 0.04em;
		line-height: 1.2;
		flex-shrink: 0;
	}

	.kind-badge--image {
		background: color-mix(in srgb, var(--color-accent, #2563eb) 12%, transparent);
		color: var(--color-accent, #2563eb);
	}

	/* ── Form ── */
	.add-form-card {
		padding: var(--space-4);
		background: var(--color-bg-secondary);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
	}

	.add-form-title {
		margin: 0 0 var(--space-3);
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}

	.add-form {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	.field-group {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.field-label {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text);
	}

	.field-input {
		min-height: var(--touch-target);
		padding: 0 var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-sm);
		background: var(--color-surface);
		color: var(--color-text);
		font-size: var(--text-sm);
		font-family: inherit;
	}

	.field-input:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: -1px;
	}

	.field-hint {
		margin: 4px 0 0;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		line-height: 1.4;
	}

	.checkbox-row {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-sm);
		color: var(--color-text);
		cursor: pointer;
	}

	.form-error {
		margin: 0;
		padding: var(--space-2) var(--space-3);
		background: color-mix(in srgb, var(--color-danger, #d83737) 8%, transparent);
		border: 1px solid color-mix(in srgb, var(--color-danger, #d83737) 30%, transparent);
		border-radius: var(--radius-sm);
		color: var(--color-danger, #d83737);
		font-size: var(--text-sm);
	}

	.form-actions {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-2);
		margin-top: var(--space-2);
	}

	/* ── Buttons ── */
	.btn-primary,
	.btn-secondary,
	.btn-ghost,
	.btn-danger {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: var(--space-2);
		min-height: 36px;
		padding: 0 var(--space-3);
		border-radius: var(--radius-sm);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		font-family: inherit;
		cursor: pointer;
		transition: background var(--transition-fast);
	}

	.btn-primary {
		min-height: var(--touch-target);
		padding: 0 var(--space-4);
		border: none;
		background: var(--color-accent);
		color: var(--color-on-accent, #fff);
	}
	.btn-primary:hover:not(:disabled) {
		opacity: 0.88;
	}
	.btn-primary:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.btn-secondary {
		min-height: var(--touch-target);
		padding: 0 var(--space-4);
		border: 1px solid var(--color-border);
		background: var(--color-surface);
		color: var(--color-text);
	}
	.btn-secondary:hover:not(:disabled) {
		background: var(--color-bg-secondary);
	}

	.btn-ghost {
		min-height: var(--touch-target);
		border: 1px solid transparent;
		background: transparent;
		color: var(--color-text);
	}
	.btn-ghost:hover:not(:disabled) {
		background: var(--color-bg-secondary);
	}
	.btn-ghost--danger {
		color: var(--color-danger, #d83737);
		min-width: var(--touch-target);
		padding: 0 var(--space-2);
	}
	.btn-ghost--danger:hover:not(:disabled) {
		background: color-mix(in srgb, var(--color-danger, #d83737) 8%, transparent);
	}

	.btn-danger {
		min-height: var(--touch-target);
		border: 1px solid var(--color-danger, #d83737);
		background: var(--color-danger, #d83737);
		color: #fff;
	}
	.btn-danger:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	/* ── Empty state ── */
	.empty-state {
		display: flex;
		flex-direction: column;
		align-items: center;
		text-align: center;
		gap: var(--space-3);
		padding: var(--space-6) var(--space-4);
		background: var(--color-bg-secondary);
		border: 1px dashed var(--color-border);
		border-radius: var(--radius-md);
	}

	.empty-state__icon {
		color: var(--color-text-tertiary, #9ca3af);
	}

	.empty-state__title {
		margin: 0;
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}

	.empty-state__desc {
		margin: 0;
		max-width: 50ch;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}

	/* ── Config list ── */
	.configs-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	.config-card {
		padding: var(--space-3) var(--space-4);
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
	}

	.config-card__head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: var(--space-3);
		flex-wrap: wrap;
	}

	.config-card__title-block {
		display: flex;
		gap: var(--space-3);
		align-items: flex-start;
		flex: 1;
		min-width: 0;
	}

	.provider-dot {
		display: inline-block;
		width: 8px;
		height: 8px;
		border-radius: 50%;
		margin-top: 7px;
		flex-shrink: 0;
	}
	.provider-dot[data-color='green'] {
		background: #10b981;
	}
	.provider-dot[data-color='blue'] {
		background: #2563eb;
	}
	.provider-dot[data-color='gray'] {
		background: #9ca3af;
	}

	.config-card__label-row {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.config-card__label {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}

	.config-card__provider {
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}

	.badge {
		display: inline-flex;
		align-items: center;
		padding: 2px 6px;
		border-radius: 3px;
		font-size: 10px;
		font-weight: var(--font-weight-medium);
		text-transform: uppercase;
		letter-spacing: 0.03em;
	}
	.badge--default {
		background: color-mix(in srgb, var(--color-success, #10b981) 14%, transparent);
		color: var(--color-success, #10b981);
	}
	.badge--warning {
		background: color-mix(in srgb, var(--color-warning, #f59e0b) 14%, transparent);
		color: var(--color-warning, #f59e0b);
	}

	.config-card__actions {
		display: flex;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.config-card__details {
		margin: var(--space-3) 0 0;
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
		gap: var(--space-2) var(--space-4);
	}

	.config-card__details > div {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.config-card__details dt {
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		font-weight: var(--font-weight-medium);
	}

	.config-card__details dd {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text);
		word-break: break-all;
	}

	.config-card__details code {
		font-family: var(--font-mono);
		font-size: 12px;
		background: var(--color-bg-secondary);
		padding: 2px 6px;
		border-radius: 3px;
	}

	.test-result {
		margin: var(--space-2) 0 0;
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-sm);
		font-size: var(--text-sm);
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}

	.test-result--ok {
		background: color-mix(in srgb, var(--color-success, #10b981) 10%, transparent);
		color: var(--color-success, #10b981);
	}

	.test-result--error {
		background: color-mix(in srgb, var(--color-danger, #d83737) 8%, transparent);
		color: var(--color-danger, #d83737);
	}

	.delete-warning {
		margin: var(--space-2) 0 0;
		padding: var(--space-2) var(--space-3);
		background: color-mix(in srgb, var(--color-danger, #d83737) 8%, transparent);
		border: 1px solid color-mix(in srgb, var(--color-danger, #d83737) 30%, transparent);
		border-radius: var(--radius-sm);
		color: var(--color-danger, #d83737);
		font-size: var(--text-sm);
	}
</style>
