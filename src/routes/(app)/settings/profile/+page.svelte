<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { enhance } from '$app/forms';
	import { invalidate, refreshAll } from '$app/navigation';
	import { tick } from 'svelte';
	import { page } from '$app/state';
	import { theme } from '#lib/stores/theme.svelte.ts';
	import {
		getEditorBlockFocusHighlight,
		getNestedDocsPosition,
		type NestedDocsPosition,
	} from '#lib/utils/editor-preferences.ts';
	import type { PageProps } from './$types';

	const TIMEZONES = [
		'UTC',
		'Europe/Berlin',
		'Europe/London',
		'Europe/Paris',
		'Europe/Zurich',
		'America/New_York',
		'America/Chicago',
		'America/Denver',
		'America/Los_Angeles',
		'America/Sao_Paulo',
		'Asia/Tokyo',
		'Asia/Shanghai',
		'Asia/Kolkata',
		'Australia/Sydney',
		'Pacific/Auckland',
	] as const;

	import { LOCALE_OPTIONS, SUPPORTED_LOCALES, type AppLocale } from '#lib/i18n-config.ts';

	const ROLE_LABELS: Record<string, () => string> = {
		admin: () => m.settings_profile_role_admin(),
		member: () => m.settings_profile_role_member(),
		viewer: () => m.settings_profile_role_viewer(),
	};

	let { data, form }: PageProps = $props();

	let displayName = $state('');
	let timezone = $state('');
	let locale = $state<AppLocale>('en');
	let themePref = $state<'light' | 'dark' | 'system'>('system');
	let gamificationEnabled = $state(true);
	let blockFocusHighlight = $state(true);
	let nestedDocsPosition = $state<NestedDocsPosition>('top');
	let gamificationForm: HTMLFormElement | undefined = $state();

	let avatarUrl = $state<string | null>(null);
	let avatarImageBroken = $state(false);
	let avatarUploading = $state(false);
	let avatarError = $state<string | null>(null);

	let deleteConfirmOpen = $state(false);
	let deleteConfirmText = $state('');
	let deleteSubmitting = $state(false);
	let deleteError = $state<string | null>(null);
	let deleteEmailSent = $state(false);

	const deleteConfirmPhrase = $derived(m.settings_profile_delete_phrase());

	async function handleDeleteAccount() {
		if (deleteConfirmText !== deleteConfirmPhrase) return;
		deleteSubmitting = true;
		deleteError = null;
		try {
			// F-03-006: this no longer deletes — it requests an emailed confirmation.
			// The actual deletion happens after the user clicks the link in the
			// email that arrives at their CURRENT address, on /settings/profile/confirm-delete.
			const res = await fetch('/api/users.delete', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ confirmPhrase: deleteConfirmText }),
			});
			if (!res.ok) {
				const json = await res.json().catch(() => ({}));
				deleteError = json.error ?? m.settings_profile_delete_failed();
				return;
			}
			deleteEmailSent = true;
		} catch {
			deleteError = m.settings_profile_network_error();
		} finally {
			deleteSubmitting = false;
		}
	}

	const timezoneOptions = $derived.by(() => {
		const tz = data.user.timezone;
		if (tz && !(TIMEZONES as readonly string[]).includes(tz)) {
			return [tz, ...TIMEZONES] as string[];
		}
		return [...TIMEZONES];
	});

	// Email change state – must be declared BEFORE $effect.pre to avoid TDZ
	let emailChangePending = $state(false);
	let pendingEmail = $state('');
	let newEmailInput = $state('');
	let emailChangeLoading = $state(false);
	let emailChangeMsg = $state<{ type: 'success' | 'error'; text: string } | null>(null);
	const emailChanged = $derived(page.url.searchParams.get('emailChanged') === '1');

	$effect.pre(() => {
		displayName = data.user.name;
		timezone = data.user.timezone ?? 'UTC';
		locale = (data.user.locale ?? 'en') as AppLocale;
		themePref = data.themePreference;
		gamificationEnabled = !(data.user.gamificationOptOut ?? false);
		blockFocusHighlight = getEditorBlockFocusHighlight(data.user.preferences);
		nestedDocsPosition = getNestedDocsPosition(data.user.preferences);
		avatarUrl = data.user.avatarUrl ?? null;
		avatarImageBroken = false;
		emailChangePending = !!data.user.pendingEmail;
		pendingEmail = data.user.pendingEmail ?? '';
	});

	async function handleAvatarUpload(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		if (!file) return;

		avatarError = null;
		avatarImageBroken = false;
		avatarUploading = true;
		try {
			const fd = new FormData();
			fd.append('file', file);
			const res = await fetch('/api/users.uploadAvatar', { method: 'POST', body: fd });
			const json = (await res.json()) as {
				ok: boolean;
				data?: { avatarUrl: string };
				error?: string;
			};
			if (!res.ok || !json.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
			avatarUrl = json.data?.avatarUrl ?? null;
			await invalidate('app:user');
		} catch (err) {
			avatarError = err instanceof Error ? err.message : m.settings_profile_upload_failed();
		} finally {
			avatarUploading = false;
			input.value = '';
		}
	}

	async function handleAvatarRemove() {
		avatarError = null;
		avatarUploading = true;
		try {
			const res = await fetch('/api/users.uploadAvatar', { method: 'DELETE' });
			const json = (await res.json()) as { ok: boolean; error?: string };
			if (!res.ok || !json.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
			avatarUrl = null;
			avatarImageBroken = false;
			await invalidate('app:user');
		} catch (err) {
			avatarError = err instanceof Error ? err.message : m.settings_profile_remove_failed();
		} finally {
			avatarUploading = false;
		}
	}

	function getInitials(name: string): string {
		return name
			.trim()
			.split(/\s+/)
			.map((w) => w[0]?.toUpperCase() ?? '')
			.slice(0, 2)
			.join('');
	}

	async function handleRequestEmailChange() {
		if (!newEmailInput.trim()) return;
		emailChangeMsg = null;
		emailChangeLoading = true;
		try {
			const res = await fetch('/api/users.requestEmailChange', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ email: newEmailInput.trim() }),
			});
			const json = (await res.json()) as {
				ok: boolean;
				data?: { message: string };
				error?: string;
			};
			if (!res.ok || !json.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
			emailChangePending = true;
			pendingEmail = newEmailInput.trim();
			newEmailInput = '';
			emailChangeMsg = {
				type: 'success',
				text: json.data?.message ?? m.settings_profile_email_sent(),
			};
		} catch (err) {
			emailChangeMsg = {
				type: 'error',
				text:
					err instanceof Error ? err.message : m.settings_profile_email_request_failed(),
			};
		} finally {
			emailChangeLoading = false;
		}
	}

	async function handleCancelEmailChange() {
		emailChangeLoading = true;
		try {
			await fetch('/api/users.cancelEmailChange', { method: 'POST' });
			emailChangePending = false;
			pendingEmail = '';
			emailChangeMsg = null;
		} finally {
			emailChangeLoading = false;
		}
	}

	function roleColor(role: string | null): string {
		if (role === 'admin') return 'var(--color-accent)';
		if (role === 'viewer') return 'var(--color-text-tertiary)';
		return 'var(--color-text-secondary)';
	}

	// ADR 0004 Phase 1.3 — `data.user.role` no longer exists in `SessionUser`.
	// We project the live capability set to a legacy role label for display
	// purposes only:
	//   sysadmin OR settings.team_edit → admin
	//   document.create                → member
	//   otherwise                      → viewer
	const computedRole = $derived<'admin' | 'member' | 'viewer'>(
		data.user?.isSystemAdmin || (data.capabilities ?? []).includes('settings.team_edit')
			? 'admin'
			: (data.capabilities ?? []).includes('document.create')
				? 'member'
				: 'viewer'
	);

	async function onGamificationToggle() {
		await tick();
		gamificationForm?.requestSubmit();
	}
</script>

<svelte:head>
	<title>{m.settings_profile_title()}</title>
</svelte:head>

<div class="profile-page">
	<h1 class="page-title">{m.settings_profile_title()}</h1>

	<div class="card">
		<h2 class="card-title">{m.settings_profile_avatar()}</h2>
		<div class="avatar-section">
			<div class="avatar-preview" aria-label={m.settings_profile_avatar_aria()}>
				{#if avatarUrl && !avatarImageBroken}
					<img
						src={avatarUrl}
						alt={m.settings_profile_avatar_alt()}
						class="avatar-img"
						onerror={() => {
							avatarImageBroken = true;
						}}
					/>
				{/if}
				{#if !avatarUrl || avatarImageBroken}
					<span class="avatar-initials" aria-hidden="true">
						{getInitials(displayName || data.user.name)}
					</span>
				{/if}
				{#if avatarUploading}
					<div class="avatar-uploading-overlay" aria-hidden="true">
						<span class="avatar-spinner"></span>
					</div>
				{/if}
			</div>
			<div class="avatar-actions">
				<label class="btn-secondary avatar-upload-label" class:disabled={avatarUploading}>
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
						<polyline points="17 8 12 3 7 8" />
						<line x1="12" y1="3" x2="12" y2="15" />
					</svg>
					{avatarUploading
						? m.settings_profile_uploading()
						: m.settings_profile_upload_photo()}
					<input
						type="file"
						accept="image/jpeg,image/png,image/webp,image/gif"
						class="avatar-file-input"
						onchange={handleAvatarUpload}
						disabled={avatarUploading}
						aria-label={m.settings_profile_upload_aria()}
					/>
				</label>
				{#if avatarUrl}
					<button
						type="button"
						class="btn-ghost btn-ghost--danger"
						onclick={handleAvatarRemove}
						disabled={avatarUploading}
					>
						{m.settings_profile_remove()}
					</button>
				{/if}
			</div>
			{#if avatarError}
				<p class="form-msg form-msg--error" role="alert">{avatarError}</p>
			{/if}
			<p class="field-hint">{m.settings_profile_avatar_hint()}</p>
		</div>
	</div>

	<div class="card">
		<form
			class="profile-form"
			method="POST"
			action="?/updateProfile"
			use:enhance={() =>
				async ({ result, update }) => {
					await update({ reset: false });
					if (result.type === 'success' && result.data?.localeChanged) {
						window.location.reload();
					}
				}}
		>
			<div class="field">
				<label class="field-label" for="profile-name">
					{m.settings_profile_display_name()}
				</label>
				<input
					id="profile-name"
					class="field-input"
					type="text"
					name="name"
					autocomplete="name"
					bind:value={displayName}
					required
				/>
			</div>

			<div class="field">
				<span class="field-label" id="profile-email-label">
					{m.settings_profile_email_label()}
				</span>
				<input
					class="field-input"
					type="email"
					value={data.user.email}
					disabled
					aria-labelledby="profile-email-label"
				/>
			</div>

			<div class="field">
				<span class="field-label" id="profile-role-label">
					{m.settings_profile_role_label()}
				</span>
				<p
					class="role-value"
					id="profile-role"
					style:color={roleColor(computedRole)}
					aria-labelledby="profile-role-label"
				>
					{ROLE_LABELS[computedRole]?.() ?? computedRole}
				</p>
			</div>

			<div class="field">
				<label class="field-label" for="profile-timezone">
					{m.settings_profile_timezone()}
				</label>
				<select
					id="profile-timezone"
					class="field-input"
					name="timezone"
					bind:value={timezone}
				>
					{#each timezoneOptions as tz}
						<option value={tz}>{tz}</option>
					{/each}
				</select>
			</div>

			<div class="field">
				<label class="field-label" for="profile-locale">
					{m.settings_profile_language()}
				</label>
				<select id="profile-locale" class="field-input" name="locale" bind:value={locale}>
					{#each LOCALE_OPTIONS as [code, label]}
						<option value={code}>{label}</option>
					{/each}
				</select>
			</div>

			<div class="form-actions">
				<button type="submit" class="btn-primary">{m.save()}</button>
			</div>

			{#if form?.success}
				<p
					class="form-msg form-msg--success"
					role="status"
					data-testid="profile-save-success"
				>
					{m.settings_profile_saved()}
				</p>
			{/if}
			{#if form?.error}
				<p class="form-msg form-msg--error" role="alert">{form.error}</p>
			{/if}
		</form>
	</div>

	<div class="card">
		<h2 class="card-title">{m.settings_profile_email_title()}</h2>
		{#if emailChanged}
			<p class="form-msg form-msg--success" role="status">
				{m.settings_profile_email_updated()}
			</p>
		{/if}
		{#if emailChangePending}
			<div class="email-change-pending">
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
					<circle cx="12" cy="12" r="10" />
					<polyline points="12 6 12 12 16 14" />
				</svg>
				<span>{m.settings_profile_email_pending({ email: pendingEmail })}</span>
				<button
					type="button"
					class="btn-ghost"
					onclick={handleCancelEmailChange}
					disabled={emailChangeLoading}
				>
					{m.cancel()}
				</button>
			</div>
		{:else}
			<p class="field-hint">{m.settings_profile_email_current({ email: data.user.email })}</p>
			{#if !data.smtpConfigured}
				<p class="field-hint field-hint--warning" role="note">
					{m.email_smtp_not_configured()}
				</p>
			{/if}
			<div class="email-change-form">
				<input
					type="email"
					class="field-input"
					placeholder={m.settings_profile_email_new_placeholder()}
					bind:value={newEmailInput}
					disabled={emailChangeLoading || !data.smtpConfigured}
					autocomplete="email"
				/>
				<button
					type="button"
					class="btn-primary"
					onclick={handleRequestEmailChange}
					disabled={emailChangeLoading || !newEmailInput.trim() || !data.smtpConfigured}
				>
					{emailChangeLoading
						? m.settings_profile_email_sending()
						: m.settings_profile_email_change()}
				</button>
			</div>
		{/if}
		{#if emailChangeMsg}
			<p
				class="form-msg"
				class:form-msg--success={emailChangeMsg.type === 'success'}
				class:form-msg--error={emailChangeMsg.type === 'error'}
				role={emailChangeMsg.type === 'error' ? 'alert' : 'status'}
			>
				{emailChangeMsg.text}
			</p>
		{/if}
	</div>

	<div class="card">
		<h2 class="card-title">{m.settings_profile_appearance()}</h2>
		<form
			class="appearance-form"
			method="POST"
			action="?/updateAppearance"
			use:enhance={() =>
				async ({ result, update }) => {
					await update({ reset: false });
					if (result.type === 'success') {
						theme.set(themePref);
						await refreshAll();
					}
				}}
		>
			<div class="field">
				<label class="field-label" for="profile-theme">{m.settings_profile_theme()}</label>
				<select id="profile-theme" class="field-input" name="theme" bind:value={themePref}>
					<option value="system">{m.settings_profile_theme_system()}</option>
					<option value="light">{m.settings_profile_theme_light()}</option>
					<option value="dark">{m.settings_profile_theme_dark()}</option>
				</select>
				<p class="field-hint">{m.settings_profile_theme_hint()}</p>
			</div>
			<div class="form-actions">
				<button type="submit" class="btn-primary">
					{m.settings_profile_save_appearance()}
				</button>
			</div>
			{#if form?.appearanceSuccess}
				<p class="form-msg form-msg--success" role="status">
					{m.settings_profile_appearance_saved()}
				</p>
			{/if}
			{#if form?.appearanceError}
				<p class="form-msg form-msg--error" role="alert">{form.appearanceError}</p>
			{/if}
		</form>
	</div>

	<div class="card">
		<h2 class="card-title">{m.settings_profile_editor()}</h2>
		<form
			class="appearance-form"
			method="POST"
			action="?/updateEditorPreferences"
			use:enhance={() =>
				async ({ result, update }) => {
					await update({ reset: false });
					if (result.type === 'success') {
						await refreshAll();
					}
				}}
		>
			<input
				type="hidden"
				name="editorBlockFocusHighlight"
				value={blockFocusHighlight ? 'true' : 'false'}
			/>
			<label class="toggle" for="editor-block-focus">
				<input
					id="editor-block-focus"
					class="toggle-input"
					type="checkbox"
					role="switch"
					aria-checked={blockFocusHighlight}
					aria-describedby="editor-block-focus-hint"
					bind:checked={blockFocusHighlight}
				/>
				<span class="toggle-track" aria-hidden="true">
					<span class="toggle-thumb"></span>
				</span>
				<span class="toggle-label">{m.settings_profile_block_focus()}</span>
			</label>
			<p id="editor-block-focus-hint" class="field-hint">
				{m.settings_profile_block_focus_hint()}
			</p>
			<div class="form-actions">
				<button type="submit" class="btn-primary">
					{m.settings_profile_save_editor()}
				</button>
			</div>
			{#if form?.editorPrefsSuccess}
				<p class="form-msg form-msg--success" role="status">
					{m.settings_profile_editor_saved()}
				</p>
			{/if}
			{#if form?.editorPrefsError}
				<p class="form-msg form-msg--error" role="alert">{form.editorPrefsError}</p>
			{/if}
		</form>
	</div>

	<div class="card">
		<h2 class="card-title">{m.settings_profile_layout()}</h2>
		<form
			class="appearance-form"
			method="POST"
			action="?/updateLayoutPreferences"
			use:enhance={() =>
				async ({ result, update }) => {
					await update({ reset: false });
					if (result.type === 'success') {
						await refreshAll();
					}
				}}
		>
			<fieldset class="radio-group">
				<legend class="field-label">{m.settings_profile_nested_docs_position()}</legend>
				<label class="radio-row">
					<input
						type="radio"
						name="nestedDocsPosition"
						value="top"
						bind:group={nestedDocsPosition}
					/>
					<span class="radio-row__body">
						<span class="radio-row__title">
							{m.settings_profile_nested_docs_top()}
						</span>
						<span class="radio-row__hint">
							{m.settings_profile_nested_docs_top_hint()}
						</span>
					</span>
				</label>
				<label class="radio-row">
					<input
						type="radio"
						name="nestedDocsPosition"
						value="bottom"
						bind:group={nestedDocsPosition}
					/>
					<span class="radio-row__body">
						<span class="radio-row__title">
							{m.settings_profile_nested_docs_bottom()}
						</span>
						<span class="radio-row__hint">
							{m.settings_profile_nested_docs_bottom_hint()}
						</span>
					</span>
				</label>
			</fieldset>
			<div class="form-actions">
				<button type="submit" class="btn-primary">
					{m.settings_profile_save_layout()}
				</button>
			</div>
			{#if form?.layoutPrefsSuccess}
				<p class="form-msg form-msg--success" role="status">
					{m.settings_profile_layout_saved()}
				</p>
			{/if}
			{#if form?.layoutPrefsError}
				<p class="form-msg form-msg--error" role="alert">{form.layoutPrefsError}</p>
			{/if}
		</form>
	</div>

	<div class="card">
		<h2 class="card-title">{m.settings_profile_gamification()}</h2>
		<form
			bind:this={gamificationForm}
			class="gamification-form"
			method="POST"
			action="?/toggleGamificationOptOut"
			use:enhance
		>
			<input type="hidden" name="optOut" value={gamificationEnabled ? 'false' : 'true'} />
			<label class="toggle">
				<input
					type="checkbox"
					class="toggle-input"
					role="switch"
					bind:checked={gamificationEnabled}
					onchange={onGamificationToggle}
				/>
				<span class="toggle-track" aria-hidden="true">
					<span class="toggle-thumb"></span>
				</span>
				<span class="toggle-label">{m.settings_profile_gamification_toggle()}</span>
			</label>
			{#if form?.gamificationSuccess}
				<p class="form-msg form-msg--success" role="status">
					{m.settings_profile_gamification_updated()}
				</p>
			{/if}
		</form>
	</div>

	<!-- F-03-021: Storage usage display -->
	<div class="card">
		<h2 class="card-title">{m.settings_profile_storage_title()}</h2>
		<div class="storage-info">
			<div class="storage-row">
				<span class="storage-label">{m.settings_profile_storage_my_usage()}</span>
				<span class="storage-value">{data.storageStatus.user.usedFormatted}</span>
			</div>
			{#if data.storageStatus.user.softLimitBytes}
				<div class="storage-row">
					<span class="storage-label">{m.settings_profile_storage_personal_limit()}</span>
					<span
						class="storage-value"
						class:storage-value--warn={data.storageStatus.user.state === 'warn'}
						class:storage-value--over={data.storageStatus.user.state === 'over'}
					>
						{data.storageStatus.user.usedFormatted} / {data.storageStatus.user
							.softLimitFormatted}
						{#if data.storageStatus.user.state !== 'ok'}
							({data.storageStatus.user.percent}%)
						{/if}
					</span>
				</div>
				<div class="storage-progress">
					<div
						class="storage-progress__bar"
						class:storage-progress__bar--warn={data.storageStatus.user.state === 'warn'}
						class:storage-progress__bar--over={data.storageStatus.user.state === 'over'}
						style="width: {Math.min(data.storageStatus.user.percent ?? 0, 100)}%"
					></div>
				</div>
			{/if}
			<div class="storage-row storage-row--team">
				<span class="storage-label">{m.settings_profile_storage_team_total()}</span>
				<span
					class="storage-value"
					class:storage-value--warn={data.storageStatus.team.state === 'warn'}
					class:storage-value--over={data.storageStatus.team.state === 'over'}
				>
					{data.storageStatus.team.usedFormatted} / {data.storageStatus.team
						.quotaFormatted}
					({data.storageStatus.team.percent}%)
				</span>
			</div>
			<div class="storage-progress">
				<div
					class="storage-progress__bar"
					class:storage-progress__bar--warn={data.storageStatus.team.state === 'warn'}
					class:storage-progress__bar--over={data.storageStatus.team.state === 'over'}
					style="width: {Math.min(data.storageStatus.team.percent, 100)}%"
				></div>
			</div>
			{#if data.storageStatus.user.noticeActive}
				<p class="storage-notice">
					{m.settings_profile_storage_notice()}
				</p>
			{/if}
		</div>
	</div>

	<!-- Danger zone: Delete account -->
	<div class="card card--danger">
		<h2 class="card-title card-title--danger">{m.settings_profile_danger_zone()}</h2>
		{#if deleteEmailSent}
			<p class="danger-description form-msg--success" role="status">
				{m.settings_profile_delete_email_sent({ email: data.user.email })}
			</p>
			<button
				type="button"
				class="btn-cancel"
				onclick={() => {
					deleteEmailSent = false;
					deleteConfirmOpen = false;
					deleteConfirmText = '';
				}}
			>
				{m.cancel()}
			</button>
		{:else if !deleteConfirmOpen}
			<p class="danger-description">
				{m.settings_profile_delete_desc()}
			</p>
			<button
				type="button"
				class="btn-danger"
				onclick={() => {
					deleteConfirmOpen = true;
					deleteConfirmText = '';
					deleteError = null;
				}}
			>
				{m.settings_profile_delete_start()}
			</button>
		{:else}
			<p class="danger-description">
				{m.settings_profile_delete_confirm_prompt({
					phrase: m.settings_profile_delete_phrase(),
				})}
			</p>
			<input
				type="text"
				class="field-input danger-confirm-input"
				bind:value={deleteConfirmText}
				placeholder={m.settings_profile_delete_phrase()}
				aria-label={m.settings_profile_delete_confirm_aria()}
				onkeydown={(e) => {
					if (e.key === 'Escape') {
						deleteConfirmOpen = false;
					}
				}}
			/>
			{#if deleteError}
				<p class="form-msg form-msg--error" role="alert">{deleteError}</p>
			{/if}
			<div class="danger-actions">
				<button
					type="button"
					class="btn-danger"
					disabled={deleteConfirmText !== deleteConfirmPhrase || deleteSubmitting}
					onclick={handleDeleteAccount}
				>
					{deleteSubmitting
						? m.settings_profile_deleting()
						: m.settings_profile_delete_confirm()}
				</button>
				<button
					type="button"
					class="btn-cancel"
					onclick={() => {
						deleteConfirmOpen = false;
						deleteConfirmText = '';
					}}
				>
					{m.cancel()}
				</button>
			</div>
		{/if}
	</div>
</div>

<style>
	.profile-page {
		max-width: 640px;
	}

	.page-title {
		margin: 0 0 var(--space-6);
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
		margin-bottom: var(--space-6);
	}

	.card-title {
		margin: 0 0 var(--space-4);
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		line-height: var(--line-height-tight);
	}

	.profile-form,
	.appearance-form,
	/* ── Storage info ── */
	.storage-info {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.storage-row {
		display: flex;
		justify-content: space-between;
		align-items: center;
		font-size: var(--text-sm);
		padding: var(--space-1) 0;
	}

	.storage-row--team {
		margin-top: var(--space-2);
		padding-top: var(--space-2);
		border-top: 1px solid var(--color-border);
	}

	.storage-label {
		color: var(--color-text-secondary);
	}

	.storage-value {
		font-variant-numeric: tabular-nums;
		font-weight: var(--font-weight-medium);
	}

	.storage-value--warn {
		color: var(--color-warning, #f59e0b);
	}

	.storage-value--over {
		color: var(--color-danger);
		font-weight: var(--font-weight-semibold);
	}

	.storage-progress {
		height: 6px;
		border-radius: 3px;
		background: var(--color-border);
		overflow: hidden;
	}

	.storage-progress__bar {
		height: 100%;
		border-radius: 3px;
		background: var(--color-accent);
		transition: width var(--transition-slow);
	}

	.storage-progress__bar--warn {
		background: var(--color-warning, #f59e0b);
	}

	.storage-progress__bar--over {
		background: var(--color-danger);
	}

	.storage-notice {
		font-size: var(--text-sm);
		color: var(--color-danger);
		background: color-mix(in srgb, var(--color-danger) 8%, transparent);
		border: 1px solid color-mix(in srgb, var(--color-danger) 25%, transparent);
		border-radius: var(--radius-md);
		padding: var(--space-3) var(--space-4);
		margin-top: var(--space-2);
	}

	.gamification-form {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}

	.field-hint {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}

	.field-hint--warning {
		margin-block: var(--space-2);
		color: var(--color-warning, #b45309);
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

	/* Radio-group used by the layout-preferences card */
	.radio-group {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		border: 0;
		padding: 0;
		margin: 0;
	}

	.radio-group > .field-label {
		padding: 0 0 var(--space-2);
		display: block;
	}

	.radio-row {
		display: flex;
		align-items: flex-start;
		gap: var(--space-3);
		padding: var(--space-3);
		min-height: var(--touch-target);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		cursor: pointer;
		transition:
			border-color var(--transition-fast),
			background var(--transition-fast);
	}

	.radio-row:hover {
		border-color: color-mix(in srgb, var(--color-accent) 35%, var(--color-border));
		background: var(--color-bg-secondary);
	}

	.radio-row:has(input:checked) {
		border-color: var(--color-accent);
		background: var(--color-accent-subtle);
	}

	.radio-row input[type='radio'] {
		margin-top: 3px;
		flex-shrink: 0;
		accent-color: var(--color-accent);
	}

	.radio-row__body {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.radio-row__title {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text);
	}

	.radio-row__hint {
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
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

	.field-input:disabled {
		opacity: 0.65;
		cursor: not-allowed;
		background: var(--color-bg-secondary);
	}

	select.field-input {
		cursor: pointer;
	}

	.role-value {
		margin: 0;
		min-height: var(--touch-target);
		display: flex;
		align-items: center;
		font-size: var(--text-sm);
		font-weight: 500;
	}

	.form-actions {
		padding-top: var(--space-2);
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
		transition:
			opacity var(--transition-fast),
			filter var(--transition-fast);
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

	.toggle {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: var(--touch-target);
		cursor: pointer;
		user-select: none;
	}

	.toggle-input {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		margin: -1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border: 0;
	}

	.toggle-track {
		position: relative;
		flex-shrink: 0;
		width: 44px;
		height: 24px;
		border-radius: var(--radius-full, 999px);
		background: var(--color-border);
		transition: background var(--transition-fast);
	}

	.toggle-input:checked + .toggle-track {
		background: var(--color-accent);
	}

	.toggle-thumb {
		position: absolute;
		top: 2px;
		left: 2px;
		width: 20px;
		height: 20px;
		border-radius: 50%;
		background: var(--color-text-inverse);
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.15);
		transition: transform var(--transition-fast);
	}

	.toggle-input:checked + .toggle-track .toggle-thumb {
		transform: translateX(20px);
	}

	.toggle-input:focus-visible + .toggle-track {
		box-shadow:
			0 0 0 2px var(--color-bg),
			0 0 0 4px var(--color-accent);
	}

	.toggle-label {
		font-size: var(--text-sm);
		color: var(--color-text);
	}

	/* ── Avatar section ── */
	.avatar-section {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	.avatar-preview {
		position: relative;
		width: 80px;
		height: 80px;
		border-radius: 50%;
		background: var(--color-accent-subtle, rgba(59, 130, 246, 0.12));
		display: flex;
		align-items: center;
		justify-content: center;
		overflow: hidden;
		flex-shrink: 0;
		border: 2px solid var(--color-border);
	}

	.avatar-img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.avatar-initials {
		font-size: 1.5rem;
		font-weight: 600;
		color: var(--color-accent, #3b82f6);
		letter-spacing: 0.02em;
		user-select: none;
	}

	.avatar-uploading-overlay {
		position: absolute;
		inset: 0;
		background: rgba(0, 0, 0, 0.4);
		display: flex;
		align-items: center;
		justify-content: center;
		border-radius: 50%;
	}

	.avatar-spinner {
		width: 24px;
		height: 24px;
		border: 2px solid rgba(255, 255, 255, 0.4);
		border-top-color: #fff;
		border-radius: 50%;
		animation: avatar-spin 0.7s linear infinite;
		display: block;
	}

	@keyframes avatar-spin {
		to {
			transform: rotate(360deg);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.avatar-spinner {
			animation: none;
			opacity: 0.6;
		}
	}

	.avatar-actions {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.avatar-upload-label {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		cursor: pointer;
		min-height: 36px;
		padding: 0 var(--space-3);
		font-size: var(--text-sm);
		font-weight: 500;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-sm);
		background: var(--color-surface);
		color: var(--color-text);
		transition: background var(--transition-fast);
		font-family: inherit;

		&:hover:not(.disabled) {
			background: var(--color-bg-secondary);
		}

		&.disabled {
			opacity: 0.6;
			cursor: not-allowed;
		}
	}

	.avatar-file-input {
		position: absolute;
		width: 1px;
		height: 1px;
		opacity: 0;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
	}

	.btn-ghost {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		padding: 0 var(--space-3);
		min-height: 36px;
		border: none;
		border-radius: var(--radius-sm);
		background: transparent;
		font-size: var(--text-sm);
		font-weight: 500;
		cursor: pointer;
		font-family: inherit;
		transition:
			background var(--transition-fast),
			color var(--transition-fast);
		color: var(--color-text-secondary);

		&:hover:not(:disabled) {
			background: var(--color-bg-secondary);
			color: var(--color-text);
		}

		&:disabled {
			opacity: 0.5;
			cursor: not-allowed;
		}
	}

	.btn-ghost--danger {
		color: var(--color-danger, #ef4444);

		&:hover:not(:disabled) {
			background: rgba(239, 68, 68, 0.08);
			color: var(--color-danger, #ef4444);
		}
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

	.danger-confirm-input {
		max-width: 320px;
		border-color: rgba(239, 68, 68, 0.4);
	}

	.danger-confirm-input:focus {
		border-color: var(--color-danger, #ef4444);
		box-shadow: 0 0 0 2px rgba(239, 68, 68, 0.15);
	}

	.danger-actions {
		display: flex;
		gap: var(--space-3);
		align-items: center;
		margin-top: var(--space-4);
		flex-wrap: wrap;
	}

	.btn-danger {
		display: inline-flex;
		align-items: center;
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
		transition: background 0.1s;
	}

	.btn-danger:hover:not(:disabled) {
		background: rgba(239, 68, 68, 0.08);
	}

	.btn-danger:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}

	.btn-cancel {
		display: inline-flex;
		align-items: center;
		padding: var(--space-2) var(--space-4);
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-border);
		background: transparent;
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		font-family: inherit;
		cursor: pointer;
		min-height: 36px;
	}

	.btn-cancel:hover {
		background: var(--color-surface-hover);
	}

	/* ── Email change section ── */
	.email-change-form {
		display: flex;
		gap: var(--space-2);
		flex-wrap: wrap;
		margin-top: var(--space-2);
	}

	.email-change-form .field-input {
		flex: 1;
		min-width: 200px;
	}

	.email-change-pending {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-3);
		border-radius: var(--radius-sm);
		background: var(--color-accent-subtle, rgba(59, 130, 246, 0.08));
		border: 1px solid rgba(59, 130, 246, 0.2);
		font-size: var(--text-sm);
		color: var(--color-text);
		flex-wrap: wrap;
	}

	.email-change-pending svg {
		flex-shrink: 0;
		color: var(--color-accent);
	}

	.email-change-pending span {
		flex: 1;
		min-width: 0;
	}
</style>
