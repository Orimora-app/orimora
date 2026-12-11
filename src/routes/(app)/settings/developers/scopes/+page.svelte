<script lang="ts">
	import { goto, refreshAll } from '$app/navigation';
	import * as m from '#lib/paraglide/messages.js';
	import type { PageData } from './$types';
	import type { ApiKeyAccessLevel } from '#lib/server/db/schema/api-keys.ts';
	import ApiKeyPicker from '#lib/components/settings/ApiKeyPicker.svelte';
	import StepUpInline from '#lib/components/settings/StepUpInline.svelte';

	const FORBIDDEN = 403;
	const STEP_UP_CODES = ['step_up_required', 'step_up_factor_required'];

	let { data }: { data: PageData } = $props();

	let saving = $state(false);
	let saveStatus = $state<'idle' | 'saved' | 'error'>('idle');

	const selectedKey = $derived(data.selectedKey);
	const collections = $derived(data.collections);

	let restrictedMode = $state(data.selectedKey?.restrictedMode ?? false);
	let collectionScopes = $state<Map<string, ApiKeyAccessLevel>>(new Map());
	let documentOverrides = $state<Array<{ documentId: string; access: ApiKeyAccessLevel }>>([]);
	let unavailableGrantCount = $state(0);
	/** The change that waits for re-verification, if any. */
	let interrupted = $state<(() => Promise<void>) | null>(null);

	$effect(() => {
		restrictedMode = data.selectedKey?.restrictedMode ?? false;
		const map = new Map<string, ApiKeyAccessLevel>();
		for (const s of data.collectionScopes) {
			map.set(s.collectionId, s.access as ApiKeyAccessLevel);
		}
		collectionScopes = map;
		unavailableGrantCount = data.unavailableGrantCount;
		documentOverrides = (data.documentOverrides ?? []).map((d) => ({
			documentId: d.documentId,
			access: d.access as ApiKeyAccessLevel,
		}));
	});

	function getCollectionAccess(collectionId: string): ApiKeyAccessLevel {
		return collectionScopes.get(collectionId) ?? 'none';
	}

	function setCollectionAccess(collectionId: string, access: ApiKeyAccessLevel) {
		const next = new Map(collectionScopes);
		next.set(collectionId, access);
		collectionScopes = next;
	}

	/** Sends a change; `reverify` when the server first wants a step-up (E2.6). */
	async function post(url: string, body: unknown): Promise<'done' | 'reverify'> {
		const res = await fetch(url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(body),
		});
		if (res.ok) return 'done';
		if (res.status === FORBIDDEN) {
			const answer = (await res.json().catch(() => ({}))) as { code?: string };
			if (answer.code && STEP_UP_CODES.includes(answer.code)) return 'reverify';
		}
		throw new Error(`${res.status}`);
	}

	/**
	 * Saves one change. If the server asks for re-verification the change is
	 * kept and sent again once the prompt succeeds.
	 */
	async function change(url: string, body: unknown, applied?: () => void) {
		saving = true;
		saveStatus = 'idle';
		try {
			if ((await post(url, body)) === 'reverify') {
				interrupted = () => change(url, body, applied);
				return;
			}
			applied?.();
			saveStatus = 'saved';
		} catch {
			saveStatus = 'error';
		} finally {
			saving = false;
		}
	}

	function resume() {
		const again = interrupted;
		interrupted = null;
		void again?.();
	}

	function toggleRestrictedMode() {
		if (!selectedKey) return;
		const next = !restrictedMode;
		return change(
			'/api/apiKeys.setRestrictedMode',
			{ keyId: selectedKey.id, restrictedMode: next },
			() => (restrictedMode = next)
		);
	}

	function saveCollectionScopes() {
		if (!selectedKey) return;
		const scopes = [...collectionScopes.entries()]
			.filter(([, access]) => access !== 'none')
			.map(([collectionId, access]) => ({ collectionId, access }));
		// The full set replaces what is stored, which drops unavailable grants.
		return change(
			'/api/apiKeys.setCollectionScopes',
			{ keyId: selectedKey.id, scopes },
			() => (unavailableGrantCount = 0)
		);
	}

	function saveDocumentOverride(documentId: string, access: ApiKeyAccessLevel) {
		if (!selectedKey) return;
		return change('/api/apiKeys.setDocumentOverride', {
			keyId: selectedKey.id,
			documentId,
			access,
		});
	}

	function removeOverride(documentId: string) {
		if (!selectedKey) return;
		return change(
			'/api/apiKeys.removeDocumentOverride',
			{ keyId: selectedKey.id, documentId },
			() => (documentOverrides = documentOverrides.filter((o) => o.documentId !== documentId))
		);
	}

	const ACCESS_OPTIONS: Array<{ value: ApiKeyAccessLevel; label: () => string }> = [
		{ value: 'none', label: () => m.api_scopes_access_none() },
		{ value: 'read', label: () => m.api_scopes_access_read() },
		{ value: 'read_write', label: () => m.api_scopes_access_read_write() },
	];
</script>

<svelte:head>
	<title>{m.api_scopes_heading()}</title>
</svelte:head>

<div class="scopes-page">
	<a class="back-link" href="/settings/developers">{m.api_scopes_back()}</a>

	<h1 class="page-title">{m.api_scopes_heading()}</h1>
	<p class="page-desc">{m.api_scopes_desc()}</p>

	{#if !selectedKey}
		<section class="card">
			<h2 class="card-title">Select an API Key</h2>
			{#if data.apiKeys.length === 0}
				<p class="empty-hint">{m.settings_developers_no_keys()}</p>
			{:else}
				<ApiKeyPicker keys={data.apiKeys} />
			{/if}
		</section>
	{:else}
		<div class="key-header">
			<span class="key-badge">{m.api_scopes_key_label({ name: selectedKey.name })}</span>
			{#if saving}
				<span class="save-indicator save-indicator--saving">{m.api_scopes_saving()}</span>
			{:else if saveStatus === 'saved'}
				<span class="save-indicator save-indicator--saved">{m.api_scopes_saved()}</span>
			{:else if saveStatus === 'error'}
				<span class="save-indicator save-indicator--error">
					{m.api_scopes_save_error()}
				</span>
			{/if}
		</div>

		{#if interrupted}
			<StepUpInline factors={data.stepUpFactors} onverified={resume} />
		{/if}

		<section class="card">
			<label class="toggle-row">
				<input
					type="checkbox"
					checked={restrictedMode}
					onchange={(e) => {
						// Shows the stored state until the change is confirmed.
						e.currentTarget.checked = restrictedMode;
						toggleRestrictedMode();
					}}
					disabled={saving}
				/>
				<div>
					<span class="toggle-label">{m.api_scopes_restricted_mode()}</span>
					<span class="toggle-desc">{m.api_scopes_restricted_mode_desc()}</span>
				</div>
			</label>
		</section>

		{#if !restrictedMode}
			<section class="card hint-card">
				<p class="hint-text">{m.api_scopes_unrestricted_hint()}</p>
			</section>
		{:else}
			<section class="card">
				<h2 class="card-title">{m.api_scopes_collections_title()}</h2>
				{#if unavailableGrantCount > 0}
					<p class="card-desc" role="status">
						{m.api_scopes_unavailable_grants({ count: unavailableGrantCount })}
					</p>
				{/if}
				{#if collections.length === 0}
					<p class="empty-hint">{m.api_scopes_no_collections()}</p>
				{:else}
					<ul class="collection-list">
						{#each collections as col (col.id)}
							<li class="collection-row">
								<span class="collection-icon">{col.icon ?? '📁'}</span>
								<span class="collection-name">{col.name}</span>
								<select
									class="access-select"
									value={getCollectionAccess(col.id)}
									onchange={(e) => {
										setCollectionAccess(
											col.id,
											(e.target as HTMLSelectElement)
												.value as ApiKeyAccessLevel
										);
										saveCollectionScopes();
									}}
									disabled={saving}
								>
									{#each ACCESS_OPTIONS as opt}
										<option value={opt.value}>{opt.label()}</option>
									{/each}
								</select>
							</li>
						{/each}
					</ul>
				{/if}
			</section>

			<section class="card">
				<h2 class="card-title">{m.api_scopes_doc_overrides_title()}</h2>
				<p class="card-desc">{m.api_scopes_doc_overrides_desc()}</p>

				{#if documentOverrides.length === 0}
					<p class="empty-hint">{m.api_scopes_no_overrides()}</p>
				{:else}
					<ul class="override-list">
						{#each documentOverrides as override (override.documentId)}
							<li class="override-row">
								<span class="override-id" title={override.documentId}>
									{override.documentId.slice(0, 8)}…
								</span>
								<select
									class="access-select"
									value={override.access}
									onchange={(e) => {
										const access = (e.target as HTMLSelectElement)
											.value as ApiKeyAccessLevel;
										override.access = access;
										saveDocumentOverride(override.documentId, access);
									}}
									disabled={saving}
								>
									{#each ACCESS_OPTIONS as opt}
										<option value={opt.value}>{opt.label()}</option>
									{/each}
								</select>
								<button
									class="btn-remove"
									type="button"
									onclick={() => removeOverride(override.documentId)}
									disabled={saving}
								>
									{m.api_scopes_remove_override()}
								</button>
							</li>
						{/each}
					</ul>
				{/if}
			</section>
		{/if}
	{/if}
</div>

<style>
	.scopes-page {
		max-width: 720px;
		display: flex;
		flex-direction: column;
		gap: var(--space-5);
	}

	.back-link {
		font-size: var(--text-sm);
		color: var(--color-accent);
		text-decoration: none;
		min-height: var(--touch-target);
		display: inline-flex;
		align-items: center;

		&:hover {
			text-decoration: underline;
		}
	}

	.page-title {
		margin: 0;
		font-size: var(--text-xl);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}

	.page-desc {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}

	.card {
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		padding: var(--space-5) var(--space-6);
	}

	.card-title {
		margin: 0 0 var(--space-2);
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}

	.card-desc {
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		margin: 0 0 var(--space-3);
	}

	.key-header {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		flex-wrap: wrap;
	}

	.key-badge {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		background: var(--color-bg-secondary);
		padding: var(--space-1) var(--space-3);
		border-radius: var(--radius-md);
		font-family: var(--font-mono);
	}

	.save-indicator {
		font-size: var(--text-xs);
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-sm);
	}

	.save-indicator--saving {
		color: var(--color-text-secondary);
	}

	.save-indicator--saved {
		color: var(--color-success);
	}

	.save-indicator--error {
		color: var(--color-danger);
	}

	.toggle-row {
		display: flex;
		align-items: flex-start;
		gap: var(--space-3);
		cursor: pointer;
		min-height: var(--touch-target);
	}

	.toggle-row input[type='checkbox'] {
		margin-top: 2px;
		width: 18px;
		height: 18px;
		flex-shrink: 0;
	}

	.toggle-label {
		display: block;
		font-size: var(--text-sm);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}

	.toggle-desc {
		display: block;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		margin-top: 2px;
	}

	.hint-card {
		background: var(
			--color-warning-subtle,
			color-mix(in srgb, var(--color-warning) 8%, var(--color-surface))
		);
	}

	.hint-text {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}

	.collection-list {
		list-style: none;
		padding: 0;
		margin: var(--space-3) 0 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.collection-row {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md);
		min-height: var(--touch-target);

		&:hover {
			background: var(--color-bg-secondary);
		}
	}

	.collection-icon {
		font-size: var(--text-base);
		flex-shrink: 0;
		width: 24px;
		text-align: center;
	}

	.collection-name {
		flex: 1;
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.access-select {
		min-height: 36px;
		padding: var(--space-1) var(--space-2);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg);
		color: var(--color-text);
		font-size: var(--text-xs);
		font-family: inherit;
		cursor: pointer;
		flex-shrink: 0;

		&:focus-visible {
			outline: 2px solid var(--color-accent);
			outline-offset: 1px;
		}
	}

	.override-list {
		list-style: none;
		padding: 0;
		margin: var(--space-3) 0 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.override-row {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-2) var(--space-3);
		background: var(--color-bg-secondary);
		border-radius: var(--radius-md);
		min-height: var(--touch-target);
	}

	.override-id {
		font-family: var(--font-mono);
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
		flex: 1;
		min-width: 0;
	}

	.btn-remove {
		min-height: 36px;
		padding: var(--space-1) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: transparent;
		font-size: var(--text-xs);
		color: var(--color-danger);
		cursor: pointer;
		font-family: inherit;
		transition:
			background var(--transition-fast),
			border-color var(--transition-fast);

		&:hover {
			background: color-mix(in srgb, var(--color-danger) 8%, transparent);
			border-color: var(--color-danger);
		}
	}

	.empty-hint {
		margin: var(--space-3) 0;
		font-size: var(--text-sm);
		color: var(--color-text-tertiary);
	}

	@media (max-width: 767px) {
		.card {
			padding: var(--space-4);
		}

		.collection-row {
			flex-wrap: wrap;
		}

		.access-select {
			width: 100%;
		}

		.override-row {
			flex-wrap: wrap;
		}
	}
</style>
