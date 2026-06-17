<script lang="ts">
	import { enhance } from '$app/forms';
	import type { PageData, ActionData } from './$types';
	import { passkeyStepUp } from '$lib/client/step-up';
	import * as m from '$lib/paraglide/messages.js';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	let showForm = $state(false);
	let providerType = $state<'oidc' | 'saml'>('oidc');

	// E2.6 step-up: when an action returns stepUpRequired, prompt for a code.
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
			// Cookie is set — reload so the admin can retry the action.
			location.reload();
		} else {
			const j = (await res.json().catch(() => ({}))) as { error?: string };
			stepUpError = j.error ?? m.identity_verification_failed();
			stepUpBusy = false;
		}
	}
	async function submitStepUpPasskey(): Promise<void> {
		stepUpBusy = true;
		stepUpError = null;
		if (await passkeyStepUp()) location.reload();
		else {
			stepUpError = m.identity_stepup_passkey_failed();
			stepUpBusy = false;
		}
	}
</script>

<svelte:head>
	<title>{m.identity_page_title()}</title>
</svelte:head>

<div class="idp-page">
	<h1 class="page-title">{m.identity_page_title()}</h1>
	<p class="page-desc">{m.identity_description()}</p>

	{#if form?.created}
		<p class="msg msg--ok" role="status">{m.identity_provider_created()}</p>
	{/if}
	{#if form?.deleted}
		<p class="msg msg--ok" role="status">{m.identity_provider_deleted()}</p>
	{/if}
	{#if form?.stepUpRequired}
		<div class="card stepup-box" role="alert">
			<p class="stepup-title">{m.identity_stepup_title()}</p>
			<p class="stepup-desc">{m.identity_stepup_desc()}</p>
			{#if stepUpError}
				<p class="msg msg--err">{stepUpError}</p>
			{/if}
			<div class="scim-create">
				<input
					class="field-input"
					bind:value={stepUpCode}
					inputmode="numeric"
					placeholder={m.identity_stepup_code_placeholder()}
					maxlength="20"
				/>
				<button
					type="button"
					class="btn-primary"
					onclick={submitStepUp}
					disabled={stepUpBusy || stepUpCode.trim().length < 6}
				>
					{stepUpBusy
						? m.identity_stepup_btn_verifying()
						: m.identity_stepup_btn_verify()}
				</button>
				<button
					type="button"
					class="btn-secondary"
					onclick={submitStepUpPasskey}
					disabled={stepUpBusy}
				>
					{m.identity_stepup_btn_passkey()}
				</button>
			</div>
		</div>
	{:else if form?.error}
		<p class="msg msg--err" role="alert">{form.error}</p>
	{/if}

	<div class="card">
		{#if data.providers.length === 0}
			<p class="empty">{m.identity_no_providers()}</p>
		{:else}
			<ul class="idp-list">
				{#each data.providers as p (p.id)}
					<li class="idp-row">
						<div class="idp-info">
							<span class="idp-name">{p.displayName}</span>
							<span class="idp-meta">
								<span class="badge">{p.type.toUpperCase()}</span>
								{#if p.enabled}
									<span class="badge badge--on">{m.identity_badge_enabled()}</span
									>
								{:else}
									<span class="badge badge--off"
										>{m.identity_badge_disabled()}</span
									>
								{/if}
								{#if p.allowedDomains?.length}
									{m.identity_domains_prefix({
										domains: p.allowedDomains.join(', '),
									})}
								{/if}
							</span>
						</div>
						<div class="idp-actions">
							<form method="POST" action="?/toggle" use:enhance>
								<input type="hidden" name="id" value={p.id} />
								<input
									type="hidden"
									name="enabled"
									value={p.enabled ? 'false' : 'true'}
								/>
								<button type="submit" class="btn-sm">
									{p.enabled ? m.identity_btn_disable() : m.identity_btn_enable()}
								</button>
							</form>
							<form method="POST" action="?/delete" use:enhance>
								<input type="hidden" name="id" value={p.id} />
								<button type="submit" class="btn-sm btn-danger"
									>{m.identity_btn_delete()}</button
								>
							</form>
						</div>
					</li>
				{/each}
			</ul>
		{/if}
	</div>

	<div class="card">
		{#if !showForm}
			<div class="add-row">
				<button
					type="button"
					class="btn-primary"
					onclick={() => {
						providerType = 'oidc';
						showForm = true;
					}}>{m.identity_btn_add_oidc()}</button
				>
				<button
					type="button"
					class="btn-sm"
					onclick={() => {
						providerType = 'saml';
						showForm = true;
					}}>{m.identity_btn_add_saml()}</button
				>
			</div>
		{:else if providerType === 'oidc'}
			<h2 class="card-title">{m.identity_oidc_heading()}</h2>
			<form method="POST" action="?/createOidc" use:enhance class="idp-form">
				<label class="field">
					<span class="field-label">{m.identity_oidc_field_display_name()}</span>
					<input
						class="field-input"
						name="displayName"
						placeholder="Acme Okta"
						required
					/>
				</label>
				<label class="field">
					<span class="field-label">{m.identity_oidc_field_issuer_url()}</span>
					<input
						class="field-input"
						name="issuer"
						type="url"
						placeholder="https://your-org.okta.com"
						required
					/>
				</label>
				<label class="field">
					<span class="field-label">{m.identity_oidc_field_client_id()}</span>
					<input class="field-input" name="clientId" required />
				</label>
				<label class="field">
					<span class="field-label">{m.identity_oidc_field_client_secret()}</span>
					<input class="field-input" name="clientSecret" type="password" required />
				</label>
				<label class="field">
					<span class="field-label">{m.identity_oidc_field_scope()}</span>
					<input class="field-input" name="scope" placeholder="openid email profile" />
				</label>
				<label class="field">
					<span class="field-label">{m.identity_oidc_field_allowed_domains()}</span>
					<input
						class="field-input"
						name="allowedDomains"
						placeholder="acme.com, acme.de"
					/>
				</label>
				<label class="check">
					<input type="hidden" name="enabled" value="false" />
					<input type="checkbox" name="enabled" value="true" />
					<span>{m.identity_btn_enable_immediately()}</span>
				</label>
				<div class="form-actions">
					<button type="button" class="btn-sm" onclick={() => (showForm = false)}>
						{m.identity_btn_cancel()}
					</button>
					<button type="submit" class="btn-primary"
						>{m.identity_btn_create_provider()}</button
					>
				</div>
			</form>
		{:else}
			<h2 class="card-title">{m.identity_saml_heading()}</h2>
			<p class="sp-hint">
				{@html m.identity_saml_sp_hint({
					metadataPath: '<code>/auth/saml/metadata</code>',
					acsPath: '<code>/auth/saml/acs</code>',
				})}
			</p>
			<form method="POST" action="?/createSaml" use:enhance class="idp-form">
				<label class="field">
					<span class="field-label">{m.identity_saml_field_display_name()}</span>
					<input
						class="field-input"
						name="displayName"
						placeholder="Acme SAML"
						required
					/>
				</label>
				<label class="field">
					<span class="field-label">{m.identity_saml_field_entity_id()}</span>
					<input
						class="field-input"
						name="idpEntityId"
						placeholder="https://idp.example.com/entity"
						required
					/>
				</label>
				<label class="field">
					<span class="field-label">{m.identity_saml_field_sso_url()}</span>
					<input
						class="field-input"
						name="idpSsoUrl"
						type="url"
						placeholder="https://idp.example.com/sso"
						required
					/>
				</label>
				<label class="field">
					<span class="field-label">{m.identity_saml_field_cert()}</span>
					<textarea
						class="field-input field-area"
						name="idpCertPem"
						rows="5"
						placeholder="-----BEGIN CERTIFICATE-----…"
						required
					></textarea>
				</label>
				<label class="field">
					<span class="field-label">{m.identity_saml_field_nameid_format()}</span>
					<select class="field-input" name="nameIdFormat">
						<option value="emailAddress">emailAddress</option>
						<option value="persistent">persistent</option>
						<option value="unspecified">unspecified</option>
					</select>
				</label>
				<label class="field">
					<span class="field-label">{m.identity_saml_field_email_attr()}</span>
					<input class="field-input" name="emailAttribute" placeholder="email" />
				</label>
				<label class="field">
					<span class="field-label">{m.identity_saml_field_allowed_domains()}</span>
					<input
						class="field-input"
						name="allowedDomains"
						placeholder="acme.com, acme.de"
					/>
				</label>
				<label class="check">
					<input type="hidden" name="enabled" value="false" />
					<input type="checkbox" name="enabled" value="true" />
					<span>{m.identity_btn_enable_immediately()}</span>
				</label>
				<div class="form-actions">
					<button type="button" class="btn-sm" onclick={() => (showForm = false)}>
						{m.identity_btn_cancel()}
					</button>
					<button type="submit" class="btn-primary"
						>{m.identity_btn_create_provider()}</button
					>
				</div>
			</form>
		{/if}
	</div>

	<h2 class="section-title">{m.identity_scim_heading()}</h2>
	<p class="page-desc">
		{@html m.identity_scim_description({
			scimBaseUrl: `<code class="inline-code">${data.scimBaseUrl}</code>`,
		})}
	</p>

	{#if form?.scimTokenCreated}
		<div class="card token-reveal" role="status">
			<p class="token-reveal__label">
				{@html m.identity_scim_token_created({
					name: `<strong>${form.scimTokenCreated.name}</strong>`,
				})}
			</p>
			<code class="token-value">{form.scimTokenCreated.token}</code>
		</div>
	{/if}
	{#if form?.scimTokenRevoked}
		<p class="msg msg--ok" role="status">{m.identity_scim_token_revoked()}</p>
	{/if}

	<div class="card">
		{#if data.scimTokens.length === 0}
			<p class="empty">{m.identity_scim_no_tokens()}</p>
		{:else}
			<ul class="idp-list">
				{#each data.scimTokens as t (t.id)}
					<li class="idp-row">
						<div class="idp-info">
							<span class="idp-name">{t.name}</span>
							<span class="idp-meta">
								<code class="inline-code">{t.tokenPrefix}…</code>
								{#if t.lastUsedAt}
									{m.identity_scim_last_used({
										date: new Date(t.lastUsedAt).toLocaleDateString(),
									})}
								{:else}
									{m.identity_scim_never_used()}
								{/if}
							</span>
						</div>
						<form method="POST" action="?/revokeScimToken" use:enhance>
							<input type="hidden" name="id" value={t.id} />
							<button type="submit" class="btn-sm btn-danger"
								>{m.identity_scim_btn_revoke()}</button
							>
						</form>
					</li>
				{/each}
			</ul>
		{/if}
		<form method="POST" action="?/createScimToken" use:enhance class="scim-create">
			<input
				class="field-input"
				name="name"
				placeholder={m.identity_scim_token_placeholder()}
			/>
			<button type="submit" class="btn-primary">{m.identity_scim_btn_create_token()}</button>
		</form>
	</div>
</div>

<style>
	.idp-page {
		max-width: 720px;
	}
	.section-title {
		margin: var(--space-8) 0 var(--space-2);
		font-size: var(--text-lg);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}
	.inline-code {
		font-family: var(--font-mono, monospace);
		font-size: var(--text-xs);
		background: var(--color-bg);
		padding: 0 var(--space-1);
		border-radius: var(--radius-sm);
	}
	.token-reveal {
		border-color: var(--color-accent);
	}
	.token-reveal__label {
		margin: 0 0 var(--space-2);
		font-size: var(--text-sm);
		color: var(--color-text);
	}
	.token-value {
		display: block;
		font-family: var(--font-mono, monospace);
		font-size: var(--text-xs);
		word-break: break-all;
		background: var(--color-bg);
		padding: var(--space-3);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border);
	}
	.scim-create {
		display: flex;
		gap: var(--space-3);
		margin-top: var(--space-4);
		flex-wrap: wrap;
	}
	.scim-create .field-input {
		flex: 1;
		min-width: 200px;
	}
	.add-row {
		display: flex;
		gap: var(--space-3);
		flex-wrap: wrap;
	}
	.stepup-box {
		border-color: var(--color-accent);
		margin-bottom: var(--space-4);
	}
	.stepup-title {
		margin: 0 0 var(--space-1);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}
	.stepup-desc {
		margin: 0 0 var(--space-3);
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}
	.sp-hint {
		margin: 0 0 var(--space-4);
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}
	.sp-hint code {
		font-family: var(--font-mono, monospace);
	}
	.field-area {
		min-height: auto;
		resize: vertical;
		font-family: var(--font-mono, monospace);
		font-size: var(--text-xs);
	}
	.page-title {
		margin: 0 0 var(--space-2);
		font-size: var(--text-xl);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}
	.page-desc {
		margin: 0 0 var(--space-6);
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}
	.card {
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		padding: var(--space-6);
		margin-bottom: var(--space-4);
	}
	.card-title {
		margin: 0 0 var(--space-4);
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}
	.empty {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-tertiary);
	}
	.idp-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	.idp-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		padding: var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
	}
	.idp-info {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		min-width: 0;
	}
	.idp-name {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text);
	}
	.idp-meta {
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}
	.badge {
		display: inline-block;
		padding: 0 var(--space-2);
		border-radius: var(--radius-sm);
		background: var(--color-bg);
		border: 1px solid var(--color-border);
		font-size: var(--text-xs);
	}
	.badge--on {
		color: var(--color-success);
		border-color: var(--color-success);
	}
	.badge--off {
		color: var(--color-text-tertiary);
	}
	.idp-actions {
		display: flex;
		gap: var(--space-2);
		flex-shrink: 0;
	}
	.idp-form {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}
	.field {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}
	.field-label {
		font-size: var(--text-xs);
		font-weight: 600;
		color: var(--color-text-secondary);
	}
	.field-input {
		min-height: 40px;
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg);
		color: var(--color-text);
		font-size: var(--text-sm);
	}
	.check {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-sm);
		color: var(--color-text);
	}
	.form-actions {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-3);
	}
	.msg {
		margin: 0 0 var(--space-4);
		font-size: var(--text-sm);
	}
	.msg--ok {
		color: var(--color-success);
	}
	.msg--err {
		color: var(--color-danger);
	}
	.btn-primary {
		min-height: 40px;
		padding: var(--space-2) var(--space-5);
		border: none;
		border-radius: var(--radius-md);
		background: var(--color-accent);
		color: var(--color-text-inverse);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		cursor: pointer;
	}
	.btn-sm {
		min-height: 36px;
		padding: var(--space-1) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-surface);
		color: var(--color-text);
		font-size: var(--text-xs);
		cursor: pointer;
	}
	.btn-danger {
		color: var(--color-danger);
		border-color: var(--color-danger);
	}
</style>
