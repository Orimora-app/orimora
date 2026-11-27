<script lang="ts">
	import { enhance, deserialize } from '$app/forms';
	import { invalidate, refreshAll } from '$app/navigation';
	import * as m from '#lib/paraglide/messages.js';
	import { reverifyStepUp, fetchWithStepUp } from '#lib/client/step-up.ts';
	import type { PageData, ActionData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	// --- Ownership transfer (owner-only; step-up gated via fetchWithStepUp) ---
	let transferTarget = $state('');
	let transferBusy = $state(false);
	let transferMsg = $state<{ type: 'success' | 'error'; text: string } | null>(null);

	async function submitTransfer() {
		if (!transferTarget) return;
		transferBusy = true;
		transferMsg = null;
		try {
			const res = await fetchWithStepUp('/api/team.transferOwnership', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ newOwnerUserId: transferTarget }),
			});
			const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
			if (!res.ok || !json.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
			transferMsg = { type: 'success', text: m.settings_team_transfer_done() };
			await refreshAll();
		} catch (err) {
			transferMsg = {
				type: 'error',
				text: err instanceof Error ? err.message : m.settings_team_transfer_failed(),
			};
		} finally {
			transferBusy = false;
		}
	}

	// --- Team-enforced MFA toggle (step-up gated; passkey-aware retry) ---
	let mfaEnabled = $state(data.team.enforceMfa);
	let mfaBusy = $state(false);
	let mfaMsg = $state<string | null>(null);
	let mfaErr = $state<string | null>(null);

	async function submitMfaToggle(enable: boolean, retried = false): Promise<void> {
		mfaBusy = true;
		mfaErr = null;
		mfaMsg = null;
		try {
			const fd = new FormData();
			fd.set('enforceMfa', enable ? 'true' : 'false');
			const res = await fetch('?/updateMfaEnforcement', {
				method: 'POST',
				headers: { 'x-sveltekit-action': 'true' },
				body: fd,
			});
			const result = deserialize(await res.text());
			if (result.type === 'success' || result.type === 'failure') {
				const d = result.data as
					| {
							mfaSuccess?: boolean;
							enforceMfa?: boolean;
							mfaError?: string;
							mfaStepUpRequired?: boolean;
					  }
					| undefined;
				if (d?.mfaStepUpRequired && !retried && (await reverifyStepUp())) {
					mfaBusy = false;
					return submitMfaToggle(enable, true);
				}
				if (d?.mfaSuccess) {
					mfaEnabled = !!d.enforceMfa;
					mfaMsg = mfaEnabled
						? m.settings_team_mfa_now_required()
						: m.settings_team_mfa_removed();
				} else {
					mfaErr = d?.mfaError ?? m.settings_team_mfa_error_generic();
				}
			}
		} catch {
			mfaErr = m.settings_team_mfa_error_network();
		} finally {
			mfaBusy = false;
		}
	}

	// --- Workspace deletion (step-up gated; passkey-aware retry, same pattern as MFA) ---
	let deleteTeamName = $state('');
	let deleteBusy = $state(false);
	let deleteErr = $state<string | null>(null);

	async function submitDeleteWorkspace(retried = false): Promise<void> {
		if (
			!retried &&
			!confirm(m.settings_workspace_delete_confirm_dialog({ name: data.team.name }))
		) {
			return;
		}
		deleteBusy = true;
		deleteErr = null;
		try {
			const fd = new FormData();
			fd.set('teamName', deleteTeamName);
			const res = await fetch('?/deleteTeam', {
				method: 'POST',
				headers: { 'x-sveltekit-action': 'true' },
				body: fd,
			});
			const result = deserialize(await res.text());
			if (result.type === 'redirect') {
				window.location.href = result.location;
				return;
			}
			if (result.type === 'success' || result.type === 'failure') {
				const d = result.data as
					{ deleteTeamError?: string; deleteTeamStepUpRequired?: boolean } | undefined;
				if (d?.deleteTeamStepUpRequired && !retried && (await reverifyStepUp())) {
					deleteBusy = false;
					return submitDeleteWorkspace(true);
				}
				deleteErr = d?.deleteTeamError ?? m.settings_workspace_delete_error_network();
			}
		} catch {
			deleteErr = m.settings_workspace_delete_error_network();
		} finally {
			deleteBusy = false;
		}
	}

	let brandColor = $state(data.brandColor ?? '');
	let logoUrl = $state<string | null>(data.logoUrl);
	let logoUploading = $state(false);
	let logoError = $state<string | null>(null);

	async function handleLogoUpload(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		if (!file) return;
		logoError = null;
		logoUploading = true;
		try {
			const fd = new FormData();
			fd.append('file', file);
			const res = await fetch('/api/teams.uploadLogo', { method: 'POST', body: fd });
			const json = (await res.json()) as {
				ok: boolean;
				data?: { logoUrl: string };
				error?: string;
			};
			if (!res.ok || !json.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
			logoUrl = json.data?.logoUrl ?? null;
			await invalidate('app:collections');
		} catch (err) {
			logoError = err instanceof Error ? err.message : 'Upload failed';
		} finally {
			logoUploading = false;
			input.value = '';
		}
	}

	async function removeLogo() {
		logoError = null;
		const res = await fetch('/api/teams.uploadLogo', { method: 'DELETE' });
		if (res.ok) {
			logoUrl = null;
			await invalidate('app:collections');
		}
	}
</script>

<svelte:head>
	<title>{m.settings_workspace_title()}</title>
</svelte:head>

<div class="team-settings-page">
	<h1 class="page-title">{m.settings_workspace_heading()}</h1>
	<p class="lead">{m.settings_workspace_lead()}</p>

	<section class="card">
		<h2 class="card-title">{m.settings_workspace_card_title()}</h2>
		<form
			method="POST"
			action="?/updateTeam"
			use:enhance={() => {
				return async ({ result }) => {
					if (result.type === 'success') {
						await invalidate('app:collections');
					}
				};
			}}
			class="form-stack"
		>
			<div class="field">
				<label for="team-name" class="field-label">
					{m.settings_workspace_team_name()}
				</label>
				<input
					id="team-name"
					name="name"
					type="text"
					class="field-input"
					value={data.team.name ?? ''}
					required
					maxlength="255"
				/>
			</div>
			<div class="field">
				<label for="allowed-domains" class="field-label">
					{m.settings_workspace_allowed_domains()}
				</label>
				<input
					id="allowed-domains"
					name="allowedDomains"
					type="text"
					class="field-input"
					value={data.team.allowedDomains ?? ''}
					placeholder="acme.com, acme.org"
				/>
				<span class="field-hint">{m.settings_workspace_allowed_domains_hint()}</span>
			</div>
			<div class="field">
				<label for="default-collection" class="field-label">
					{m.settings_workspace_default_collection()}
				</label>
				<select
					id="default-collection"
					name="defaultCollectionId"
					class="field-input field-select"
					value={data.team.defaultCollectionId ?? ''}
				>
					<option value="">{m.settings_workspace_no_collection()}</option>
					{#each data.collections as col (col.id)}
						<option value={col.id}>{col.name}</option>
					{/each}
				</select>
				<span class="field-hint">{m.settings_workspace_default_collection_hint()}</span>
			</div>
			{#if form?.teamError}
				<p class="form-msg form-msg--error" role="alert">{form.teamError}</p>
			{/if}
			{#if form?.teamSuccess}
				<p class="form-msg form-msg--success" role="status">
					{m.settings_workspace_saved()}
				</p>
			{/if}
			<div class="form-actions">
				<button type="submit" class="btn-primary">{m.save()}</button>
			</div>
		</form>
	</section>

	<section class="card">
		<h2 class="card-title">{m.settings_history_title()}</h2>
		<p class="card-description">{m.settings_history_desc()}</p>
		<form method="POST" action="?/updatePreferences" use:enhance class="form-stack">
			<div class="field">
				<label for="history-versions" class="field-label">
					{m.settings_history_versions_label()}
				</label>
				<input
					id="history-versions"
					name="historyVersionsKept"
					type="number"
					class="field-input field-number"
					value={data.historyVersionsKept}
					min={data.historyVersionsBounds.min}
					max={data.historyVersionsBounds.max}
					step="1"
					required
				/>
				<span class="field-hint">
					{m.settings_history_versions_hint({
						min: data.historyVersionsBounds.min,
						max: data.historyVersionsBounds.max,
					})}
				</span>
			</div>
			{#if form?.prefError}
				<p class="form-msg form-msg--error" role="alert">{form.prefError}</p>
			{/if}
			{#if form?.prefSuccess}
				<p class="form-msg form-msg--success" role="status">
					{m.settings_history_saved()}
				</p>
			{/if}
			<div class="form-actions">
				<button type="submit" class="btn-primary">{m.save()}</button>
			</div>
		</form>
	</section>

	<section class="card">
		<h2 class="card-title">{m.settings_team_branding_title()}</h2>
		<p class="card-description">
			{m.settings_team_branding_desc()}
		</p>

		<form
			method="POST"
			action="?/updateBranding"
			use:enhance={() => {
				return async ({ result }) => {
					if (result.type === 'success') {
						await invalidate('app:collections');
					}
				};
			}}
			class="form-stack"
		>
			<div class="field">
				<label for="brand-color" class="field-label">
					{m.settings_team_accent_color()}
				</label>
				<div class="brand-color-row">
					<!--
						The submitted field is the TEXT input, not the color picker:
						a `type="color"` input cannot hold an empty value (the browser
						coerces it to #000000), so binding `name` to it would persist
						black instead of clearing on reset. The picker stays a purely
						visual control synced via bind:value.
					-->
					<input
						id="brand-color"
						type="color"
						class="brand-color-picker"
						bind:value={brandColor}
					/>
					<input
						type="text"
						name="brandColor"
						class="field-input brand-color-hex"
						bind:value={brandColor}
						placeholder="#0069db"
						maxlength="7"
					/>
					{#if brandColor}
						<button
							type="button"
							class="brand-color-reset"
							onclick={() => {
								brandColor = '';
							}}
						>
							{m.settings_team_reset()}
						</button>
					{/if}
				</div>
				<span class="field-hint">{m.settings_team_accent_color_hint()}</span>
			</div>

			{#if form?.brandError}
				<p class="form-msg form-msg--error" role="alert">{form.brandError}</p>
			{/if}
			{#if form?.brandSuccess}
				<p class="form-msg form-msg--success" role="status">
					{m.settings_team_branding_saved()}
				</p>
			{/if}
			<div class="form-actions">
				<button type="submit" class="btn-primary">{m.save()}</button>
			</div>
		</form>

		<div class="brand-logo-section">
			<span class="field-label" id="brand-logo-label">{m.settings_team_logo_label()}</span>
			<div class="brand-logo-row">
				{#if logoUrl}
					<img
						src={logoUrl}
						alt={m.settings_team_logo_alt()}
						class="brand-logo-preview"
					/>
					<button type="button" class="brand-color-reset" onclick={removeLogo}>
						{m.settings_team_logo_remove()}
					</button>
				{:else}
					<div class="brand-logo-placeholder">
						<svg
							width="24"
							height="24"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="1.5"
							aria-hidden="true"
						>
							<rect x="3" y="3" width="18" height="18" rx="4" /><circle
								cx="9"
								cy="9"
								r="1.5"
							/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
						</svg>
					</div>
				{/if}
				<label class="btn-secondary brand-logo-upload-btn">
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
						<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline
							points="17 8 12 3 7 8"
						/><line x1="12" y1="3" x2="12" y2="15" />
					</svg>
					{logoUploading
						? m.settings_team_logo_uploading()
						: m.settings_team_logo_upload()}
					<input
						type="file"
						accept="image/png,image/jpeg,image/webp,image/svg+xml"
						class="sr-only"
						onchange={handleLogoUpload}
						disabled={logoUploading}
					/>
				</label>
			</div>
			{#if logoError}
				<p class="form-msg form-msg--error">{logoError}</p>
			{/if}
			<span class="field-hint">{m.settings_team_logo_hint()}</span>
		</div>
	</section>

	<section class="card">
		<h2 class="card-title">{m.settings_team_mfa_title()}</h2>
		<p class="card-description">
			{m.settings_team_mfa_desc()}
		</p>
		{#if mfaErr}
			<p class="form-msg form-msg--error" role="alert">{mfaErr}</p>
		{/if}
		{#if mfaMsg}
			<p class="form-msg form-msg--success" role="status">{mfaMsg}</p>
		{/if}
		<div class="mfa-enforce-row">
			<span class="mfa-enforce-state">
				{m.settings_team_mfa_status_label()}
				<strong>
					{mfaEnabled
						? m.settings_team_mfa_status_required()
						: m.settings_team_mfa_status_optional()}
				</strong>
			</span>
			<button
				type="button"
				class="btn-primary"
				onclick={() => submitMfaToggle(!mfaEnabled)}
				disabled={mfaBusy}
			>
				{mfaBusy
					? m.settings_team_mfa_saving()
					: mfaEnabled
						? m.settings_team_mfa_disable_btn()
						: m.settings_team_mfa_enable_btn()}
			</button>
		</div>
	</section>

	<section class="card">
		<h2 class="card-title">{m.settings_workspace_export_title()}</h2>
		<p class="field-hint">{m.settings_workspace_export_hint()}</p>
		<div class="export-actions">
			<a class="btn-secondary" href="/api/teams.export?format=md" download>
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
					<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
					<polyline points="7 10 12 15 17 10" />
					<line x1="12" y1="15" x2="12" y2="3" />
				</svg>
				{m.settings_workspace_export_md()}
			</a>
			<a class="btn-secondary" href="/api/teams.export?format=html" download>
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
					<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
					<polyline points="7 10 12 15 17 10" />
					<line x1="12" y1="15" x2="12" y2="3" />
				</svg>
				{m.settings_workspace_export_html()}
			</a>
		</div>
	</section>

	{#if data.isOwner}
		<section class="card">
			<h2 class="card-title">{m.settings_team_transfer_title()}</h2>
			<p class="card-description">{m.settings_team_transfer_description()}</p>
			{#if data.transferableAdmins.length === 0}
				<p class="form-msg" role="note">{m.settings_team_transfer_no_admins()}</p>
			{:else}
				<div class="transfer-row">
					<select
						class="field-input"
						bind:value={transferTarget}
						disabled={transferBusy}
						aria-label={m.settings_team_transfer_select()}
					>
						<option value="" disabled>{m.settings_team_transfer_select()}</option>
						{#each data.transferableAdmins as admin (admin.id)}
							<option value={admin.id}>
								{admin.name || admin.email} ({admin.email})
							</option>
						{/each}
					</select>
					<button
						type="button"
						class="btn-primary"
						onclick={submitTransfer}
						disabled={transferBusy || !transferTarget}
					>
						{m.settings_team_transfer_button()}
					</button>
				</div>
				{#if transferMsg}
					<p
						class="form-msg"
						class:form-msg--success={transferMsg.type === 'success'}
						class:form-msg--error={transferMsg.type === 'error'}
						role={transferMsg.type === 'error' ? 'alert' : 'status'}
					>
						{transferMsg.text}
					</p>
				{/if}
			{/if}
		</section>
	{/if}

	<!-- Danger zone -->
	<section class="card card--danger">
		<h2 class="card-title card-title--danger">{m.settings_workspace_danger_zone()}</h2>
		<p class="danger-description">
			{m.settings_workspace_delete_desc()}
			<strong>{m.settings_workspace_delete_cannot_undo()}</strong>
		</p>
		<form
			class="danger-form"
			onsubmit={(e) => {
				e.preventDefault();
				submitDeleteWorkspace();
			}}
		>
			<div class="field">
				<label for="delete-team-name" class="field-label">
					{m.settings_workspace_delete_confirm_label({ name: data.team.name })}
				</label>
				<input
					id="delete-team-name"
					name="teamName"
					type="text"
					bind:value={deleteTeamName}
					class="field-input danger-confirm-input"
					placeholder={data.team.name}
					required
					autocomplete="off"
				/>
			</div>
			{#if deleteErr}
				<p class="form-msg form-msg--error" role="alert">{deleteErr}</p>
			{/if}
			<button type="submit" class="btn-danger" disabled={deleteBusy}>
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
					<path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
					<path d="M10 11v6M14 11v6" />
				</svg>
				{m.settings_workspace_delete_btn()}
			</button>
		</form>
	</section>
</div>

<style>
	.team-settings-page {
		max-width: 640px;
	}

	.mfa-enforce-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
		flex-wrap: wrap;
	}
	.mfa-enforce-state {
		font-size: 0.9rem;
	}

	.page-title {
		margin: 0 0 var(--space-2);
		font-size: var(--text-xl);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		line-height: var(--line-height-tight);
	}

	.lead {
		margin: 0 0 var(--space-6);
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		line-height: 1.5;
	}

	.card {
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		padding: var(--space-6) var(--space-8);
	}

	.card + .card {
		margin-top: var(--space-6);
	}

	.card-title {
		margin: 0 0 var(--space-2);
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		line-height: var(--line-height-tight);
	}

	.card-description {
		margin: 0 0 var(--space-4);
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		line-height: 1.5;
	}

	.form-stack {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}

	.field {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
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
		transition:
			border-color var(--transition-fast),
			box-shadow var(--transition-fast);
	}

	.field-input:focus-visible {
		outline: none;
		border-color: var(--color-accent);
		box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-accent) 25%, transparent);
	}

	.field-select {
		cursor: pointer;
	}

	.field-number {
		max-width: 140px;
	}

	.field-hint {
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		line-height: 1.4;
	}

	.form-actions {
		padding-top: var(--space-2);
	}

	.transfer-row {
		display: flex;
		gap: var(--space-3);
		flex-wrap: wrap;
		align-items: center;
	}

	.transfer-row .field-input {
		flex: 1 1 240px;
	}

	.btn-primary {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-height: var(--touch-target);
		padding: var(--space-2) var(--space-5);
		border: none;
		border-radius: var(--radius-md);
		background: var(--color-accent);
		color: var(--color-text-inverse);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		cursor: pointer;
		transition: filter var(--transition-fast);
	}

	.btn-primary:hover {
		filter: brightness(1.05);
	}

	.btn-primary:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	.form-msg {
		margin: 0;
		font-size: var(--text-sm);
	}

	.form-msg--success {
		color: var(--color-success);
	}

	.form-msg--error {
		color: var(--color-danger);
	}

	.export-actions {
		display: flex;
		gap: var(--space-3);
		flex-wrap: wrap;
		margin-top: var(--space-3);
	}

	.btn-secondary {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-4);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-sm);
		background: var(--color-surface);
		color: var(--color-text);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		text-decoration: none;
		cursor: pointer;
		font-family: inherit;
		transition: background var(--transition-fast);
		min-height: 36px;

		&:hover {
			background: var(--color-bg-secondary);
		}
	}

	/* ── Branding ── */

	.brand-color-row {
		display: flex;
		align-items: center;
		gap: var(--space-3);
	}

	.brand-color-picker {
		width: var(--touch-target);
		height: var(--touch-target);
		padding: 2px;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg);
		cursor: pointer;
	}

	.brand-color-hex {
		max-width: 120px;
		font-family: monospace;
	}

	.brand-color-reset {
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		background: none;
		border: none;
		cursor: pointer;
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-sm);
		min-height: 32px;
	}

	.brand-color-reset:hover {
		background: var(--color-bg-secondary);
		color: var(--color-text);
	}

	.brand-logo-section {
		margin-top: var(--space-5);
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.brand-logo-row {
		display: flex;
		align-items: center;
		gap: var(--space-3);
	}

	.brand-logo-preview {
		width: 40px;
		height: 40px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border);
		object-fit: contain;
	}

	.brand-logo-placeholder {
		width: 40px;
		height: 40px;
		border-radius: var(--radius-md);
		border: 1px dashed var(--color-border);
		display: flex;
		align-items: center;
		justify-content: center;
		color: var(--color-text-tertiary);
	}

	.brand-logo-upload-btn {
		cursor: pointer;
	}

	/* ── Danger zone ── */
	.card--danger {
		border-color: rgba(239, 68, 68, 0.3);
	}

	.card-title--danger {
		color: var(--color-danger, #ef4444);
	}

	.danger-description {
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		margin: 0 0 var(--space-4);
		line-height: 1.55;
	}

	.danger-form {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}

	.danger-confirm-input {
		max-width: 320px;
		border-color: rgba(239, 68, 68, 0.3);
	}

	.danger-confirm-input:focus {
		border-color: var(--color-danger, #ef4444);
		box-shadow: 0 0 0 2px rgba(239, 68, 68, 0.15);
	}

	.btn-danger {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-4);
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-danger, #ef4444);
		background: transparent;
		color: var(--color-danger, #ef4444);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		font-family: inherit;
		cursor: pointer;
		min-height: 36px;
		align-self: flex-start;
		transition: background 0.1s;
	}

	.btn-danger:hover {
		background: rgba(239, 68, 68, 0.08);
	}
</style>
