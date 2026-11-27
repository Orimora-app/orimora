<script lang="ts">
	/**
	 * Identity provider form: who may sign in through the provider and what
	 * happens to people Orimora does not know yet. Shared by the OIDC and the
	 * SAML form; the field names are what the page's form actions read.
	 */
	import { m } from '#lib/paraglide/messages.js';

	const GROUPS = [
		{ value: 'Viewers', label: () => m.identity_default_group_viewers() },
		{ value: 'Members', label: () => m.identity_default_group_members() },
		{ value: 'Editors', label: () => m.identity_default_group_editors() },
	];

	interface Props {
		/** Current values when editing; a new provider starts empty. */
		allowedDomains?: string[] | null;
		autoProvision?: boolean;
		defaultGroup?: string;
		/** The create form can enable the provider right away; editing leaves that to the list. */
		showEnable?: boolean;
	}

	let {
		allowedDomains = null,
		autoProvision: initialAutoProvision = false,
		defaultGroup = 'Viewers',
		showEnable = true,
	}: Props = $props();

	// Only the hint below follows the checkbox; the form posts the field itself.
	// svelte-ignore state_referenced_locally
	let autoProvision = $state(initialAutoProvision);
</script>

<label class="field">
	<span class="field-label">{m.identity_field_allowed_domains()}</span>
	<input
		class="field-input"
		name="allowedDomains"
		placeholder="acme.com, acme.de"
		value={allowedDomains?.join(', ') ?? ''}
	/>
	<span class="field-hint">{m.identity_field_allowed_domains_hint()}</span>
</label>
<label class="check">
	<input type="checkbox" name="autoProvision" value="true" bind:checked={autoProvision} />
	<span>{m.identity_auto_provision()}</span>
</label>
<p class="field-hint">
	{autoProvision ? m.identity_auto_provision_on_hint() : m.identity_auto_provision_off_hint()}
</p>
<label class="field">
	<span class="field-label">{m.identity_default_group()}</span>
	<select class="field-input" name="defaultGroup">
		{#each GROUPS as group (group.value)}
			<option value={group.value} selected={group.value === defaultGroup}>
				{group.label()}
			</option>
		{/each}
	</select>
	<span class="field-hint">{m.identity_default_group_hint()}</span>
</label>
{#if showEnable}
	<label class="check">
		<input type="checkbox" name="enabled" value="true" />
		<span>{m.identity_btn_enable_immediately()}</span>
	</label>
{/if}

<style>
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

	.field-hint {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}

	.check {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-height: var(--touch-target);
		font-size: var(--text-sm);
		color: var(--color-text);
	}
</style>
