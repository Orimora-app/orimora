<script lang="ts">
	import { refreshAll } from '$app/navigation';
	import type { PageData } from './$types';
	import type { AiProvider } from '#lib/server/db/schema/llm-configs.ts';
	import * as m from '#lib/paraglide/messages.js';
	import ImageConfigsSection from '#lib/components/settings/ImageConfigsSection.svelte';

	let { data }: { data: PageData } = $props();

	// ── Provider metadata ────────────────────────────────────────────────────

	const PROVIDER_LABELS: Record<AiProvider, string> = {
		openai: 'OpenAI',
		anthropic: 'Anthropic Claude',
		google: 'Google Gemini',
		openrouter: 'OpenRouter',
		ollama: 'Ollama (local)',
		custom: 'Custom (OpenAI-compatible)',
		replicate: 'Replicate',
	};

	const PROVIDER_COLORS: Record<AiProvider, string> = {
		openai: 'green',
		anthropic: 'orange',
		google: 'blue',
		openrouter: 'purple',
		ollama: 'gray',
		custom: 'gray',
		replicate: 'blue',
	};

	const DEFAULT_MODELS: Record<AiProvider, string> = {
		openai: 'gpt-4o',
		anthropic: 'claude-3-5-sonnet-20241022',
		google: 'gemini-2.0-flash',
		openrouter: 'openai/gpt-4o',
		ollama: 'llama3.2',
		custom: '',
		replicate: 'bytedance/seedream-4',
	};

	interface ModelOption {
		value: string;
		label: string;
		note?: string;
	}

	/** Curated top-4 price/performance models per provider, kept up to date. */
	const MODEL_SUGGESTIONS: Record<AiProvider, ModelOption[]> = {
		openai: [
			{ value: 'gpt-4o', label: 'GPT-4o', note: 'Best overall' },
			{ value: 'gpt-4o-mini', label: 'GPT-4o mini', note: 'Fast · cheap' },
			{ value: 'o3-mini', label: 'o3-mini', note: 'Reasoning · affordable' },
			{ value: 'gpt-4-turbo', label: 'GPT-4 Turbo', note: 'Legacy · powerful' },
		],
		anthropic: [
			{ value: 'claude-opus-4-5', label: 'Claude Opus 4.5', note: 'Most powerful' },
			{ value: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5', note: 'Best overall' },
			{
				value: 'claude-3-5-sonnet-20241022',
				label: 'Claude 3.5 Sonnet',
				note: 'Proven · reliable',
			},
			{ value: 'claude-3-5-haiku-20241022', label: 'Claude 3.5 Haiku', note: 'Fast · cheap' },
		],
		google: [
			{ value: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash', note: 'Best price/perf' },
			{
				value: 'gemini-2.0-flash-thinking-exp',
				label: 'Gemini 2.0 Flash Thinking',
				note: 'Reasoning',
			},
			{ value: 'gemini-1.5-pro', label: 'Gemini 1.5 Pro', note: 'Long context' },
			{ value: 'gemini-1.5-flash', label: 'Gemini 1.5 Flash', note: 'Fast · cheap' },
		],
		openrouter: [
			{
				value: 'anthropic/claude-3.5-sonnet',
				label: 'Claude 3.5 Sonnet (Anthropic)',
				note: 'Best overall',
			},
			{ value: 'openai/gpt-4o', label: 'GPT-4o (OpenAI)', note: 'Flagship' },
			{
				value: 'google/gemini-flash-1.5',
				label: 'Gemini Flash 1.5 (Google)',
				note: 'Fast · cheap',
			},
			{
				value: 'meta-llama/llama-3.1-70b-instruct',
				label: 'Llama 3.1 70B (Meta)',
				note: 'Open source',
			},
		],
		ollama: [
			{ value: 'llama3.2', label: 'Llama 3.2', note: 'Meta · general purpose' },
			{ value: 'mistral', label: 'Mistral 7B', note: 'Fast · compact' },
			{ value: 'llama3.1:8b', label: 'Llama 3.1 8B', note: 'Lightweight' },
			{ value: 'phi3', label: 'Phi-3 Mini', note: 'Very small · efficient' },
		],
		custom: [],
		replicate: [
			{
				value: 'bytedance/seedream-4',
				label: 'Seedream 4 (ByteDance)',
				note: 'Image · high quality · 4K',
			},
		],
	};

	const CUSTOM_VALUE = '__custom__';

	/** Providers that require/support a base URL */
	const BASE_URL_PROVIDERS: AiProvider[] = ['ollama', 'custom', 'openrouter'];

	// ── Add-form state ───────────────────────────────────────────────────────

	let showAddForm = $state(false);
	let addLabel = $state('');
	let addProvider = $state<AiProvider | ''>('');
	/** Selected value in the model dropdown – may be a model ID or '__custom__' */
	let addModelSelect = $state('');
	/** Free-text input shown when addModelSelect === '__custom__' */
	let addModelCustom = $state('');
	let addBaseUrl = $state('');
	let addApiKey = $state('');
	let addIsDefault = $state(false);
	/** Empty string ⇒ inherit runtime default (16k); otherwise sent as integer. */
	let addMaxTokens = $state('');
	let addSubmitting = $state(false);
	let addError = $state<string | null>(null);

	// Model discovery: load the real models an OpenAI-compatible endpoint exposes.
	let loadedModels = $state<string[] | null>(null);
	let loadingModels = $state(false);
	let loadModelsError = $state<string | null>(null);
	const MODEL_LISTABLE: AiProvider[] = ['ollama', 'custom', 'openrouter', 'openai'];

	const MAX_TOKENS_MIN = 256;
	const MAX_TOKENS_MAX = 200_000;

	const showBaseUrl = $derived(
		addProvider !== '' && BASE_URL_PROVIDERS.includes(addProvider as AiProvider)
	);

	const currentModelSuggestions = $derived(
		addProvider !== '' ? MODEL_SUGGESTIONS[addProvider as AiProvider] : []
	);

	/** Discovered models (if loaded) take precedence over the curated suggestions. */
	const modelOptions = $derived<ModelOption[]>(
		loadedModels
			? loadedModels.map((id) => ({ value: id, label: id }))
			: currentModelSuggestions
	);

	const showLoadModels = $derived(
		addProvider !== '' && MODEL_LISTABLE.includes(addProvider as AiProvider)
	);

	const showCustomModelInput = $derived(addModelSelect === CUSTOM_VALUE);

	/** The actual model string to send to the API */
	const resolvedModel = $derived(
		showCustomModelInput
			? addModelCustom.trim()
			: addModelSelect || (addProvider ? DEFAULT_MODELS[addProvider as AiProvider] : '')
	);

	/** Auto-select first suggestion when provider changes; clear any discovered models. */
	$effect(() => {
		if (addProvider !== '') {
			loadedModels = null;
			loadModelsError = null;
			const suggestions = MODEL_SUGGESTIONS[addProvider as AiProvider] ?? [];
			const first = suggestions[0];
			addModelSelect = first ? first.value : CUSTOM_VALUE;
			addModelCustom = '';
		}
	});

	function resetAddForm() {
		addLabel = '';
		addProvider = '';
		addModelSelect = '';
		addModelCustom = '';
		addBaseUrl = '';
		addApiKey = '';
		addIsDefault = false;
		addMaxTokens = '';
		addError = null;
		loadedModels = null;
		loadModelsError = null;
		loadingModels = false;
		showAddForm = false;
	}

	/** Fetches the real models the configured endpoint exposes (OpenAI `/v1/models`). */
	async function loadModels() {
		if (!addProvider) return;
		loadingModels = true;
		loadModelsError = null;
		try {
			const res = await fetch('/api/ai.configs', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					action: 'listModels',
					provider: addProvider,
					baseUrl: addBaseUrl.trim() || null,
					apiKey: addApiKey || null,
				}),
			});
			const data = (await res.json().catch(() => ({}))) as {
				models?: string[];
				error?: string;
				message?: string;
			};
			if (!res.ok || data.error) {
				loadModelsError =
					data.error ??
					data.message ??
					m.settings_ai_error_http({ status: String(res.status) });
				return;
			}
			const models = data.models ?? [];
			if (models.length === 0) {
				loadModelsError = m.settings_ai_models_none();
				return;
			}
			loadedModels = models;
			addModelSelect = models[0] ?? CUSTOM_VALUE;
			addModelCustom = '';
		} catch {
			loadModelsError = m.settings_ai_error_network();
		} finally {
			loadingModels = false;
		}
	}

	/**
	 * Parses the maxTokens input. Returns:
	 * - `null` for empty string (inherit runtime default)
	 * - an integer in range [MAX_TOKENS_MIN, MAX_TOKENS_MAX]
	 * - `Error` instance when invalid
	 */
	function parseMaxTokens(raw: string): number | null | Error {
		const trimmed = raw.trim();
		if (!trimmed) return null;
		const n = Number(trimmed);
		if (!Number.isInteger(n)) return new Error(m.settings_ai_error_max_tokens_invalid());
		if (n < MAX_TOKENS_MIN || n > MAX_TOKENS_MAX) {
			return new Error(
				m.settings_ai_error_max_tokens_range({
					min: String(MAX_TOKENS_MIN),
					max: String(MAX_TOKENS_MAX),
				})
			);
		}
		return n;
	}

	async function submitAdd(e: SubmitEvent) {
		e.preventDefault();
		if (!addProvider) {
			addError = m.settings_ai_error_select_provider();
			return;
		}
		if (!resolvedModel) {
			addError = m.settings_ai_error_select_model();
			return;
		}
		const parsedMaxTokens = parseMaxTokens(addMaxTokens);
		if (parsedMaxTokens instanceof Error) {
			addError = parsedMaxTokens.message;
			return;
		}
		addSubmitting = true;
		addError = null;
		try {
			const res = await fetch('/api/ai.configs', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					label: addLabel.trim(),
					provider: addProvider,
					model: resolvedModel,
					baseUrl: addBaseUrl.trim() || null,
					apiKey: addApiKey || null,
					isDefault: addIsDefault,
					maxTokens: parsedMaxTokens,
				}),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				addError = err?.message ?? m.settings_ai_error_http({ status: String(res.status) });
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

	// ── Per-card state ────────────────────────────────────────────────────────

	type TestState =
		| { status: 'idle' }
		| { status: 'loading' }
		| { status: 'ok'; ms: number }
		| { status: 'error'; message: string };

	let testStates = $state<Record<string, TestState>>({});
	let deletingId = $state<string | null>(null);
	let confirmDeleteId = $state<string | null>(null);
	let actionError = $state<Record<string, string | null>>({});

	async function testConnection(id: string) {
		testStates[id] = { status: 'loading' };
		try {
			const start = performance.now();
			const res = await fetch('/api/ai.configs', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'test', id }),
			});
			const ms = Math.round(performance.now() - start);
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				testStates[id] = {
					status: 'error',
					message:
						err?.message ?? m.settings_ai_error_http({ status: String(res.status) }),
				};
				return;
			}
			const data = await res.json();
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
		actionError[id] = null;
		try {
			const res = await fetch('/api/ai.configs', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'update', id, isDefault: true }),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				actionError[id] =
					err?.message ?? m.settings_ai_error_http({ status: String(res.status) });
				return;
			}
			await refreshAll();
		} catch {
			actionError[id] = m.settings_ai_error_network();
		}
	}

	async function deleteConfig(id: string) {
		if (confirmDeleteId !== id) {
			confirmDeleteId = id;
			return;
		}
		deletingId = id;
		confirmDeleteId = null;
		actionError[id] = null;
		try {
			const res = await fetch('/api/ai.configs', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'delete', id }),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				actionError[id] =
					err?.message ?? m.settings_ai_error_http({ status: String(res.status) });
				return;
			}
			await refreshAll();
		} catch {
			actionError[id] = m.settings_ai_error_network();
		} finally {
			deletingId = null;
		}
	}

	function cancelDelete() {
		confirmDeleteId = null;
	}
</script>

<svelte:head>
	<title>{m.settings_ai_title()}</title>
</svelte:head>

<div class="ai-page">
	<div class="page-header">
		<div class="page-header__text">
			<h1 class="page-title">{m.settings_ai_heading()}</h1>
			<p class="page-desc">
				{m.settings_ai_desc()}
			</p>
		</div>
	</div>

	<!-- ════════════════════════════════════════════════════════════════════ -->
	<!-- TEXT MODELS SECTION                                                  -->
	<!-- ════════════════════════════════════════════════════════════════════ -->
	<section class="text-section" aria-labelledby="text-section-title">
		<header class="text-section__header">
			<div class="text-section__text">
				<div class="text-section__title-row">
					<svg
						class="text-section__icon"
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
						<polyline points="4 7 4 4 20 4 20 7" />
						<line x1="9" y1="20" x2="15" y2="20" />
						<line x1="12" y1="4" x2="12" y2="20" />
					</svg>
					<h2 id="text-section-title" class="text-section__title">
						{m.settings_ai_section_text_title()}
					</h2>
					<span class="kind-badge kind-badge--text">
						{m.settings_ai_text_kind_badge()}
					</span>
				</div>
				<p class="text-section__desc">{m.settings_ai_section_text_desc()}</p>
			</div>
			{#if !showAddForm && data.configs.length > 0}
				<button class="btn-primary" onclick={() => (showAddForm = true)}>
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
						<line x1="12" y1="5" x2="12" y2="19" /><line
							x1="5"
							y1="12"
							x2="19"
							y2="12"
						/>
					</svg>
					{m.settings_ai_add_provider()}
				</button>
			{/if}
		</header>

		<!-- ── Add form ──────────────────────────────────────────────────────── -->
		{#if showAddForm}
			<section class="add-form-card" aria-label={m.settings_ai_add_form_aria()}>
				<h2 class="add-form-title">{m.settings_ai_new_provider()}</h2>
				<form class="add-form" onsubmit={submitAdd}>
					<div class="field-group">
						<label class="field-label" for="add-label">{m.settings_ai_label()}</label>
						<input
							id="add-label"
							class="field-input"
							type="text"
							bind:value={addLabel}
							placeholder={m.settings_ai_label_placeholder()}
							maxlength="100"
							required
							autocomplete="off"
						/>
					</div>

					<div class="field-group">
						<label class="field-label" for="add-provider">
							{m.settings_ai_provider()}
						</label>
						<select
							id="add-provider"
							class="field-input"
							bind:value={addProvider}
							required
						>
							<option value="" disabled>{m.settings_ai_select_provider()}</option>
							{#each data.availableProviders as p (p)}
								<option value={p}>{PROVIDER_LABELS[p]}</option>
							{/each}
						</select>
					</div>

					{#if addProvider !== ''}
						<div class="field-group">
							<label class="field-label" for="add-model">
								{m.settings_ai_model()}
							</label>
							{#if modelOptions.length > 0}
								<select
									id="add-model"
									class="field-input"
									bind:value={addModelSelect}
									required
								>
									{#each modelOptions as opt (opt.value)}
										<option value={opt.value}>
											{opt.label}{opt.note ? ` – ${opt.note}` : ''}
										</option>
									{/each}
									<option value={CUSTOM_VALUE}>
										{m.settings_ai_custom_model()}
									</option>
								</select>
							{/if}
							{#if showCustomModelInput || modelOptions.length === 0}
								<input
									id="add-model-custom"
									class="field-input"
									class:field-input--stacked={modelOptions.length > 0}
									type="text"
									bind:value={addModelCustom}
									placeholder={m.settings_ai_custom_model_placeholder()}
									maxlength="200"
									autocomplete="off"
									required={showCustomModelInput || modelOptions.length === 0}
								/>
							{/if}
							{#if showLoadModels}
								<button
									type="button"
									class="btn-load-models"
									onclick={loadModels}
									disabled={loadingModels}
								>
									{loadingModels
										? m.settings_ai_loading_models()
										: m.settings_ai_load_models()}
								</button>
								{#if loadedModels}
									<span class="field-hint">
										{m.settings_ai_models_loaded({
											count: String(loadedModels.length),
										})}
									</span>
								{/if}
								{#if loadModelsError}
									<span class="field-hint field-hint--error">
										{loadModelsError}
									</span>
								{/if}
							{/if}
						</div>
					{/if}

					{#if showBaseUrl}
						<div class="field-group">
							<label class="field-label" for="add-base-url">
								{m.settings_ai_base_url()}
							</label>
							<input
								id="add-base-url"
								class="field-input"
								type="url"
								bind:value={addBaseUrl}
								placeholder={m.settings_ai_base_url_placeholder()}
								autocomplete="off"
							/>
						</div>
					{/if}

					{#if addProvider !== ''}
						<div class="field-group">
							<label class="field-label" for="add-api-key">
								{m.settings_ai_api_key()}
							</label>
							<input
								id="add-api-key"
								class="field-input"
								type="password"
								bind:value={addApiKey}
								placeholder={addProvider === 'ollama'
									? m.settings_ai_ollama_not_required()
									: 'sk-…'}
								autocomplete="new-password"
								disabled={addProvider === 'ollama'}
							/>
							{#if addProvider === 'ollama'}
								<span class="field-hint">{m.settings_ai_ollama_hint()}</span>
							{/if}
						</div>
					{/if}

					{#if addProvider !== ''}
						<div class="field-group">
							<label class="field-label" for="add-max-tokens">
								{m.settings_ai_max_tokens()}
							</label>
							<input
								id="add-max-tokens"
								class="field-input"
								type="number"
								inputmode="numeric"
								min={MAX_TOKENS_MIN}
								max={MAX_TOKENS_MAX}
								step="256"
								bind:value={addMaxTokens}
								placeholder={m.settings_ai_max_tokens_placeholder()}
								autocomplete="off"
							/>
							<span class="field-hint">{m.settings_ai_max_tokens_hint()}</span>
						</div>
					{/if}

					<label class="checkbox-label">
						<input type="checkbox" bind:checked={addIsDefault} />
						<span>{m.settings_ai_set_default()}</span>
					</label>

					{#if addError}
						<p class="form-error" role="alert">{addError}</p>
					{/if}

					<div class="add-form-actions">
						<button
							class="btn-secondary"
							type="button"
							onclick={resetAddForm}
							disabled={addSubmitting}
						>
							{m.cancel()}
						</button>
						<button
							class="btn-primary"
							type="submit"
							disabled={addSubmitting || !addProvider}
						>
							{addSubmitting ? m.settings_ai_adding() : m.settings_ai_add_provider()}
						</button>
					</div>
				</form>
			</section>
		{/if}

		<!-- ── Config list ──────────────────────────────────────────────────── -->
		{#if data.configs.length === 0 && !showAddForm}
			<div class="empty-state">
				<div class="empty-state__icon" aria-hidden="true">
					<svg
						width="40"
						height="40"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="1.5"
						stroke-linecap="round"
						stroke-linejoin="round"
					>
						<path
							d="M12 2a2 2 0 0 1 2 2c0 .74-.4 1.39-1 1.73V7h1a7 7 0 0 1 7 7h1a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1h-1v1a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-1H2a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1h1a7 7 0 0 1 7-7h1V5.73c-.6-.34-1-.99-1-1.73a2 2 0 0 1 2-2z"
						/>
						<circle cx="7.5" cy="14.5" r="1.5" /><circle cx="16.5" cy="14.5" r="1.5" />
					</svg>
				</div>
				<h2 class="empty-state__title">{m.settings_ai_empty_title()}</h2>
				<p class="empty-state__desc">
					{m.settings_ai_empty_desc()}
				</p>
				<button class="btn-primary" onclick={() => (showAddForm = true)}>
					{m.settings_ai_add_first()}
				</button>
			</div>
		{:else}
			<ul class="config-list" role="list">
				{#each data.configs as cfg (cfg.id)}
					{@const testState = testStates[cfg.id] ?? { status: 'idle' }}
					{@const isDeleting = deletingId === cfg.id}
					{@const isConfirmingDelete = confirmDeleteId === cfg.id}
					{@const cardError = actionError[cfg.id] ?? null}

					<li class="config-card">
						<div class="config-card__header">
							<div class="config-card__meta">
								<span class="config-label">{cfg.label}</span>
								<div class="config-badges">
									<span
										class="provider-badge provider-badge--{PROVIDER_COLORS[
											cfg.provider
										]}"
									>
										{PROVIDER_LABELS[cfg.provider]}
									</span>
									{#if cfg.isDefault}
										<span class="default-badge">
											{m.settings_ai_badge_default()}
										</span>
									{/if}
									{#if !cfg.hasKey && cfg.provider !== 'ollama'}
										<span
											class="no-key-badge"
											title={m.settings_ai_badge_no_key_title()}
										>
											{m.settings_ai_badge_no_key()}
										</span>
									{/if}
								</div>
							</div>

							<div class="config-card__actions">
								{#if !cfg.isDefault}
									<button
										class="btn-sm"
										onclick={() => setDefault(cfg.id)}
										disabled={isDeleting}
										title={m.settings_ai_set_default_title()}
									>
										{m.settings_ai_set_default_btn()}
									</button>
								{/if}

								<button
									class="btn-sm"
									onclick={() => testConnection(cfg.id)}
									disabled={testState.status === 'loading' || isDeleting}
									title={m.settings_ai_test_title()}
								>
									{testState.status === 'loading'
										? m.settings_ai_testing()
										: m.settings_ai_test()}
								</button>

								{#if isConfirmingDelete}
									<button
										class="btn-sm btn-sm--danger"
										onclick={() => deleteConfig(cfg.id)}
										disabled={isDeleting}
									>
										{m.settings_ai_confirm_delete()}
									</button>
									<button
										class="btn-sm"
										onclick={cancelDelete}
										disabled={isDeleting}
									>
										{m.cancel()}
									</button>
								{:else}
									<button
										class="btn-sm btn-sm--danger"
										onclick={() => deleteConfig(cfg.id)}
										disabled={isDeleting}
										title={m.settings_ai_delete_title()}
									>
										{isDeleting
											? m.settings_ai_deleting()
											: m.settings_developers_delete()}
									</button>
								{/if}
							</div>
						</div>

						<div class="config-card__details">
							<span class="config-detail">
								<span class="config-detail__key">
									{m.settings_ai_detail_model()}
								</span>
								<code class="config-detail__val">{cfg.model}</code>
							</span>
							{#if cfg.baseUrl}
								<span class="config-detail">
									<span class="config-detail__key">
										{m.settings_ai_detail_base_url()}
									</span>
									<code class="config-detail__val">{cfg.baseUrl}</code>
								</span>
							{/if}
							<span class="config-detail">
								<span class="config-detail__key">
									{m.settings_ai_detail_api_key()}
								</span>
								<span class="config-detail__val">
									{#if cfg.provider === 'ollama'}
										<span class="key-hint key-hint--na">
											{m.settings_ai_key_not_required()}
										</span>
									{:else if cfg.hasKey}
										<span class="key-hint key-hint--set">
											{m.settings_ai_key_configured()}
										</span>
									{:else}
										<span class="key-hint key-hint--missing">
											{m.settings_ai_key_not_set()}
										</span>
									{/if}
								</span>
							</span>
							<span class="config-detail">
								<span class="config-detail__key">
									{m.settings_ai_detail_max_tokens()}
								</span>
								<code class="config-detail__val">
									{cfg.maxTokens ?? m.settings_ai_max_tokens_default()}
								</code>
							</span>
						</div>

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
									stroke-width="2.5"
									stroke-linecap="round"
									aria-hidden="true"
								>
									<line x1="18" y1="6" x2="6" y2="18" /><line
										x1="6"
										y1="6"
										x2="18"
										y2="18"
									/>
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

	<!-- ════════════════════════════════════════════════════════════════════ -->
	<!-- IMAGE GENERATION SECTION                                             -->
	<!-- ════════════════════════════════════════════════════════════════════ -->
	<ImageConfigsSection configs={data.imageConfigs} availableProviders={data.imageProviders} />
</div>

<style>
	.ai-page {
		max-width: 720px;
		display: flex;
		flex-direction: column;
		gap: var(--space-6);
	}

	/* ── Text Models section ─────────────────────────────────────────────── */
	.text-section {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}

	.text-section__header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: var(--space-4);
		flex-wrap: wrap;
	}

	.text-section__text {
		flex: 1;
		min-width: 0;
	}

	.text-section__title-row {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		margin-bottom: var(--space-1);
	}

	.text-section__icon {
		color: var(--color-success, #10b981);
		flex-shrink: 0;
	}

	.text-section__title {
		margin: 0;
		font-size: var(--text-lg);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}

	.text-section__desc {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		max-width: 60ch;
	}

	/* Discriminator badge: identifies what each section/config-card holds. */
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

	.kind-badge--text {
		background: color-mix(in srgb, var(--color-success, #10b981) 14%, transparent);
		color: var(--color-success, #10b981);
	}

	/* ── Page header ─────────────────────────────────────────────────────── */
	.page-header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: var(--space-4);
		flex-wrap: wrap;
	}

	.page-header__text {
		flex: 1;
		min-width: 0;
	}

	.page-title {
		margin: 0 0 var(--space-1);
		font-size: var(--text-xl);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		line-height: var(--line-height-tight);
	}

	.page-desc {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}

	/* ── Shared buttons ──────────────────────────────────────────────────── */
	.btn-primary {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		min-height: var(--touch-target);
		padding: 0 var(--space-4);
		border: none;
		border-radius: var(--radius-md);
		background: var(--color-accent);
		color: #fff;
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		font-family: inherit;
		cursor: pointer;
		transition: opacity var(--transition-fast);
		white-space: nowrap;

		&:hover:not(:disabled) {
			opacity: 0.88;
		}

		&:focus-visible {
			outline: 2px solid var(--color-accent);
			outline-offset: 2px;
		}

		&:disabled {
			opacity: 0.5;
			cursor: not-allowed;
		}
	}

	.btn-secondary {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		min-height: var(--touch-target);
		padding: 0 var(--space-4);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-surface);
		color: var(--color-text);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		font-family: inherit;
		cursor: pointer;
		transition:
			background var(--transition-fast),
			border-color var(--transition-fast);

		&:hover:not(:disabled) {
			background: var(--color-bg-secondary);
		}

		&:focus-visible {
			outline: 2px solid var(--color-accent);
			outline-offset: 2px;
		}

		&:disabled {
			opacity: 0.5;
			cursor: not-allowed;
		}
	}

	.btn-sm {
		display: inline-flex;
		align-items: center;
		min-height: 32px;
		padding: 0 var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-surface);
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		font-weight: var(--font-weight-medium);
		font-family: inherit;
		cursor: pointer;
		transition:
			background var(--transition-fast),
			color var(--transition-fast),
			border-color var(--transition-fast);

		&:hover:not(:disabled) {
			background: var(--color-bg-secondary);
			color: var(--color-text);
		}

		&:focus-visible {
			outline: 2px solid var(--color-accent);
			outline-offset: 2px;
		}

		&:disabled {
			opacity: 0.5;
			cursor: not-allowed;
		}
	}

	.btn-sm--danger {
		border-color: color-mix(in srgb, var(--color-error, #e53e3e) 30%, transparent);
		color: var(--color-error, #e53e3e);

		&:hover:not(:disabled) {
			background: color-mix(in srgb, var(--color-error, #e53e3e) 8%, transparent);
			color: var(--color-error, #e53e3e);
			border-color: color-mix(in srgb, var(--color-error, #e53e3e) 50%, transparent);
		}
	}

	/* ── Shared fields ───────────────────────────────────────────────────── */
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
		box-sizing: border-box;
		min-height: var(--touch-target);
		padding: 0 var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg);
		color: var(--color-text);
		font-size: var(--text-sm);
		font-family: inherit;
		transition:
			border-color var(--transition-fast),
			box-shadow var(--transition-fast);

		&:focus-visible {
			outline: none;
			border-color: var(--color-accent);
			box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-accent) 25%, transparent);
		}

		&:disabled {
			opacity: 0.5;
			cursor: not-allowed;
		}
	}

	.field-input--stacked {
		margin-top: var(--space-2);
	}

	.field-hint {
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
	}

	.field-hint--error {
		color: var(--color-danger, #ef4444);
	}

	.btn-load-models {
		align-self: flex-start;
		margin-top: var(--space-1, 4px);
		padding: 4px 10px;
		border: 1px solid var(--color-border, #e5e7eb);
		border-radius: var(--radius-sm, 6px);
		background: transparent;
		color: var(--color-text-secondary, #6b7280);
		font-size: var(--text-xs);
		font-family: inherit;
		cursor: pointer;
		transition:
			background 0.1s,
			color 0.1s;
	}

	.btn-load-models:hover:not(:disabled) {
		background: var(--bg-hover, rgba(0, 0, 0, 0.04));
		color: var(--color-text-primary, #1a1a1a);
	}

	.btn-load-models:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.checkbox-label {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-sm);
		color: var(--color-text);
		cursor: pointer;
		min-height: var(--touch-target);

		& input[type='checkbox'] {
			width: 16px;
			height: 16px;
			cursor: pointer;
			accent-color: var(--color-accent);
			flex-shrink: 0;
		}
	}

	.form-error {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-error, #e53e3e);
	}

	/* ── Add form card ───────────────────────────────────────────────────── */
	.add-form-card {
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		padding: var(--space-6);
	}

	.add-form-title {
		margin: 0 0 var(--space-5);
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}

	.add-form {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}

	.add-form-actions {
		display: flex;
		gap: var(--space-3);
		flex-wrap: wrap;
		padding-top: var(--space-2);
	}

	/* ── Config list ─────────────────────────────────────────────────────── */
	.config-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}

	/* ── Config card ─────────────────────────────────────────────────────── */
	.config-card {
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		padding: var(--space-5) var(--space-6);
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	.config-card__header {
		display: flex;
		align-items: flex-start;
		gap: var(--space-4);
		flex-wrap: wrap;
	}

	.config-card__meta {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.config-label {
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.config-badges {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.config-card__actions {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-shrink: 0;
		flex-wrap: wrap;
	}

	/* ── Provider badge ──────────────────────────────────────────────────── */
	.provider-badge {
		display: inline-flex;
		align-items: center;
		padding: 2px var(--space-2);
		border-radius: var(--radius-sm);
		font-size: var(--text-xs);
		font-weight: var(--font-weight-semibold);
		white-space: nowrap;
	}

	.provider-badge--green {
		background: color-mix(in srgb, #22c55e 14%, transparent);
		color: #16a34a;
	}

	.provider-badge--orange {
		background: color-mix(in srgb, #f97316 14%, transparent);
		color: #c2410c;
	}

	.provider-badge--blue {
		background: color-mix(in srgb, #3b82f6 14%, transparent);
		color: #1d4ed8;
	}

	.provider-badge--purple {
		background: color-mix(in srgb, #a855f7 14%, transparent);
		color: #7e22ce;
	}

	.provider-badge--gray {
		background: var(--color-bg-secondary);
		color: var(--color-text-secondary);
	}

	:global(.dark) .provider-badge--green {
		background: color-mix(in srgb, #22c55e 18%, transparent);
		color: #4ade80;
	}

	:global(.dark) .provider-badge--orange {
		background: color-mix(in srgb, #f97316 18%, transparent);
		color: #fb923c;
	}

	:global(.dark) .provider-badge--blue {
		background: color-mix(in srgb, #3b82f6 18%, transparent);
		color: #60a5fa;
	}

	:global(.dark) .provider-badge--purple {
		background: color-mix(in srgb, #a855f7 18%, transparent);
		color: #c084fc;
	}

	.default-badge {
		display: inline-flex;
		align-items: center;
		padding: 2px var(--space-2);
		border-radius: var(--radius-sm);
		font-size: var(--text-xs);
		font-weight: var(--font-weight-semibold);
		background: color-mix(in srgb, var(--color-accent) 12%, transparent);
		color: var(--color-accent);
	}

	.no-key-badge {
		display: inline-flex;
		align-items: center;
		padding: 2px var(--space-2);
		border-radius: var(--radius-sm);
		font-size: var(--text-xs);
		font-weight: var(--font-weight-medium);
		background: color-mix(in srgb, var(--color-error, #e53e3e) 10%, transparent);
		color: var(--color-error, #e53e3e);
	}

	/* ── Config details row ──────────────────────────────────────────────── */
	.config-card__details {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-4);
		padding-top: var(--space-1);
		border-top: 1px solid var(--color-border);
	}

	.config-detail {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-sm);
	}

	.config-detail__key {
		color: var(--color-text-tertiary);
		font-size: var(--text-xs);
		text-transform: uppercase;
		letter-spacing: 0.04em;
		font-weight: var(--font-weight-semibold);
		white-space: nowrap;
	}

	.config-detail__val {
		color: var(--color-text);
		font-size: var(--text-sm);
		font-family: var(--font-mono, monospace);
		background: var(--color-bg-secondary);
		padding: 1px var(--space-1);
		border-radius: var(--radius-sm);
		max-width: 200px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.key-hint {
		font-size: var(--text-xs);
		font-family: inherit;
		font-weight: var(--font-weight-medium);
		padding: 1px var(--space-2);
		border-radius: var(--radius-sm);
	}

	.key-hint--set {
		background: color-mix(in srgb, #22c55e 12%, transparent);
		color: #16a34a;
	}

	.key-hint--missing {
		background: color-mix(in srgb, var(--color-error, #e53e3e) 10%, transparent);
		color: var(--color-error, #e53e3e);
	}

	.key-hint--na {
		background: var(--color-bg-secondary);
		color: var(--color-text-tertiary);
	}

	:global(.dark) .key-hint--set {
		background: color-mix(in srgb, #22c55e 18%, transparent);
		color: #4ade80;
	}

	/* ── Test result ─────────────────────────────────────────────────────── */
	.test-result {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		margin: 0;
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
	}

	.test-result--ok {
		color: #16a34a;
	}

	:global(.dark) .test-result--ok {
		color: #4ade80;
	}

	.test-result--error {
		color: var(--color-error, #e53e3e);
	}

	/* ── Delete warning ──────────────────────────────────────────────────── */
	.delete-warning {
		margin: 0;
		padding: var(--space-3) var(--space-4);
		font-size: var(--text-sm);
		color: var(--color-error, #e53e3e);
		background: color-mix(in srgb, var(--color-error, #e53e3e) 8%, transparent);
		border-radius: var(--radius-md);
		border: 1px solid color-mix(in srgb, var(--color-error, #e53e3e) 20%, transparent);
	}

	/* ── Empty state ─────────────────────────────────────────────────────── */
	.empty-state {
		display: flex;
		flex-direction: column;
		align-items: center;
		text-align: center;
		padding: var(--space-12) var(--space-6);
		gap: var(--space-4);
		border: 1px dashed var(--color-border);
		border-radius: var(--radius-lg);
		background: var(--color-bg-secondary);
	}

	.empty-state__icon {
		color: var(--color-text-tertiary);
		opacity: 0.7;
	}

	.empty-state__title {
		margin: 0;
		font-size: var(--text-lg);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}

	.empty-state__desc {
		margin: 0;
		max-width: 380px;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		line-height: var(--line-height-relaxed);
	}

	/* ── Mobile ──────────────────────────────────────────────────────────── */
	@media (max-width: 479px) {
		.add-form-card {
			padding: var(--space-4);
		}

		.config-card {
			padding: var(--space-4);
		}

		.config-card__header {
			flex-direction: column;
			gap: var(--space-3);
		}

		.config-card__actions {
			width: 100%;
		}

		.config-card__details {
			flex-direction: column;
			gap: var(--space-2);
		}

		.add-form-actions {
			flex-direction: column;
		}

		.add-form-actions .btn-primary,
		.add-form-actions .btn-secondary {
			width: 100%;
			justify-content: center;
		}
	}
</style>
