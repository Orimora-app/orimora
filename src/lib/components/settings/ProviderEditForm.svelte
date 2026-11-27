<script lang="ts" module>
	interface OidcSettings {
		issuer: string;
		clientId: string;
		scope?: string;
	}
	interface SamlSettings {
		idpEntityId: string;
		idpSsoUrl: string;
		idpCertPem: string;
		nameIdFormat?: string;
		emailAttribute?: string;
	}
	export interface EditableProvider {
		id: string;
		type: 'oidc' | 'saml';
		displayName: string;
		allowedDomains: string[] | null;
		autoProvision: boolean;
		defaultGroup: string;
		config: OidcSettings | SamlSettings;
	}
</script>

<script lang="ts">
	/**
	 * Identity provider list: the form that edits one existing provider. Posts to
	 * the page's `?/update` action. The client secret is never sent to the
	 * browser; leaving its field empty keeps the stored one.
	 */
	import { enhance } from '$app/forms';
	import { m } from '#lib/paraglide/messages.js';
	import ProviderAccessFields from './ProviderAccessFields.svelte';

	interface Props {
		provider: EditableProvider;
		/** Called when the form should close: after a successful save, or on cancel. */
		onclose: () => void;
	}

	let { provider, onclose }: Props = $props();

	const NAME_ID_FORMATS = ['emailAddress', 'persistent', 'unspecified'];
	let saving = $state(false);
</script>

<form
	method="POST"
	action="?/update"
	class="edit-form"
	data-testid="provider-edit-form"
	use:enhance={() => {
		saving = true;
		return async ({ result, update }) => {
			await update({ reset: false });
			saving = false;
			if (result.type === 'success' && result.data?.updated) onclose();
		};
	}}
>
	<input type="hidden" name="id" value={provider.id} />
	<label class="field">
		<span class="field-label">{m.identity_oidc_field_display_name()}</span>
		<input class="field-input" name="displayName" value={provider.displayName} required />
	</label>

	{#if provider.type === 'oidc'}
		{@const config = provider.config as OidcSettings}
		<label class="field">
			<span class="field-label">{m.identity_oidc_field_issuer_url()}</span>
			<input class="field-input" name="issuer" type="url" value={config.issuer} required />
			<span class="field-hint">{m.identity_edit_issuer_hint()}</span>
		</label>
		<label class="field">
			<span class="field-label">{m.identity_oidc_field_client_id()}</span>
			<input class="field-input" name="clientId" value={config.clientId} required />
		</label>
		<label class="field">
			<span class="field-label">{m.identity_oidc_field_client_secret()}</span>
			<input class="field-input" name="clientSecret" type="password" autocomplete="off" />
			<span class="field-hint">{m.identity_edit_secret_hint()}</span>
		</label>
		<label class="field">
			<span class="field-label">{m.identity_oidc_field_scope()}</span>
			<input
				class="field-input"
				name="scope"
				placeholder="openid email profile"
				value={config.scope ?? ''}
			/>
		</label>
	{:else}
		{@const config = provider.config as SamlSettings}
		<label class="field">
			<span class="field-label">{m.identity_saml_field_entity_id()}</span>
			<input class="field-input" name="idpEntityId" value={config.idpEntityId} required />
			<span class="field-hint">{m.identity_edit_issuer_hint()}</span>
		</label>
		<label class="field">
			<span class="field-label">{m.identity_saml_field_sso_url()}</span>
			<input
				class="field-input"
				name="idpSsoUrl"
				type="url"
				value={config.idpSsoUrl}
				required
			/>
		</label>
		<label class="field">
			<span class="field-label">{m.identity_saml_field_cert()}</span>
			<textarea class="field-input field-area" name="idpCertPem" rows="5" required
				>{config.idpCertPem}</textarea
			>
		</label>
		<label class="field">
			<span class="field-label">{m.identity_saml_field_nameid_format()}</span>
			<select class="field-input" name="nameIdFormat">
				{#each NAME_ID_FORMATS as format (format)}
					<option
						value={format}
						selected={format === (config.nameIdFormat ?? 'emailAddress')}
					>
						{format}
					</option>
				{/each}
			</select>
		</label>
		<label class="field">
			<span class="field-label">{m.identity_saml_field_email_attr()}</span>
			<input
				class="field-input"
				name="emailAttribute"
				placeholder="email"
				value={config.emailAttribute ?? ''}
			/>
		</label>
	{/if}

	<ProviderAccessFields
		allowedDomains={provider.allowedDomains}
		autoProvision={provider.autoProvision}
		defaultGroup={provider.defaultGroup}
		showEnable={false}
	/>

	<div class="form-actions">
		<button type="button" class="btn" onclick={onclose} disabled={saving}>
			{m.identity_btn_cancel()}
		</button>
		<button type="submit" class="btn btn--primary" disabled={saving}>
			{m.identity_btn_save_provider()}
		</button>
	</div>
</form>

<style>
	.edit-form {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
		inline-size: 100%;
		padding-block-start: var(--space-3);
		border-block-start: 1px solid var(--color-border);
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
		min-height: var(--touch-target);
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg);
		color: var(--color-text);
		font: inherit;
		font-size: var(--text-sm);
	}

	.field-area {
		resize: vertical;
		font-family: var(--font-mono, monospace);
		font-size: var(--text-xs);
	}

	.field-hint {
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}

	.form-actions {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: var(--space-3);
	}

	.btn {
		min-height: var(--touch-target);
		padding: var(--space-2) var(--space-4);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-surface);
		color: var(--color-text);
		font: inherit;
		font-size: var(--text-sm);
		cursor: pointer;
	}

	.btn--primary {
		border-color: transparent;
		background: var(--color-accent);
		color: var(--color-text-inverse);
		font-weight: var(--font-weight-medium);
	}

	.btn:disabled {
		opacity: 0.6;
		cursor: default;
	}
</style>
