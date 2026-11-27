<script lang="ts">
	import { enhance } from '$app/forms';
	import { refreshAll } from '$app/navigation';
	import * as m from '#lib/paraglide/messages.js';
	import { copyTextToClipboard } from '#lib/browser/clipboard.ts';
	import { toast } from '#lib/stores/toast.svelte.ts';
	import ApiKeyTransferControl from '#lib/components/settings/ApiKeyTransferControl.svelte';
	import IncomingApiKeyTransfers from '#lib/components/settings/IncomingApiKeyTransfers.svelte';
	import type { PageData, ActionData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	import { canClient } from '#lib/utils/can.ts';
	import { passkeyStepUp } from '#lib/client/step-up.ts';
	const isAdmin = $derived(canClient(data.capabilities ?? [], 'developer.webhook'));

	// E7: pending outgoing transfer per key (drives "transfer pending" + cancel).
	const outgoingByKey = $derived(
		new Map((data.outgoingTransfers ?? []).map((t) => [t.apiKeyId, t]))
	);

	// E2.6 step-up: prompt for a code when api-key creation needs re-verification.
	let stepUpCode = $state('');
	let stepUpBusy = $state(false);
	let stepUpError = $state<string | null>(null);
	async function submitStepUp(): Promise<void> {
		stepUpBusy = true;
		stepUpError = null;
		const res = await fetch('/api/auth.stepUp', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ code: stepUpCode.trim() }),
		});
		if (res.ok) {
			location.reload();
		} else {
			const j = (await res.json().catch(() => ({}))) as { error?: string };
			stepUpError = j.error ?? 'Verification failed';
			stepUpBusy = false;
		}
	}
	async function submitStepUpPasskey(): Promise<void> {
		stepUpBusy = true;
		stepUpError = null;
		if (await passkeyStepUp()) location.reload();
		else {
			stepUpError = 'Passkey verification failed or cancelled.';
			stepUpBusy = false;
		}
	}

	type ClientId = 'cursor' | 'claude';

	const clientTabs: { id: ClientId; label: () => string }[] = [
		{ id: 'cursor', label: () => m.mcp_client_tab_cursor() },
		{ id: 'claude', label: () => m.mcp_client_tab_claude() },
	];

	let activeClient = $state<ClientId>('cursor');

	const mcpCursorConfigJson = $derived(
		JSON.stringify(
			{
				mcpServers: {
					orimora: {
						url: data.mcpEndpoint,
						headers: {
							Authorization: 'Bearer YOUR_API_KEY',
						},
					},
				},
			},
			null,
			2
		)
	);

	const mcpClaudeConfigJson = $derived(
		JSON.stringify(
			{
				mcpServers: {
					orimora: {
						command: 'npx',
						args: [
							'-y',
							'mcp-remote',
							data.mcpEndpoint,
							'--header',
							'Authorization:${AUTH}',
						],
						env: {
							AUTH: 'Bearer YOUR_API_KEY',
						},
					},
				},
			},
			null,
			2
		)
	);

	const activeConfigJson = $derived(
		activeClient === 'claude' ? mcpClaudeConfigJson : mcpCursorConfigJson
	);

	async function copyMcpUrl(): Promise<void> {
		const ok = await copyTextToClipboard(data.mcpEndpoint);
		if (ok) toast.success(m.mcp_toast_copied());
		else toast.error(m.mcp_toast_copy_failed());
	}

	async function copyActiveConfig(): Promise<void> {
		const ok = await copyTextToClipboard(activeConfigJson);
		if (ok) toast.success(m.mcp_toast_copied());
		else toast.error(m.mcp_toast_copy_failed());
	}

	function onTabKeydown(event: KeyboardEvent): void {
		const currentIndex = clientTabs.findIndex((t) => t.id === activeClient);
		if (currentIndex < 0) return;
		let nextIndex: number | null = null;
		if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % clientTabs.length;
		else if (event.key === 'ArrowLeft')
			nextIndex = (currentIndex - 1 + clientTabs.length) % clientTabs.length;
		else if (event.key === 'Home') nextIndex = 0;
		else if (event.key === 'End') nextIndex = clientTabs.length - 1;
		if (nextIndex === null) return;
		const nextTab = clientTabs[nextIndex];
		if (!nextTab) return;
		event.preventDefault();
		activeClient = nextTab.id;
		const nextId = `mcp-tab-${nextTab.id}`;
		queueMicrotask(() => document.getElementById(nextId)?.focus());
	}

	async function copyApiKey(token: string): Promise<void> {
		const ok = await copyTextToClipboard(token);
		if (ok) toast.success(m.mcp_toast_copied());
		else toast.error(m.mcp_toast_copy_failed());
	}
</script>

<svelte:head>
	<title>{m.settings_developers_title()}</title>
</svelte:head>

<div class="dev-page">
	<h1 class="page-title">{m.settings_developers_heading()}</h1>

	<!-- ── API Keys ── -->
	<section class="card">
		<h2 class="card-title">{m.settings_developers_api_keys()}</h2>
		<p class="card-desc">
			{m.settings_developers_api_keys_desc()}
		</p>

		<form method="POST" action="?/createApiKey" use:enhance class="create-key-form">
			<div class="create-row">
				<input
					class="field-input flex-1"
					type="text"
					name="name"
					placeholder={m.settings_developers_key_placeholder()}
					maxlength="100"
					required
				/>
				<button class="btn-primary" type="submit">
					{m.settings_developers_generate_key()}
				</button>
			</div>
			<fieldset class="scope-picker">
				<legend class="scope-picker__legend">{m.settings_developers_permissions()}</legend>
				<div class="scope-picker__grid">
					{#each data.availableScopes as scope}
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
		</form>

		{#if form?.apiKeySuccess && form.newToken}
			<div class="secret-reveal" role="alert">
				<p class="secret-reveal__label">{m.settings_developers_copy_token()}</p>
				<code class="secret-reveal__value">{form.newToken}</code>
				<button
					class="btn-sm"
					type="button"
					onclick={() => void copyApiKey(form?.newToken ?? '')}
				>
					{m.settings_developers_copy()}
				</button>
			</div>
		{/if}
		{#if form?.stepUpRequired}
			<div class="stepup-box" role="alert">
				<p class="stepup-title">Re-verify your identity to create a key</p>
				{#if stepUpError}
					<p class="form-msg form-msg--error">{stepUpError}</p>
				{/if}
				<div class="stepup-row">
					<input
						class="stepup-input"
						bind:value={stepUpCode}
						inputmode="numeric"
						placeholder="6-digit code"
						maxlength="20"
					/>
					<button
						type="button"
						class="btn-primary"
						onclick={submitStepUp}
						disabled={stepUpBusy || stepUpCode.trim().length < 6}
					>
						{stepUpBusy ? 'Verifying…' : 'Verify & retry'}
					</button>
					<button
						type="button"
						class="btn-secondary"
						onclick={submitStepUpPasskey}
						disabled={stepUpBusy}
					>
						Use a passkey
					</button>
				</div>
			</div>
		{:else if form?.apiKeyError}
			<p class="form-msg form-msg--error" role="alert">{form.apiKeyError}</p>
		{/if}

		{#if data.apiKeys.length > 0}
			<ul class="item-list">
				{#each data.apiKeys as key (key.id)}
					<li class="item-row">
						<div class="item-info">
							<span class="item-name">{key.name}</span>
							<span class="item-mono">{key.keyPrefix}…</span>
							<span class="scope-badges">
								{#each key.scopes as scope}
									<span class="scope-badge">{scope}</span>
								{/each}
							</span>
							<span class="item-meta">
								{m.settings_developers_created({
									date: new Date(key.createdAt).toLocaleDateString(),
								})}
								{#if key.lastUsedAt}
									· {m.settings_developers_last_used({
										date: new Date(key.lastUsedAt).toLocaleDateString(),
									})}
								{:else}
									· {m.settings_developers_never_used()}
								{/if}
							</span>
						</div>
						<div class="item-actions">
							<a class="btn-sm" href="/settings/developers/scopes?keyId={key.id}">
								{m.api_scopes_configure()}
							</a>
							<ApiKeyTransferControl
								keyId={key.id}
								members={data.teamMembers}
								pendingOutgoing={outgoingByKey.get(key.id) ?? null}
								onChanged={refreshAll}
							/>
							<form method="POST" action="?/revokeApiKey" use:enhance>
								<input type="hidden" name="id" value={key.id} />
								<button class="btn-danger" type="submit">
									{m.settings_developers_revoke()}
								</button>
							</form>
						</div>
					</li>
				{/each}
			</ul>
		{:else}
			<p class="empty-hint">{m.settings_developers_no_keys()}</p>
		{/if}
	</section>

	<!-- ── Incoming API-key ownership transfers (E7) ── -->
	<IncomingApiKeyTransfers incoming={data.incomingTransfers} onChanged={refreshAll} />

	<!-- ── MCP Server (admin) ── -->
	{#if isAdmin}
		<section class="card">
			<h2 class="card-title">{m.mcp_settings_title()}</h2>
			<p class="card-desc">{m.mcp_settings_description()}</p>

			<form method="POST" action="?/toggleMcp" use:enhance class="mcp-toggle-form">
				<input type="hidden" name="enabled" value={data.mcpEnabled ? 'false' : 'true'} />
				<label class="toggle-row">
					<span class="toggle-label">{m.mcp_enabled_label()}</span>
					<button
						type="submit"
						class="toggle-btn"
						class:toggle-btn--active={data.mcpEnabled}
						aria-pressed={data.mcpEnabled}
						aria-label={m.mcp_enabled_label()}
					>
						<span class="toggle-knob"></span>
					</button>
				</label>
			</form>

			{#if data.mcpEnabled}
				<div class="mcp-endpoint">
					<span class="mcp-endpoint__label">{m.mcp_endpoint_label()}</span>
					<code class="mcp-endpoint__url">{data.mcpEndpoint}</code>
					<button class="btn-sm" type="button" onclick={() => void copyMcpUrl()}>
						{m.mcp_copy_endpoint()}
					</button>
				</div>

				<div class="mcp-clients">
					<h3 class="mcp-clients__title">{m.mcp_clients_heading()}</h3>
					<p class="mcp-clients__intro">{m.mcp_clients_intro()}</p>

					<div
						class="mcp-clients__tablist"
						role="tablist"
						aria-label={m.mcp_clients_heading()}
						tabindex="-1"
						onkeydown={onTabKeydown}
					>
						{#each clientTabs as tab (tab.id)}
							{@const selected = activeClient === tab.id}
							<button
								id={`mcp-tab-${tab.id}`}
								class="mcp-clients__tab"
								class:mcp-clients__tab--active={selected}
								type="button"
								role="tab"
								aria-selected={selected}
								aria-controls={`mcp-panel-${tab.id}`}
								tabindex={selected ? 0 : -1}
								onclick={() => (activeClient = tab.id)}
							>
								{tab.label()}
							</button>
						{/each}
					</div>

					{#if activeClient === 'cursor'}
						<div
							id="mcp-panel-cursor"
							class="mcp-clients__panel"
							role="tabpanel"
							aria-labelledby="mcp-tab-cursor"
						>
							<p class="mcp-clients__p">{m.mcp_cursor_intro()}</p>
							<p class="mcp-clients__p">{m.mcp_cursor_steps()}</p>
							<pre
								class="mcp-clients__pre"
								spellcheck="false">{mcpCursorConfigJson}</pre>
							<p class="mcp-clients__hint">{m.mcp_config_replace_hint()}</p>
							<button
								class="btn-sm"
								type="button"
								onclick={() => void copyActiveConfig()}
							>
								{m.mcp_copy_cursor_json()}
							</button>
						</div>
					{:else if activeClient === 'claude'}
						<div
							id="mcp-panel-claude"
							class="mcp-clients__panel"
							role="tabpanel"
							aria-labelledby="mcp-tab-claude"
						>
							<p class="mcp-clients__p">{m.mcp_claude_intro()}</p>
							<p class="mcp-clients__p">{m.mcp_claude_steps()}</p>
							<pre
								class="mcp-clients__pre"
								spellcheck="false">{mcpClaudeConfigJson}</pre>
							<p class="mcp-clients__hint">{m.mcp_config_replace_hint()}</p>
							<p class="mcp-clients__hint">{m.mcp_claude_bridge_hint()}</p>
							<button
								class="btn-sm"
								type="button"
								onclick={() => void copyActiveConfig()}
							>
								{m.mcp_copy_claude_json()}
							</button>
						</div>
					{/if}
				</div>
			{/if}

			{#if form?.mcpToggled}
				<p class="form-msg form-msg--success">{m.mcp_settings_saved()}</p>
			{/if}
		</section>

		<!-- ── Brain Collections (Karpathy-Brain shortcuts) ── -->
		{#if data.mcpEnabled}
			<section class="card">
				<h2 class="card-title">{m.mcp_brain_title()}</h2>
				<p class="card-desc">{m.mcp_brain_description()}</p>

				<form
					method="POST"
					action="?/updateBrainCollections"
					use:enhance
					class="brain-form"
				>
					<label class="field">
						<span class="field-label">{m.mcp_brain_inbox_label()}</span>
						<select
							name="inboxCollectionId"
							class="field-input"
							value={data.brainCollections.inboxCollectionId ?? ''}
						>
							<option value="">{m.mcp_brain_unset()}</option>
							{#each data.availableCollections as c (c.id)}
								<option value={c.id}>{(c.icon ?? '') + ' ' + c.name}</option>
							{/each}
						</select>
						<span class="field-hint">{m.mcp_brain_inbox_hint()}</span>
					</label>

					<label class="field">
						<span class="field-label">{m.mcp_brain_journal_label()}</span>
						<select
							name="journalCollectionId"
							class="field-input"
							value={data.brainCollections.journalCollectionId ?? ''}
						>
							<option value="">{m.mcp_brain_unset()}</option>
							{#each data.availableCollections as c (c.id)}
								<option value={c.id}>{(c.icon ?? '') + ' ' + c.name}</option>
							{/each}
						</select>
						<span class="field-hint">{m.mcp_brain_journal_hint()}</span>
					</label>

					<button type="submit" class="btn-primary btn-sm">
						{m.mcp_brain_save()}
					</button>

					{#if form?.brainSaved}
						<p class="form-msg form-msg--success">{m.mcp_brain_saved()}</p>
					{/if}
					{#if form?.brainError}
						<p class="form-msg form-msg--error">{form.brainError}</p>
					{/if}
				</form>
			</section>
		{/if}
	{/if}

	<!-- ── Authorized Apps (OAuth / MCP mobile) ── -->
	{#if data.canMcp && data.oauthEnabled}
		<section class="card">
			<h2 class="card-title">{m.settings_authorized_apps_title()}</h2>
			<p class="card-desc">{m.settings_authorized_apps_desc()}</p>

			{#if form?.authorizedAppRevoked}
				<p class="form-msg form-msg--success">{m.settings_authorized_apps_revoked()}</p>
			{/if}
			{#if form?.authorizedAppError}
				<p class="form-msg form-msg--error">{form.authorizedAppError}</p>
			{/if}

			{#if data.authorizedApps.length === 0}
				<p class="empty-hint">{m.settings_authorized_apps_empty()}</p>
			{:else}
				<ul class="authorized-apps">
					{#each data.authorizedApps as app (app.clientId)}
						<li class="authorized-app">
							<div class="authorized-app__info">
								<span class="authorized-app__name">{app.clientName}</span>
								<span class="authorized-app__meta">
									{app.scope} · {m.settings_authorized_apps_granted({
										date: new Date(app.grantedAt).toLocaleDateString(),
									})}
									{#if app.lastUsedAt}
										· {m.settings_authorized_apps_last_used({
											date: new Date(app.lastUsedAt).toLocaleDateString(),
										})}
									{/if}
								</span>
							</div>
							<form method="POST" action="?/revokeAuthorizedApp" use:enhance>
								<input type="hidden" name="clientId" value={app.clientId} />
								<button type="submit" class="btn-danger btn-sm">
									{m.settings_authorized_apps_revoke()}
								</button>
							</form>
						</li>
					{/each}
				</ul>
			{/if}
		</section>
	{/if}

	<!-- ── Webhooks (admin) ── -->
	{#if isAdmin}
		<section class="card">
			<h2 class="card-title">{m.settings_developers_webhooks()}</h2>
			<p class="card-desc">
				{m.settings_developers_webhooks_desc({ header: 'X-KB-Signature' })}
			</p>

			<form method="POST" action="?/createWebhook" use:enhance class="webhook-create">
				<div class="webhook-inputs">
					<input
						class="field-input flex-1"
						type="text"
						name="name"
						placeholder={m.settings_developers_webhook_name_placeholder()}
						maxlength="100"
						required
					/>
					<input
						class="field-input flex-1"
						type="url"
						name="url"
						placeholder={m.editor_dialog_url_placeholder()}
						required
					/>
				</div>
				<fieldset class="event-picker">
					<legend class="event-picker__legend">
						{m.settings_developers_subscribe_events()}
					</legend>
					<div class="event-picker__grid">
						{#each data.webhookEvents as evt}
							<label class="event-label">
								<input type="checkbox" name="events" value={evt} />
								<span>{evt}</span>
							</label>
						{/each}
					</div>
					<p class="event-picker__hint">
						{m.settings_developers_webhook_notification_hint()}
					</p>
				</fieldset>
				<button class="btn-primary" type="submit">
					{m.settings_developers_create_webhook()}
				</button>
			</form>

			{#if form?.webhookSuccess && form.webhookSecret}
				<div class="secret-reveal" role="alert">
					<p class="secret-reveal__label">{m.settings_developers_save_secret()}</p>
					<code class="secret-reveal__value">{form.webhookSecret}</code>
				</div>
			{/if}
			{#if form?.webhookError}
				<p class="form-msg form-msg--error" role="alert">{form.webhookError}</p>
			{/if}

			{#if data.webhooks.length > 0}
				<ul class="item-list">
					{#each data.webhooks as wh (wh.id)}
						<li class="item-row">
							<div class="item-info">
								<span class="item-name">{wh.name}</span>
								<span class="item-meta wh-url">{wh.url}</span>
								<span class="item-meta">
									{wh.events.join(', ')}
									{#if wh.lastDeliveryAt}
										· {m.settings_developers_last_delivery({
											date: new Date(wh.lastDeliveryAt).toLocaleDateString(),
										})}
									{/if}
								</span>
							</div>
							<div class="item-actions">
								<form method="POST" action="?/toggleWebhook" use:enhance>
									<input type="hidden" name="id" value={wh.id} />
									<input
										type="hidden"
										name="enabled"
										value={wh.enabled ? 'false' : 'true'}
									/>
									<button
										class="btn-sm {wh.enabled ? '' : 'btn-sm--primary'}"
										type="submit"
									>
										{wh.enabled
											? m.settings_developers_disable()
											: m.settings_developers_enable()}
									</button>
								</form>
								<form method="POST" action="?/deleteWebhook" use:enhance>
									<input type="hidden" name="id" value={wh.id} />
									<button class="btn-danger" type="submit">
										{m.settings_developers_delete()}
									</button>
								</form>
							</div>
						</li>
					{/each}
				</ul>
			{:else}
				<p class="empty-hint">{m.settings_developers_no_webhooks()}</p>
			{/if}
		</section>
	{/if}
</div>

<style>
	.dev-page {
		max-width: 720px;
		display: flex;
		flex-direction: column;
		gap: var(--space-6);
	}

	.page-title {
		margin: 0;
		font-size: var(--text-xl);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		line-height: var(--line-height-tight);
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

	.card-desc {
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		margin: 0 0 var(--space-4);
	}

	.card-desc code {
		font-size: var(--text-xs);
		background: var(--color-bg-secondary);
		padding: 2px var(--space-1);
		border-radius: var(--radius-sm);
	}

	/* ── Shared form elements ── */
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
	}

	.flex-1 {
		flex: 1;
		min-width: 0;
	}

	.create-key-form {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		margin-bottom: var(--space-4);
	}

	.create-row {
		display: flex;
		gap: var(--space-2);
		align-items: center;
		flex-wrap: wrap;
	}

	.scope-picker {
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		padding: var(--space-2) var(--space-3);
	}

	.scope-picker__legend {
		font-size: var(--text-sm);
		font-weight: 600;
		padding: 0 var(--space-1);
	}

	.scope-picker__grid {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-3);
		margin-top: var(--space-1);
	}

	.scope-label {
		display: flex;
		align-items: baseline;
		gap: var(--space-1);
		font-size: var(--text-sm);
		cursor: pointer;
		min-height: var(--touch-target);
		padding: var(--space-1) 0;
	}

	.scope-label__text {
		font-weight: 600;
		font-family: var(--font-mono);
		font-size: var(--text-xs);
		text-transform: uppercase;
	}

	.scope-label__desc {
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
	}

	.scope-badges {
		display: flex;
		gap: var(--space-1);
	}

	.scope-badge {
		display: inline-block;
		font-size: 10px;
		font-family: var(--font-mono);
		text-transform: uppercase;
		letter-spacing: 0.04em;
		padding: 1px var(--space-1);
		border-radius: var(--radius-sm);
		background: var(--color-bg-secondary);
		border: 1px solid var(--color-border);
		color: var(--color-text-secondary);
	}

	.btn-primary {
		padding: var(--space-2) var(--space-5);
		border: none;
		border-radius: var(--radius-md);
		background: var(--color-accent);
		color: var(--color-text-inverse);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		font-family: inherit;
		cursor: pointer;
		min-height: var(--touch-target);
		white-space: nowrap;
		transition: filter var(--transition-fast);

		&:hover {
			filter: brightness(1.05);
		}

		&:focus-visible {
			outline: 2px solid var(--color-accent);
			outline-offset: 2px;
		}
	}

	.btn-sm {
		box-sizing: border-box;
		min-height: var(--touch-target);
		min-width: var(--touch-target);
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg);
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		cursor: pointer;
		font-family: inherit;
		transition:
			background var(--transition-fast),
			border-color var(--transition-fast),
			color var(--transition-fast);

		/* Hover stays distinct from the surrounding .item-row (which uses
		   --color-bg-secondary). Mixing accent into the surface gives a
		   visible affordance in both light and dark themes. */
		&:hover {
			background: color-mix(in srgb, var(--color-accent) 8%, var(--color-bg));
			border-color: color-mix(in srgb, var(--color-accent) 30%, var(--color-border));
			color: var(--color-text);
		}

		&:focus-visible {
			outline: 2px solid var(--color-accent);
			outline-offset: 2px;
		}
	}

	.btn-sm--primary {
		background: var(--color-accent);
		color: var(--color-text-inverse);
		border-color: var(--color-accent);

		&:hover {
			filter: brightness(1.05);
		}
	}

	.btn-danger {
		box-sizing: border-box;
		min-height: var(--touch-target);
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: transparent;
		font-size: var(--text-sm);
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

		&:focus-visible {
			outline: 2px solid var(--color-danger);
			outline-offset: 2px;
		}
	}

	/* ── Secret reveal ── */
	.secret-reveal {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-3);
		background: var(--color-warning-subtle);
		border: 1px solid color-mix(in srgb, var(--color-warning) 35%, transparent);
		border-radius: var(--radius-md);
		margin: var(--space-3) 0;
	}

	.secret-reveal__label {
		width: 100%;
		font-size: var(--text-sm);
		font-weight: var(--font-weight-semibold);
		color: var(--color-warning);
		margin: 0;
	}

	.secret-reveal__value {
		flex: 1;
		font-family: var(--font-mono);
		font-size: var(--text-xs);
		word-break: break-all;
		background: var(--color-bg-secondary);
		padding: var(--space-2);
		border-radius: var(--radius-sm);
	}

	.form-msg {
		font-size: var(--text-sm);
		margin: var(--space-2) 0;
	}

	.stepup-box {
		margin: var(--space-3) 0;
		padding: var(--space-4);
		border: 1px solid var(--color-accent);
		border-radius: var(--radius-md);
	}
	.stepup-title {
		margin: 0 0 var(--space-2);
		font-weight: var(--font-weight-semibold);
	}
	.stepup-row {
		display: flex;
		gap: var(--space-3);
		flex-wrap: wrap;
	}
	.stepup-input {
		flex: 1;
		min-width: 160px;
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		background: var(--color-bg);
		color: var(--color-text);
		font-size: var(--text-sm);
		font-family: inherit;
	}

	.form-msg--error {
		color: var(--color-danger);
	}

	/* ── Item list (keys + webhooks) ── */
	.item-list {
		list-style: none;
		padding: 0;
		margin: var(--space-3) 0 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.item-row {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-2) var(--space-3);
		background: var(--color-bg-secondary);
		border-radius: var(--radius-md);
		flex-wrap: wrap;
	}

	.item-info {
		flex: 1;
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: var(--space-2);
		min-width: 0;
	}

	.item-name {
		font-weight: 600;
		font-size: 0.9rem;
	}

	.item-mono {
		font-family: monospace;
		font-size: 12px;
		color: var(--color-text-tertiary);
	}

	.item-meta {
		width: 100%;
		font-size: 12px;
		color: var(--color-text-tertiary);
	}

	.wh-url {
		word-break: break-all;
	}

	.item-actions {
		display: flex;
		gap: var(--space-2);
		align-items: center;
		flex-shrink: 0;
	}

	.empty-hint {
		margin: var(--space-3) 0;
		font-size: var(--text-sm);
		color: var(--color-text-tertiary);
	}

	/* ── Authorized Apps ── */
	.authorized-apps {
		list-style: none;
		margin: var(--space-3) 0 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.authorized-app {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		padding: var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
	}

	.authorized-app__info {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		min-width: 0;
	}

	.authorized-app__name {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text);
	}

	.authorized-app__meta {
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}

	/* ── Webhook create form ── */
	.webhook-create {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		margin-bottom: var(--space-4);
	}

	.webhook-inputs {
		display: flex;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.event-picker {
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		padding: var(--space-3);
	}

	.event-picker__legend {
		font-size: var(--text-sm);
		font-weight: 600;
		padding: 0 var(--space-1);
	}

	.event-picker__grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 200px), 1fr));
		gap: var(--space-2);
		margin-top: var(--space-2);
	}

	.event-picker__hint {
		margin: var(--space-3) 0 0;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		line-height: var(--line-height-snug, 1.4);
	}

	.event-label {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-sm);
		font-family: var(--font-mono);
		cursor: pointer;
		min-height: var(--touch-target);
	}

	/* ── MCP toggle ── */
	.mcp-toggle-form {
		margin-bottom: var(--space-4);
	}

	.toggle-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		min-height: var(--touch-target);
		cursor: pointer;
	}

	.toggle-label {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
	}

	.toggle-btn {
		position: relative;
		width: 48px;
		height: 28px;
		border-radius: 14px;
		border: 2px solid var(--color-border-strong);
		background: var(--color-bg-secondary);
		cursor: pointer;
		padding: 0;
		transition:
			background var(--transition-fast),
			border-color var(--transition-fast);
	}

	.toggle-btn--active {
		background: var(--color-accent);
		border-color: var(--color-accent);
	}

	.toggle-knob {
		position: absolute;
		top: 2px;
		left: 2px;
		width: 20px;
		height: 20px;
		border-radius: 50%;
		background: white;
		transition: transform var(--transition-fast);
		box-shadow: 0 1px 3px rgb(0 0 0 / 15%);
	}

	.toggle-btn--active .toggle-knob {
		transform: translateX(20px);
	}

	.mcp-endpoint {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-3);
		background: var(--color-bg-secondary);
		border-radius: var(--radius-md);
	}

	.mcp-endpoint__label {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text-secondary);
	}

	.mcp-endpoint__url {
		flex: 1;
		font-family: var(--font-mono);
		font-size: var(--text-xs);
		word-break: break-all;
	}

	.mcp-clients {
		margin-top: var(--space-5);
		padding-top: var(--space-4);
		border-top: 1px solid var(--color-border);
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	.mcp-clients__title {
		margin: 0;
		font-size: var(--text-sm);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}

	.mcp-clients__intro {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		line-height: var(--line-height-relaxed);
	}

	.mcp-clients__tablist {
		display: flex;
		gap: var(--space-1);
		overflow-x: auto;
		-webkit-overflow-scrolling: touch;
		scrollbar-width: none;
		border-bottom: 1px solid var(--color-border);
		margin-top: var(--space-1);
	}

	.mcp-clients__tablist::-webkit-scrollbar {
		display: none;
	}

	.mcp-clients__tab {
		box-sizing: border-box;
		min-height: var(--touch-target);
		padding: var(--space-2) var(--space-4);
		border: none;
		background: transparent;
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		font-family: inherit;
		cursor: pointer;
		border-bottom: 2px solid transparent;
		border-radius: var(--radius-sm) var(--radius-sm) 0 0;
		white-space: nowrap;
		transition:
			color var(--transition-fast),
			border-color var(--transition-fast),
			background var(--transition-fast);

		&:hover {
			color: var(--color-text);
			background: var(--color-bg-secondary);
		}

		&:focus-visible {
			outline: 2px solid var(--color-accent);
			outline-offset: -2px;
		}
	}

	.mcp-clients__tab--active {
		color: var(--color-text);
		border-bottom-color: var(--color-accent);
	}

	.mcp-clients__panel {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		padding-top: var(--space-3);
	}

	.mcp-clients__p {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		line-height: var(--line-height-relaxed);
	}

	.mcp-clients__pre {
		margin: 0;
		padding: var(--space-3);
		background: var(--color-bg);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		font-family: var(--font-mono);
		font-size: 11px;
		line-height: 1.45;
		overflow-x: auto;
		-webkit-overflow-scrolling: touch;
		white-space: pre-wrap;
		word-break: break-word;
	}

	.mcp-clients__hint {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
	}

	.form-msg--success {
		color: var(--color-success);
	}
</style>
