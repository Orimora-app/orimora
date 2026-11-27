<script lang="ts">
	import type { PageData } from './$types';
	import * as m from '#lib/paraglide/messages.js';

	const GiB = 1024 * 1024 * 1024;

	interface TeamStatus {
		usedBytes: number;
		usedFormatted: string;
		quotaBytes: number;
		quotaFormatted: string;
		isCustomQuota: boolean;
		percent: number;
		state: 'ok' | 'warn' | 'over';
		byKind: {
			attachment: number;
			attachmentFormatted: string;
			avatar: number;
			avatarFormatted: string;
			teamLogo: number;
			teamLogoFormatted: string;
		};
	}

	interface MemberStatus {
		id: string;
		name: string;
		email: string;
		avatarUrl: string | null;
		usedBytes: number;
		usedFormatted: string;
		softLimitBytes: number | null;
		softLimitFormatted: string | null;
		percent: number | null;
		state: 'ok' | 'warn' | 'over';
		noticeActive: boolean;
	}

	interface MemberEditState {
		softLimitGib: string;
		saving: boolean;
		success: boolean;
		error: string | null;
	}

	let { data }: { data: PageData } = $props();

	// Team status — starts from SSR data, refreshed by API
	let teamStatus = $state<TeamStatus>(data.teamStatus);
	let members = $state<MemberStatus[]>([]);
	let loading = $state(true);
	let loadError = $state<string | null>(null);

	// Team quota form
	let teamQuotaGib = $state(bytesToGibString(data.teamStatus.quotaBytes));
	let quotaSaving = $state(false);
	let quotaError = $state<string | null>(null);
	let quotaSuccess = $state(false);

	// Per-member edit state keyed by userId
	let memberEdits = $state<Record<string, MemberEditState>>({});

	function bytesToGibString(bytes: number): string {
		return (bytes / GiB).toFixed(2);
	}

	function gibStringToBytes(gib: string): number | null {
		const n = parseFloat(gib);
		if (isNaN(n) || n < 0) return null;
		return Math.round(n * GiB);
	}

	function clampPercent(p: number): number {
		return Math.min(Math.max(p, 0), 100);
	}

	function getMemberEdit(id: string): MemberEditState {
		if (!memberEdits[id]) {
			memberEdits[id] = { softLimitGib: '', saving: false, success: false, error: null };
		}
		return memberEdits[id];
	}

	async function loadStatus(): Promise<void> {
		loading = true;
		loadError = null;
		try {
			const res = await fetch('/api/admin/storage.status');
			const json = (await res.json()) as {
				ok: boolean;
				data?: {
					team: TeamStatus & {
						defaultQuotaBytes: number;
						defaultQuotaFormatted: string;
					};
					members: MemberStatus[];
				};
				error?: string;
			};
			if (!res.ok || !json.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
			teamStatus = json.data!.team;
			members = json.data!.members;
			for (const member of members) {
				memberEdits[member.id] = {
					softLimitGib:
						member.softLimitBytes != null
							? bytesToGibString(member.softLimitBytes)
							: '',
					saving: false,
					success: false,
					error: null,
				};
			}
		} catch (err) {
			loadError = err instanceof Error ? err.message : m.settings_admin_storage_load_failed();
		} finally {
			loading = false;
		}
	}

	async function saveTeamQuota(): Promise<void> {
		const bytes = gibStringToBytes(teamQuotaGib);
		if (bytes === null) {
			quotaError = m.settings_admin_storage_invalid_number_example();
			return;
		}
		quotaSaving = true;
		quotaError = null;
		try {
			const res = await fetch('/api/admin/storage.quota', {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'setTeamQuota', quotaBytes: bytes }),
			});
			const json = (await res.json()) as { ok: boolean; error?: string };
			if (!res.ok || !json.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
			quotaSuccess = true;
			setTimeout(() => {
				quotaSuccess = false;
			}, 2000);
			await loadStatus();
		} catch (err) {
			quotaError =
				err instanceof Error ? err.message : m.settings_admin_storage_save_failed();
		} finally {
			quotaSaving = false;
		}
	}

	async function resetTeamQuota(): Promise<void> {
		quotaSaving = true;
		quotaError = null;
		try {
			const res = await fetch('/api/admin/storage.quota', {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'setTeamQuota', quotaBytes: null }),
			});
			const json = (await res.json()) as { ok: boolean; error?: string };
			if (!res.ok || !json.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
			quotaSuccess = true;
			setTimeout(() => {
				quotaSuccess = false;
			}, 2000);
			await loadStatus();
			teamQuotaGib = bytesToGibString(teamStatus.quotaBytes);
		} catch (err) {
			quotaError =
				err instanceof Error ? err.message : m.settings_admin_storage_reset_failed();
		} finally {
			quotaSaving = false;
		}
	}

	async function saveSoftLimit(userId: string): Promise<void> {
		const edit = getMemberEdit(userId);
		const bytes = gibStringToBytes(edit.softLimitGib);
		if (bytes === null) {
			edit.error = m.settings_admin_storage_invalid_number();
			return;
		}
		edit.saving = true;
		edit.error = null;
		try {
			const res = await fetch('/api/admin/storage.quota', {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'setUserSoftLimit', userId, softLimitBytes: bytes }),
			});
			const json = (await res.json()) as { ok: boolean; error?: string };
			if (!res.ok || !json.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
			edit.success = true;
			setTimeout(() => {
				edit.success = false;
			}, 2000);
			await loadStatus();
		} catch (err) {
			edit.error =
				err instanceof Error ? err.message : m.settings_admin_storage_save_failed();
		} finally {
			edit.saving = false;
		}
	}

	async function removeSoftLimit(userId: string): Promise<void> {
		const edit = getMemberEdit(userId);
		edit.saving = true;
		edit.error = null;
		try {
			const res = await fetch('/api/admin/storage.quota', {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'setUserSoftLimit', userId, softLimitBytes: null }),
			});
			const json = (await res.json()) as { ok: boolean; error?: string };
			if (!res.ok || !json.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
			edit.success = true;
			edit.softLimitGib = '';
			setTimeout(() => {
				edit.success = false;
			}, 2000);
			await loadStatus();
		} catch (err) {
			edit.error =
				err instanceof Error ? err.message : m.settings_admin_storage_remove_failed();
		} finally {
			edit.saving = false;
		}
	}

	async function resetNotice(userId: string): Promise<void> {
		const edit = getMemberEdit(userId);
		edit.saving = true;
		edit.error = null;
		try {
			const res = await fetch('/api/admin/storage.quota', {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'resetNotice', userId }),
			});
			const json = (await res.json()) as { ok: boolean; error?: string };
			if (!res.ok || !json.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
			edit.success = true;
			setTimeout(() => {
				edit.success = false;
			}, 2000);
			await loadStatus();
		} catch (err) {
			edit.error =
				err instanceof Error ? err.message : m.settings_admin_storage_reset_failed();
		} finally {
			edit.saving = false;
		}
	}

	$effect(() => {
		void loadStatus();
	});
</script>

<svelte:head>
	<title>{m.settings_admin_storage_page_title()}</title>
</svelte:head>

<div class="storage-page">
	<h1 class="page-title">{m.settings_admin_storage_heading()}</h1>

	<!-- Team Storage Status -->
	<section class="card">
		<h2 class="card-title">{m.settings_admin_storage_team_storage()}</h2>

		<div class="quota-bar-wrap">
			<div
				class="quota-bar"
				class:quota-bar--warn={teamStatus.state === 'warn'}
				class:quota-bar--over={teamStatus.state === 'over'}
				style="--fill: {clampPercent(teamStatus.percent)}%"
				role="progressbar"
				aria-valuenow={teamStatus.percent}
				aria-valuemin={0}
				aria-valuemax={100}
				aria-label={m.settings_admin_storage_team_usage_aria({
					percent: teamStatus.percent,
				})}
			>
				<div class="quota-bar__fill"></div>
			</div>
			<div class="quota-bar-labels">
				<span class="quota-bar-used">
					{m.settings_admin_storage_used({ used: teamStatus.usedFormatted })}
				</span>
				<span class="quota-bar-total">
					{m.settings_admin_storage_limit({ quota: teamStatus.quotaFormatted })}
				</span>
			</div>
		</div>

		<div class="kind-breakdown">
			<div class="kind-item">
				<span class="kind-label">{m.settings_admin_storage_kind_attachments()}</span>
				<span class="kind-value">{teamStatus.byKind.attachmentFormatted}</span>
			</div>
			<div class="kind-item">
				<span class="kind-label">{m.settings_admin_storage_kind_avatars()}</span>
				<span class="kind-value">{teamStatus.byKind.avatarFormatted}</span>
			</div>
			<div class="kind-item">
				<span class="kind-label">{m.settings_admin_storage_kind_team_logo()}</span>
				<span class="kind-value">{teamStatus.byKind.teamLogoFormatted}</span>
			</div>
		</div>
	</section>

	<!-- Team Quota Edit -->
	<section class="card">
		<h2 class="card-title">{m.settings_admin_storage_edit_quota()}</h2>
		{#if teamStatus.isCustomQuota}
			<p class="quota-hint">
				{m.settings_admin_storage_custom_quota_active({
					quota: data.defaultQuotaFormatted,
				})}
			</p>
		{:else}
			<p class="quota-hint">
				{m.settings_admin_storage_default_quota_active({
					quota: data.defaultQuotaFormatted,
				})}
			</p>
		{/if}

		<form
			class="quota-form"
			onsubmit={(e) => {
				e.preventDefault();
				void saveTeamQuota();
			}}
		>
			<div class="form-field">
				<label for="team-quota-gib" class="form-label">
					{m.settings_admin_storage_quota_in_gib()}
				</label>
				<div class="input-row">
					<input
						id="team-quota-gib"
						class="form-input"
						type="number"
						min="0"
						step="0.5"
						bind:value={teamQuotaGib}
						disabled={quotaSaving}
						aria-describedby={quotaError ? 'quota-error' : undefined}
					/>
					<button class="btn btn--primary" type="submit" disabled={quotaSaving}>
						{quotaSaving
							? m.settings_admin_storage_saving()
							: m.settings_admin_storage_save()}
					</button>
					{#if teamStatus.isCustomQuota}
						<button
							class="btn btn--ghost"
							type="button"
							onclick={() => void resetTeamQuota()}
							disabled={quotaSaving}
						>
							{m.settings_admin_storage_restore_default()}
						</button>
					{/if}
					{#if quotaSuccess}
						<span class="success-note" aria-live="polite">
							{m.settings_admin_storage_saved_check()}
						</span>
					{/if}
				</div>
			</div>
			{#if quotaError}
				<p id="quota-error" class="form-error" role="alert">{quotaError}</p>
			{/if}
		</form>
	</section>

	<!-- Per-member usage -->
	<section class="card">
		<div class="card-header">
			<h2 class="card-title-inline">{m.settings_admin_storage_per_member()}</h2>
			<button
				class="btn-refresh"
				type="button"
				onclick={() => void loadStatus()}
				disabled={loading}
				aria-label={m.settings_admin_storage_refresh_aria()}
			>
				<svg
					width="13"
					height="13"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					class:spinning={loading}
					aria-hidden="true"
				>
					<polyline points="23 4 23 10 17 10" />
					<path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
				</svg>
				{loading ? m.settings_admin_storage_loading() : m.settings_admin_storage_refresh()}
			</button>
		</div>

		{#if loadError}
			<p class="load-error" role="alert">{loadError}</p>
		{:else if loading && members.length === 0}
			<div
				class="skeleton-list"
				aria-busy="true"
				aria-label={m.settings_admin_storage_loading_members_aria()}
			>
				{#each { length: 4 } as _, i (i)}
					<div class="skeleton-row">
						<div class="skeleton skeleton--avatar"></div>
						<div class="skeleton-text">
							<div class="skeleton skeleton--name"></div>
							<div class="skeleton skeleton--email"></div>
						</div>
						<div class="skeleton skeleton--bar"></div>
						<div class="skeleton skeleton--badge"></div>
					</div>
				{/each}
			</div>
		{:else if members.length === 0}
			<p class="empty-note">{m.settings_admin_storage_no_members()}</p>
		{:else}
			<div class="table-wrap">
				<table class="members-table">
					<thead>
						<tr>
							<th scope="col">{m.settings_admin_storage_th_name_email()}</th>
							<th scope="col">{m.settings_admin_storage_th_usage()}</th>
							<th scope="col">{m.settings_admin_storage_th_soft_limit()}</th>
							<th scope="col">{m.settings_admin_storage_th_status()}</th>
							<th scope="col">{m.settings_admin_storage_th_actions()}</th>
						</tr>
					</thead>
					<tbody>
						{#each members as member (member.id)}
							{@const edit = getMemberEdit(member.id)}
							<tr>
								<td class="td-name">
									<div class="member-info">
										{#if member.avatarUrl}
											<img
												src={member.avatarUrl}
												alt=""
												class="member-avatar"
												width="28"
												height="28"
												loading="lazy"
											/>
										{:else}
											<div
												class="member-avatar member-avatar--placeholder"
												aria-hidden="true"
											>
												{(member.name ?? member.email)
													.charAt(0)
													.toUpperCase()}
											</div>
										{/if}
										<div class="member-names">
											<span class="member-name">{member.name}</span>
											<span class="member-email">{member.email}</span>
										</div>
									</div>
								</td>
								<td class="td-usage">
									<div class="usage-cell">
										<span class="usage-formatted">{member.usedFormatted}</span>
										{#if member.percent !== null}
											<div
												class="mini-bar"
												class:mini-bar--warn={member.state === 'warn'}
												class:mini-bar--over={member.state === 'over'}
												style="--fill: {clampPercent(member.percent)}%"
												role="presentation"
											>
												<div class="mini-bar__fill"></div>
											</div>
										{/if}
									</div>
								</td>
								<td class="td-softlimit">
									<div class="softlimit-cell">
										<input
											class="form-input form-input--sm"
											type="number"
											min="0"
											step="0.5"
											placeholder={m.settings_admin_storage_soft_limit_placeholder()}
											bind:value={edit.softLimitGib}
											disabled={edit.saving}
											aria-label={m.settings_admin_storage_soft_limit_aria({
												name: member.name,
											})}
										/>
										<button
											class="btn btn--sm btn--primary"
											type="button"
											onclick={() => void saveSoftLimit(member.id)}
											disabled={edit.saving}
										>
											{m.settings_admin_storage_save()}
										</button>
										{#if member.softLimitBytes !== null}
											<button
												class="btn btn--sm btn--ghost"
												type="button"
												onclick={() => void removeSoftLimit(member.id)}
												disabled={edit.saving}
											>
												{m.settings_admin_storage_remove()}
											</button>
										{/if}
										{#if edit.success}
											<span class="success-note" aria-live="polite">✓</span>
										{/if}
										{#if edit.error}
											<span class="row-error" role="alert">{edit.error}</span>
										{/if}
									</div>
								</td>
								<td class="td-status">
									<span
										class="badge"
										class:badge--ok={member.state === 'ok'}
										class:badge--warn={member.state === 'warn'}
										class:badge--over={member.state === 'over'}
									>
										{#if member.state === 'ok'}
											{m.settings_admin_storage_status_ok()}
										{:else if member.state === 'warn'}
											{m.settings_admin_storage_status_warn()}
										{:else}
											{m.settings_admin_storage_status_over()}
										{/if}
									</span>
								</td>
								<td class="td-actions">
									{#if member.noticeActive}
										<button
											class="btn-link"
											type="button"
											onclick={() => void resetNotice(member.id)}
											disabled={edit.saving}
										>
											{m.settings_admin_storage_reset_notice()}
										</button>
									{:else}
										<span class="no-action">–</span>
									{/if}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}
	</section>
</div>

<style>
	.storage-page {
		max-width: 860px;
	}

	.page-title {
		margin: 0 0 var(--space-6);
		font-size: var(--text-xl);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}

	/* ── Card ── */
	.card {
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		padding: var(--space-6);
		margin-bottom: var(--space-6);
	}

	.card-title {
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		margin: 0 0 var(--space-4);
	}

	.card-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-bottom: var(--space-4);
	}

	.card-title-inline {
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		margin: 0;
	}

	/* ── Quota progress bar ── */
	.quota-bar-wrap {
		margin-bottom: var(--space-4);
	}

	.quota-bar {
		height: 10px;
		background: var(--color-border);
		border-radius: var(--radius-sm);
		overflow: hidden;
		margin-bottom: var(--space-2);
	}

	.quota-bar__fill {
		height: 100%;
		width: var(--fill, 0%);
		background: var(--color-success, #22c55e);
		border-radius: var(--radius-sm);
		transition: width 0.4s ease;
	}

	.quota-bar--warn .quota-bar__fill {
		background: #f59e0b;
	}

	.quota-bar--over .quota-bar__fill {
		background: var(--color-danger, #ef4444);
		width: 100%;
	}

	@media (prefers-reduced-motion: reduce) {
		.quota-bar__fill {
			transition: none;
		}
	}

	.quota-bar-labels {
		display: flex;
		justify-content: space-between;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}

	.quota-bar-used {
		font-weight: var(--font-weight-medium);
	}

	/* ── Kind breakdown ── */
	.kind-breakdown {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-3) var(--space-6);
	}

	.kind-item {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.kind-label {
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
		text-transform: uppercase;
		letter-spacing: 0.04em;
		font-weight: 500;
	}

	.kind-value {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text);
		font-variant-numeric: tabular-nums;
	}

	/* ── Quota form ── */
	.quota-hint {
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		margin: 0 0 var(--space-4);
	}

	.quota-form {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	.form-field {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.form-label {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text-secondary);
	}

	.input-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
	}

	.form-input {
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg);
		color: var(--color-text);
		font-size: var(--text-sm);
		font-family: inherit;
		width: 120px;
		min-height: 36px;
		transition: border-color var(--transition-fast);

		&:focus-visible {
			outline: 2px solid var(--color-accent);
			outline-offset: 1px;
			border-color: var(--color-accent);
		}

		&:disabled {
			opacity: 0.6;
			cursor: not-allowed;
		}
	}

	.form-input--sm {
		width: 100px;
		min-height: 32px;
		font-size: var(--text-xs);
		padding: var(--space-1) var(--space-2);
	}

	.form-error {
		font-size: var(--text-sm);
		color: var(--color-danger, #ef4444);
		margin: 0;
	}

	/* ── Buttons ── */
	.btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-height: var(--touch-target);
		padding: var(--space-2) var(--space-4);
		border-radius: var(--radius-md);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		font-family: inherit;
		border: none;
		cursor: pointer;
		white-space: nowrap;
		transition:
			background var(--transition-fast),
			opacity var(--transition-fast);

		&:disabled {
			opacity: 0.6;
			cursor: not-allowed;
		}
	}

	.btn--sm {
		min-height: 32px;
		padding: var(--space-1) var(--space-3);
		font-size: var(--text-xs);
	}

	.btn--primary {
		background: var(--color-accent);
		color: #fff;

		&:hover:not(:disabled) {
			background: var(
				--color-accent-hover,
				color-mix(in srgb, var(--color-accent) 85%, black)
			);
		}
	}

	.btn--ghost {
		background: transparent;
		border: 1px solid var(--color-border);
		color: var(--color-text-secondary);

		&:hover:not(:disabled) {
			background: var(--color-bg-secondary);
		}
	}

	.btn-link {
		background: none;
		border: none;
		padding: 0;
		color: var(--color-accent);
		font-size: var(--text-xs);
		font-family: inherit;
		cursor: pointer;
		text-decoration: underline;
		text-underline-offset: 2px;
		min-height: var(--touch-target);
		min-width: var(--touch-target);

		&:hover:not(:disabled) {
			color: var(--color-accent-hover, color-mix(in srgb, var(--color-accent) 85%, black));
		}

		&:disabled {
			opacity: 0.6;
			cursor: not-allowed;
		}
	}

	.btn-refresh {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		padding: var(--space-1) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-sm);
		background: transparent;
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		font-family: inherit;
		cursor: pointer;
		min-height: var(--touch-target);
		transition: background var(--transition-fast);

		&:hover:not(:disabled) {
			background: var(--color-bg-secondary);
		}

		&:disabled {
			opacity: 0.5;
			cursor: not-allowed;
		}
	}

	/* ── Success / error feedback ── */
	.success-note {
		font-size: var(--text-xs);
		color: var(--color-success, #22c55e);
		font-weight: var(--font-weight-medium);
		animation: fade-out 2s forwards;
	}

	@keyframes fade-out {
		0%,
		70% {
			opacity: 1;
		}
		100% {
			opacity: 0;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.success-note {
			animation: none;
		}
	}

	.row-error {
		font-size: var(--text-xs);
		color: var(--color-danger, #ef4444);
	}

	/* ── Spinner ── */
	.spinning {
		animation: spin 0.7s linear infinite;
	}

	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.spinning {
			animation: none;
		}
	}

	/* ── Load error ── */
	.load-error {
		font-size: var(--text-sm);
		color: var(--color-danger, #ef4444);
		margin: 0;
	}

	.empty-note {
		font-size: var(--text-sm);
		color: var(--color-text-tertiary);
		font-style: italic;
		margin: 0;
	}

	/* ── Skeleton ── */
	.skeleton-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	.skeleton-row {
		display: flex;
		align-items: center;
		gap: var(--space-3);
	}

	.skeleton-text {
		flex: 1;
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.skeleton {
		background: var(--color-border);
		border-radius: var(--radius-sm);
		animation: shimmer 1.5s ease-in-out infinite;
	}

	.skeleton--avatar {
		width: 28px;
		height: 28px;
		border-radius: 50%;
		flex-shrink: 0;
	}

	.skeleton--name {
		height: 12px;
		width: 120px;
	}

	.skeleton--email {
		height: 10px;
		width: 160px;
	}

	.skeleton--bar {
		height: 10px;
		width: 80px;
	}

	.skeleton--badge {
		height: 20px;
		width: 60px;
	}

	@keyframes shimmer {
		0% {
			opacity: 1;
		}
		50% {
			opacity: 0.4;
		}
		100% {
			opacity: 1;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.skeleton {
			animation: none;
		}
	}

	/* ── Members table ── */
	.table-wrap {
		overflow-x: auto;
		-webkit-overflow-scrolling: touch;
	}

	.members-table {
		width: 100%;
		border-collapse: collapse;
		font-size: var(--text-sm);
	}

	.members-table th {
		text-align: left;
		padding: var(--space-2) var(--space-3);
		font-weight: var(--font-weight-medium);
		color: var(--color-text-tertiary);
		font-size: var(--text-xs);
		text-transform: uppercase;
		letter-spacing: 0.04em;
		border-bottom: 1px solid var(--color-border);
		white-space: nowrap;
	}

	.members-table td {
		padding: var(--space-3);
		border-bottom: 1px solid var(--color-border);
		vertical-align: middle;
	}

	.members-table tbody tr:last-child td {
		border-bottom: none;
	}

	.members-table tbody tr:hover {
		background: var(--color-bg-secondary);
	}

	/* ── Member info cell ── */
	.member-info {
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}

	.member-avatar {
		width: 28px;
		height: 28px;
		border-radius: 50%;
		object-fit: cover;
		flex-shrink: 0;
	}

	.member-avatar--placeholder {
		display: flex;
		align-items: center;
		justify-content: center;
		background: var(--color-border);
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		font-weight: var(--font-weight-semibold);
	}

	.member-names {
		display: flex;
		flex-direction: column;
		gap: 1px;
		min-width: 0;
	}

	.member-name {
		font-weight: var(--font-weight-medium);
		color: var(--color-text);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		max-width: 180px;
	}

	.member-email {
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		max-width: 180px;
	}

	/* ── Usage cell ── */
	.usage-cell {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.usage-formatted {
		font-variant-numeric: tabular-nums;
	}

	.mini-bar {
		height: 4px;
		width: 80px;
		background: var(--color-border);
		border-radius: 2px;
		overflow: hidden;
	}

	.mini-bar__fill {
		height: 100%;
		width: var(--fill, 0%);
		background: var(--color-success, #22c55e);
		border-radius: 2px;
	}

	.mini-bar--warn .mini-bar__fill {
		background: #f59e0b;
	}

	.mini-bar--over .mini-bar__fill {
		background: var(--color-danger, #ef4444);
		width: 100%;
	}

	/* ── Soft limit cell ── */
	.softlimit-cell {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-1);
	}

	/* ── Badges ── */
	.badge {
		display: inline-block;
		font-size: var(--text-xs);
		font-weight: var(--font-weight-semibold);
		padding: 2px var(--space-2);
		border-radius: var(--radius-sm);
		white-space: nowrap;
	}

	.badge--ok {
		background: color-mix(in srgb, #22c55e 12%, transparent);
		color: #16a34a;
	}

	.badge--warn {
		background: color-mix(in srgb, #f59e0b 12%, transparent);
		color: #d97706;
	}

	.badge--over {
		background: color-mix(in srgb, #ef4444 12%, transparent);
		color: #dc2626;
	}

	/* ── Actions cell ── */
	.td-actions {
		white-space: nowrap;
	}

	.no-action {
		color: var(--color-text-tertiary);
		font-size: var(--text-xs);
	}

	/* ── Responsive ── */
	@media (max-width: 767px) {
		.card {
			padding: var(--space-4);
		}

		.input-row {
			flex-direction: column;
			align-items: flex-start;
		}

		.form-input {
			width: 100%;
		}

		.kind-breakdown {
			gap: var(--space-2) var(--space-4);
		}

		.member-name,
		.member-email {
			max-width: 120px;
		}

		.softlimit-cell {
			flex-direction: column;
			align-items: flex-start;
		}
	}
</style>
