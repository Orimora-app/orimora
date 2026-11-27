<script lang="ts">
	import type { PageData } from './$types';
	import * as m from '#lib/paraglide/messages.js';
	import { toast } from '#lib/stores/toast.svelte.ts';
	import { refreshAll } from '$app/navigation';

	interface Props {
		data: PageData;
	}

	let { data }: Props = $props();

	let running = $state(false);

	// DR-8: the private key is shown exactly once after setup.
	let recoveryCode = $state<string | null>(null);
	let recoveryFingerprint = $state<string | null>(null);
	let settingUp = $state(false);
	let ackStored = $state(false);
	let downloading = $state<string | null>(null);

	const encryption = $derived(data.encryption);

	// Uploads-backup mode (only relevant on the S3 storage backend).
	let uploadsMode = $state<'provider' | 'replicate'>(data.uploadsBackupMode);
	let uploadsModeSaving = $state(false);
	const uploadsModeOptions = [
		{
			value: 'provider' as const,
			label: m.backup_uploads_mode_provider,
			hint: m.backup_uploads_mode_provider_hint,
		},
		{
			value: 'replicate' as const,
			label: m.backup_uploads_mode_replicate,
			hint: m.backup_uploads_mode_replicate_hint,
		},
	];

	async function saveUploadsBackupMode() {
		uploadsModeSaving = true;
		try {
			const res = await fetch('/api/admin/backup.setUploadsBackupMode', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ mode: uploadsMode }),
			});
			const json = await res.json();
			if (res.ok && json.ok) {
				toast.success(m.backup_uploads_mode_saved());
				await refreshAll();
			} else {
				toast.error(json.error ?? m.backup_offsite_save_fail());
			}
		} catch {
			toast.error(m.backup_offsite_save_fail());
		} finally {
			uploadsModeSaving = false;
		}
	}

	async function setupEncryption(rotate = false) {
		if (rotate && !confirm(m.backup_enc_rotate_confirm())) return;
		settingUp = true;
		try {
			const res = await fetch('/api/admin/backup.setupEncryption', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ rotate }),
			});
			const json = await res.json();
			if (res.ok && json.ok) {
				recoveryCode = json.data.privateKey;
				recoveryFingerprint = json.data.fingerprint;
			} else {
				toast.error(json.error ?? m.backup_enc_setup_error());
			}
		} catch {
			toast.error(m.backup_enc_setup_error());
		} finally {
			settingUp = false;
		}
	}

	async function copyRecovery() {
		if (recoveryCode) {
			await navigator.clipboard.writeText(recoveryCode);
			toast.success(m.backup_enc_recovery_copied());
		}
	}

	function dismissRecovery() {
		recoveryCode = null;
		recoveryFingerprint = null;
		ackStored = false;
		refreshAll();
	}

	async function downloadBackup(artifact: 'db' | 'uploads') {
		downloading = artifact;
		try {
			// fetch (not a top-level navigation) so errors surface as a toast
			// instead of a raw 404/400 page. The endpoint encrypts on the fly.
			const res = await fetch(`/api/admin/backup.download?artifact=${artifact}`);
			if (!res.ok) {
				const msg = await res
					.json()
					.then((j) => j.error)
					.catch(() => null);
				toast.error(msg ?? m.backup_dl_error());
				return;
			}
			const blob = await res.blob();
			const cd = res.headers.get('Content-Disposition') ?? '';
			const name = /filename="([^"]+)"/.exec(cd)?.[1] ?? `orimora-${artifact}.age`;
			const url = URL.createObjectURL(blob);
			const a = document.createElement('a');
			a.href = url;
			a.download = name;
			a.click();
			URL.revokeObjectURL(url);
		} catch {
			toast.error(m.backup_dl_error());
		} finally {
			downloading = null;
		}
	}

	// ── Off-site destination (DR-15) ──
	type OffsiteProvider = 'b2' | 'sftp' | 'webdav';
	let showOffsiteForm = $state(false);
	let offProvider = $state<OffsiteProvider>('b2');
	let offFields = $state<Record<string, string>>({});
	let offTesting = $state(false);
	let offSaving = $state(false);
	let offTestResult = $state<{ ok: boolean; message: string } | null>(null);

	function offsiteBody(): Record<string, unknown> {
		const f = offFields;
		if (offProvider === 'b2')
			return { provider: 'b2', account: f.account, key: f.key, bucket: f.bucket };
		if (offProvider === 'sftp')
			return {
				provider: 'sftp',
				host: f.host,
				port: f.port ? Number(f.port) : undefined,
				user: f.user,
				pass: f.pass,
				path: f.path,
			};
		return {
			provider: 'webdav',
			url: f.url,
			vendor: f.vendor,
			user: f.user,
			pass: f.pass,
			path: f.path,
		};
	}

	async function testOffsite() {
		offTesting = true;
		offTestResult = null;
		try {
			const res = await fetch('/api/admin/backup.testOffsite', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(offsiteBody()),
			});
			const json = await res.json();
			offTestResult =
				res.ok && json.ok
					? json.data
					: { ok: false, message: json.error ?? m.backup_offsite_test_fail() };
		} catch {
			offTestResult = { ok: false, message: m.backup_offsite_test_fail() };
		} finally {
			offTesting = false;
		}
	}

	async function saveOffsite() {
		offSaving = true;
		try {
			const res = await fetch('/api/admin/backup.setOffsite', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(offsiteBody()),
			});
			const json = await res.json();
			if (res.ok && json.ok) {
				toast.success(m.backup_offsite_saved());
				showOffsiteForm = false;
				offFields = {};
				offTestResult = null;
				await refreshAll();
			} else {
				toast.error(json.error ?? m.backup_offsite_save_fail());
			}
		} catch {
			toast.error(m.backup_offsite_save_fail());
		} finally {
			offSaving = false;
		}
	}

	async function clearOffsite() {
		if (!confirm(m.backup_offsite_clear_confirm())) return;
		try {
			const res = await fetch('/api/admin/backup.setOffsite', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ clear: true }),
			});
			if (res.ok) {
				toast.success(m.backup_offsite_cleared());
				await refreshAll();
			} else {
				toast.error(m.backup_offsite_save_fail());
			}
		} catch {
			toast.error(m.backup_offsite_save_fail());
		}
	}

	async function triggerBackup() {
		running = true;
		const before = data.backupStatus.lastRun?.at ?? null;
		try {
			const res = await fetch('/api/admin/backup.trigger', { method: 'POST' });
			if (!res.ok) {
				toast.error(m.backup_run_error());
				return;
			}
			toast.success(m.backup_run_started());
			// Poll for the run to finish — surface success OR failure (instead of a
			// blind refresh that hides a failed backup).
			for (let i = 0; i < 20; i++) {
				await new Promise((r) => setTimeout(r, 2000));
				const status = await fetch('/api/admin/backup.status')
					.then((r) => r.json())
					.then((j) => j.data)
					.catch(() => null);
				const run = status?.lastRun;
				if (run && run.at !== before) {
					if (run.success) toast.success(m.backup_run_success());
					else toast.error(m.backup_run_failed());
					await refreshAll();
					return;
				}
			}
			// Timed out waiting — refresh anyway so any partial state shows.
			await refreshAll();
		} catch {
			toast.error(m.backup_run_error());
		} finally {
			running = false;
		}
	}

	function formatBytes(bytes: number): string {
		if (bytes < 1024) return `${bytes} B`;
		if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
		if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
		return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
	}

	function formatDate(iso: string): string {
		return new Date(iso).toLocaleString();
	}

	const status = $derived(data.backupStatus);
	const latestDb = $derived(status.recentBackups.find((b) => b.type === 'db') ?? null);
	const latestUploads = $derived(status.recentBackups.find((b) => b.type === 'uploads') ?? null);

	// ── Guided restore (DR: no in-app self-restore — generate the commands) ──
	let verifying = $state(false);
	let verifyResult = $state<{ ok: boolean; message: string } | null>(null);

	const restoreCmd = $derived.by(() => {
		const p = (status.backupPath ?? '/backups/orimora').replace(/\/$/, '');
		const db = latestDb?.filename ?? 'orimora-db-<timestamp>.dump';
		const up = latestUploads?.filename ?? 'uploads-<timestamp>.tar.gz';
		return [
			'# 1. Stop the app (no writes during restore)',
			'docker compose stop app',
			'',
			'# 2. Restore the database from the local dump',
			'pg_restore --clean --if-exists --no-owner --no-privileges \\',
			`  --dbname="$DATABASE_URL" ${p}/${db}`,
			'',
			'# 3. Restore uploads',
			`tar -xzf ${p}/${up} -C /app`,
			'',
			'# 4. Start the app (migrations run fail-closed on boot)',
			'docker compose up -d app',
		].join('\n');
	});

	async function copyRestore() {
		await navigator.clipboard.writeText(restoreCmd);
		toast.success(m.backup_restore_copied());
	}

	async function verifyLatest() {
		verifying = true;
		verifyResult = null;
		try {
			const res = await fetch('/api/admin/backup.verifyLatest', { method: 'POST' });
			const json = await res.json();
			verifyResult =
				res.ok && json.ok
					? json.data
					: { ok: false, message: json.error ?? m.backup_verify_fail() };
		} catch {
			verifyResult = { ok: false, message: m.backup_verify_fail() };
		} finally {
			verifying = false;
		}
	}
</script>

<svelte:head>
	<title>{m.backup_title()} – Orimora</title>
</svelte:head>

<div class="backup-page">
	<header class="backup-header">
		<h1>{m.backup_title()}</h1>
		<p class="backup-subtitle">{m.backup_subtitle()}</p>
	</header>

	<section class="backup-overview">
		<div class="backup-status-card">
			<div class="backup-status-row">
				<span class="backup-label">{m.backup_schedule_label()}</span>
				<span class="backup-value">
					{#if status.enabled}
						<span class="badge badge--ok">{m.backup_status_enabled()}</span>
						<code>{status.schedule}</code>
					{:else}
						<span class="badge badge--warn">{m.backup_status_disabled()}</span>
					{/if}
				</span>
			</div>

			<div class="backup-status-row">
				<span class="backup-label">{m.backup_path_label()}</span>
				<span class="backup-value"><code>{status.backupPath}</code></span>
			</div>

			<div class="backup-status-row">
				<span class="backup-label">{m.backup_last_label()}</span>
				<span class="backup-value">
					{#if latestDb || latestUploads}
						<span class="backup-last-types">
							<span>
								{m.backup_type_db()}:
								{#if latestDb}
									{formatDate(latestDb.createdAt)} ({formatBytes(
										latestDb.sizeBytes
									)})
								{:else}<span class="text-muted">{m.backup_never()}</span>{/if}
							</span>
							<span>
								{m.backup_type_uploads()}:
								{#if latestUploads}
									{formatDate(latestUploads.createdAt)} ({formatBytes(
										latestUploads.sizeBytes
									)})
								{:else}<span class="text-muted">{m.backup_never()}</span>{/if}
							</span>
						</span>
					{:else}
						<span class="text-muted">{m.backup_never()}</span>
					{/if}
				</span>
			</div>

			<div class="backup-status-row">
				<span class="backup-label">Health</span>
				<span class="backup-value">
					{#if status.healthOk}
						<span class="badge badge--ok">{m.backup_status_healthy()}</span>
					{:else}
						<span class="badge badge--warn">{m.backup_status_warning()}</span>
					{/if}
					<span class="text-muted">{status.healthMessage}</span>
				</span>
			</div>
		</div>

		{#if status.lastRun && !status.lastRun.success}
			<div class="backup-hint backup-hint--error">
				<p>{m.backup_last_run_failed({ at: formatDate(status.lastRun.at) })}</p>
			</div>
		{/if}

		{#if !status.enabled}
			<div class="backup-hint">
				<p>{m.backup_disabled_hint()}</p>
			</div>
		{/if}

		<div class="backup-actions">
			<button
				class="btn btn--primary"
				onclick={triggerBackup}
				disabled={running}
				type="button"
			>
				{running ? m.backup_running() : m.backup_run_now()}
			</button>
		</div>
	</section>

	<section class="backup-encryption">
		<h2>{m.backup_enc_title()}</h2>
		<p class="text-muted">{m.backup_enc_subtitle()}</p>

		{#if recoveryCode}
			<!-- DR-8: shown exactly once. Never re-fetchable. -->
			<div class="recovery-box">
				<h3>{m.backup_enc_recovery_title()}</h3>
				<p class="recovery-warn">{m.backup_enc_recovery_warn()}</p>
				<code class="recovery-code">{recoveryCode}</code>
				<div class="recovery-actions">
					<button class="btn btn--secondary" type="button" onclick={copyRecovery}>
						{m.backup_enc_recovery_copy()}
					</button>
				</div>
				<label class="recovery-ack">
					<input type="checkbox" bind:checked={ackStored} />
					{m.backup_enc_recovery_ack()}
				</label>
				<button
					class="btn btn--primary"
					type="button"
					disabled={!ackStored}
					onclick={dismissRecovery}
				>
					{m.backup_enc_recovery_done()}
				</button>
			</div>
		{:else}
			<div class="backup-status-card">
				<div class="backup-status-row">
					<span class="backup-label">{m.backup_enc_status_label()}</span>
					<span class="backup-value">
						{#if encryption.configured}
							<span class="badge badge--ok">{m.backup_enc_configured()}</span>
							<code>{encryption.fingerprint}</code>
						{:else}
							<span class="badge badge--warn">{m.backup_enc_not_configured()}</span>
						{/if}
					</span>
				</div>
				<div class="backup-status-row">
					<span class="backup-label">{m.backup_offsite_label()}</span>
					<span class="backup-value">
						{#if data.offsite.configured}
							<span class="badge badge--ok">{m.backup_enc_configured()}</span>
							{#if data.offsite.target}<code>{data.offsite.target}</code>{/if}
							{#if status.lastEgress}
								<span
									class="badge"
									class:badge--ok={status.lastEgress.offsite === 'ok'}
									class:badge--warn={status.lastEgress.offsite !== 'ok'}
								>
									{status.lastEgress.offsite}
								</span>
								<span class="text-muted">{formatDate(status.lastEgress.at)}</span>
							{:else}
								<span class="text-muted">{m.backup_offsite_pending()}</span>
							{/if}
						{:else}
							<span class="badge badge--warn">{m.backup_offsite_none()}</span>
						{/if}
					</span>
				</div>
			</div>

			<div class="backup-actions backup-enc-actions">
				{#if encryption.configured}
					<button
						class="btn btn--secondary"
						type="button"
						disabled={settingUp}
						onclick={() => setupEncryption(true)}
					>
						{m.backup_enc_rotate()}
					</button>
					<button
						class="btn btn--secondary"
						type="button"
						disabled={downloading !== null}
						onclick={() => downloadBackup('db')}
					>
						{m.backup_dl_db()}
					</button>
					<button
						class="btn btn--secondary"
						type="button"
						disabled={downloading !== null}
						onclick={() => downloadBackup('uploads')}
					>
						{m.backup_dl_uploads()}
					</button>
				{:else}
					<button
						class="btn btn--primary"
						type="button"
						disabled={settingUp}
						onclick={() => setupEncryption(false)}
					>
						{settingUp ? m.backup_enc_setting_up() : m.backup_enc_setup()}
					</button>
					<p class="text-muted">{m.backup_dl_needs_encryption()}</p>
				{/if}
			</div>

			<!-- Off-site destination config (DR-15) -->
			<div class="offsite-config">
				<div class="offsite-head">
					<h3>{m.backup_offsite_label()}</h3>
					<div class="offsite-head-actions">
						{#if data.offsite.configured}
							<button class="btn btn--secondary" type="button" onclick={clearOffsite}>
								{m.backup_offsite_remove()}
							</button>
						{/if}
						<button
							class="btn btn--secondary"
							type="button"
							onclick={() => (showOffsiteForm = !showOffsiteForm)}
						>
							{data.offsite.configured
								? m.backup_offsite_change()
								: m.backup_offsite_configure()}
						</button>
					</div>
				</div>

				{#if !data.offsite.configured && !showOffsiteForm}
					<p class="text-muted">{m.backup_offsite_hint()}</p>
				{/if}

				{#if showOffsiteForm}
					<div class="offsite-form">
						<label class="field">
							<span>{m.backup_offsite_provider()}</span>
							<select bind:value={offProvider} class="field-input">
								<option value="b2">Backblaze B2</option>
								<option value="sftp">SFTP</option>
								<option value="webdav">WebDAV</option>
							</select>
						</label>

						{#if offProvider === 'b2'}
							<label class="field">
								<span>Account / Key ID</span><input
									class="field-input"
									bind:value={offFields.account}
								/>
							</label>
							<label class="field">
								<span>Application Key</span><input
									class="field-input"
									type="password"
									bind:value={offFields.key}
								/>
							</label>
							<label class="field">
								<span>Bucket</span><input
									class="field-input"
									bind:value={offFields.bucket}
								/>
							</label>
						{:else if offProvider === 'sftp'}
							<label class="field">
								<span>Host</span><input
									class="field-input"
									bind:value={offFields.host}
								/>
							</label>
							<label class="field">
								<span>Port</span><input
									class="field-input"
									placeholder="22"
									bind:value={offFields.port}
								/>
							</label>
							<label class="field">
								<span>User</span><input
									class="field-input"
									bind:value={offFields.user}
								/>
							</label>
							<label class="field">
								<span>Passwort</span><input
									class="field-input"
									type="password"
									bind:value={offFields.pass}
								/>
							</label>
							<label class="field">
								<span>Pfad</span><input
									class="field-input"
									placeholder="orimora-backups"
									bind:value={offFields.path}
								/>
							</label>
						{:else}
							<label class="field">
								<span>WebDAV-URL</span><input
									class="field-input"
									placeholder="https://cloud.example.com/remote.php/dav/files/orimora/"
									bind:value={offFields.url}
								/>
							</label>
							<label class="field">
								<span>Vendor</span><input
									class="field-input"
									placeholder="nextcloud"
									bind:value={offFields.vendor}
								/>
							</label>
							<label class="field">
								<span>User</span><input
									class="field-input"
									bind:value={offFields.user}
								/>
							</label>
							<label class="field">
								<span>Passwort</span><input
									class="field-input"
									type="password"
									bind:value={offFields.pass}
								/>
							</label>
							<label class="field">
								<span>Pfad</span><input
									class="field-input"
									placeholder="orimora-backups"
									bind:value={offFields.path}
								/>
							</label>
						{/if}

						{#if offTestResult}
							<p class="offsite-test" class:offsite-test--ok={offTestResult.ok}>
								{offTestResult.ok ? '✓ ' : '✗ '}{offTestResult.message}
							</p>
						{/if}

						<div class="offsite-form-actions">
							<button
								class="btn btn--secondary"
								type="button"
								disabled={offTesting}
								onclick={testOffsite}
							>
								{offTesting ? m.backup_offsite_testing() : m.backup_offsite_test()}
							</button>
							<button
								class="btn btn--primary"
								type="button"
								disabled={offSaving}
								onclick={saveOffsite}
							>
								{m.backup_offsite_save()}
							</button>
						</div>
						<p class="text-muted offsite-note">{m.backup_offsite_encrypted_note()}</p>
					</div>
				{/if}
			</div>
		{/if}
	</section>

	{#if data.storageIsS3}
		<section class="backup-uploads-mode">
			<h2>{m.backup_uploads_mode_title()}</h2>
			<p class="text-muted">{m.backup_uploads_mode_hint()}</p>
			{#each uploadsModeOptions as option (option.value)}
				<label class="uploads-mode-option">
					<input type="radio" bind:group={uploadsMode} value={option.value} />
					<span>
						<strong>{option.label()}</strong>
						<span class="text-muted">{option.hint()}</span>
					</span>
				</label>
			{/each}
			<button
				class="btn btn--primary"
				disabled={uploadsModeSaving || uploadsMode === data.uploadsBackupMode}
				onclick={saveUploadsBackupMode}
			>
				{m.backup_uploads_mode_save()}
			</button>
		</section>
	{/if}

	<section class="backup-restore">
		<h2>{m.backup_restore_title()}</h2>
		<p class="text-muted">{m.backup_restore_intro()}</p>

		{#if latestDb || latestUploads}
			<div class="restore-cmd">
				<div class="restore-cmd-head">
					<span class="restore-cmd-label">{m.backup_restore_cmd_label()}</span>
					<button class="btn btn--secondary" type="button" onclick={copyRestore}>
						{m.backup_enc_recovery_copy()}
					</button>
				</div>
				<pre class="restore-pre">{restoreCmd}</pre>
			</div>
			<p class="text-muted">{m.backup_restore_offsite_note()}</p>

			<div class="backup-actions backup-enc-actions">
				<button
					class="btn btn--secondary"
					type="button"
					disabled={verifying}
					onclick={verifyLatest}
				>
					{verifying ? m.backup_verify_running() : m.backup_verify()}
				</button>
				{#if verifyResult}
					<span class="offsite-test" class:offsite-test--ok={verifyResult.ok}>
						{verifyResult.ok ? '✓ ' : '✗ '}{verifyResult.message}
					</span>
				{/if}
			</div>
		{:else}
			<p class="text-muted">{m.backup_restore_nothing()}</p>
		{/if}
	</section>

	<section class="backup-history">
		<h2>{m.backup_history_title()}</h2>

		{#if status.recentBackups.length === 0}
			<p class="text-muted">{m.backup_history_empty()}</p>
		{:else}
			<div class="backup-table-wrap">
				<table class="backup-table">
					<thead>
						<tr>
							<th>Filename</th>
							<th>Type</th>
							<th>Size</th>
							<th>Date</th>
						</tr>
					</thead>
					<tbody>
						{#each status.recentBackups as backup (backup.filename)}
							<tr>
								<td><code class="backup-filename">{backup.filename}</code></td>
								<td>
									<span
										class="badge"
										class:badge--db={backup.type === 'db'}
										class:badge--md={backup.type === 'markdown'}
										class:badge--uploads={backup.type === 'uploads'}
									>
										{backup.type === 'db'
											? m.backup_type_db()
											: backup.type === 'uploads'
												? m.backup_type_uploads()
												: m.backup_type_markdown()}
									</span>
								</td>
								<td>{formatBytes(backup.sizeBytes)}</td>
								<td>{formatDate(backup.createdAt)}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}
	</section>
</div>

<style>
	.backup-page {
		max-width: 720px;
	}

	.backup-header {
		margin-bottom: var(--space-6);
	}

	.backup-header h1 {
		font-size: var(--text-xl);
		font-weight: var(--font-weight-semibold);
		margin: 0 0 var(--space-1);
	}

	.backup-subtitle {
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
		margin: 0;
	}

	.backup-overview {
		margin-bottom: var(--space-8);
	}

	.backup-status-card {
		background: var(--color-bg-secondary);
		border-radius: var(--radius-lg);
		padding: var(--space-4);
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	.backup-status-row {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: var(--space-2) var(--space-4);
	}

	.backup-label {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text-secondary);
		min-width: 120px;
		flex-shrink: 0;
	}

	.backup-value {
		font-size: var(--text-sm);
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
	}

	.backup-value code {
		font-size: var(--text-xs);
		background: var(--color-bg);
		padding: 2px var(--space-2);
		border-radius: var(--radius-sm);
	}

	.badge {
		display: inline-block;
		font-size: var(--text-xs);
		font-weight: var(--font-weight-semibold);
		padding: 2px var(--space-2);
		border-radius: var(--radius-sm);
	}

	.badge--ok {
		background: color-mix(in srgb, #22c55e 12%, transparent);
		color: #16a34a;
	}

	.badge--warn {
		background: color-mix(in srgb, #f59e0b 12%, transparent);
		color: #d97706;
	}

	.badge--db {
		background: color-mix(in srgb, var(--color-accent) 12%, transparent);
		color: var(--color-accent);
	}

	.badge--md {
		background: color-mix(in srgb, #8b5cf6 12%, transparent);
		color: #7c3aed;
	}

	.badge--uploads {
		background: color-mix(in srgb, #0ea5e9 12%, transparent);
		color: #0284c7;
	}

	.backup-encryption {
		margin-top: var(--space-8);
		margin-bottom: var(--space-8);
	}

	.backup-encryption h2 {
		font-size: var(--text-lg);
		font-weight: var(--font-weight-semibold);
		margin: 0 0 var(--space-1);
	}

	.backup-encryption > .text-muted {
		display: block;
		margin-bottom: var(--space-4);
	}

	.backup-enc-actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
		align-items: center;
	}

	.btn--secondary {
		background: var(--color-bg-secondary);
		color: var(--color-text);
		border: 1px solid var(--color-border);
	}

	.btn--secondary:hover:not(:disabled) {
		background: var(--color-bg);
	}

	.recovery-box {
		border: 2px solid #d97706;
		background: color-mix(in srgb, #f59e0b 8%, transparent);
		border-radius: var(--radius-lg);
		padding: var(--space-4);
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	.recovery-box h3 {
		margin: 0;
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
	}

	.recovery-warn {
		margin: 0;
		font-size: var(--text-sm);
		color: #b45309;
		font-weight: var(--font-weight-medium);
	}

	.recovery-code {
		display: block;
		font-size: var(--text-xs);
		background: var(--color-bg);
		padding: var(--space-3);
		border-radius: var(--radius-sm);
		word-break: break-all;
		user-select: all;
	}

	.recovery-actions {
		display: flex;
		gap: var(--space-2);
	}

	.recovery-ack {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-sm);
	}

	.offsite-config {
		margin-top: var(--space-5);
		border-top: 1px solid var(--color-border);
		padding-top: var(--space-4);
	}

	.offsite-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.offsite-head h3 {
		margin: 0;
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
	}

	.offsite-head-actions {
		display: flex;
		gap: var(--space-2);
	}

	.offsite-form {
		margin-top: var(--space-4);
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		max-width: 480px;
	}

	.field {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		font-size: var(--text-sm);
	}

	.field-input {
		min-height: 40px;
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-surface, var(--color-bg));
		color: var(--color-text);
		font-family: inherit;
		font-size: var(--text-sm);
	}

	.offsite-form-actions {
		display: flex;
		gap: var(--space-2);
	}

	.offsite-test {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-danger, #dc2626);
	}

	.offsite-test--ok {
		color: var(--color-success, #16a34a);
	}

	.offsite-note {
		margin: 0;
	}

	.backup-last-types {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.backup-restore {
		margin-top: var(--space-6);
		margin-bottom: var(--space-8);
	}

	.backup-restore h2 {
		font-size: var(--text-lg);
		font-weight: var(--font-weight-semibold);
		margin: 0 0 var(--space-1);
	}

	.restore-cmd {
		margin: var(--space-3) 0;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		overflow: hidden;
	}

	.restore-cmd-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3);
		background: var(--color-bg-secondary);
		border-bottom: 1px solid var(--color-border);
	}

	.restore-cmd-label {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text-secondary);
	}

	.restore-pre {
		margin: 0;
		padding: var(--space-3);
		overflow-x: auto;
		font-size: var(--text-xs);
		line-height: 1.5;
		white-space: pre;
		color: var(--color-text);
	}

	.text-muted {
		color: var(--color-text-tertiary);
		font-size: var(--text-sm);
	}

	.backup-hint {
		margin-top: var(--space-4);
		padding: var(--space-3) var(--space-4);
		background: color-mix(in srgb, #f59e0b 8%, transparent);
		border-radius: var(--radius-md);
		border-left: 3px solid #f59e0b;
	}

	.backup-hint p {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}

	.backup-hint--error {
		background: color-mix(in srgb, var(--color-danger, #dc2626) 8%, transparent);
		border-left-color: var(--color-danger, #dc2626);
	}

	.backup-actions {
		margin-top: var(--space-4);
	}

	.btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-height: var(--touch-target);
		padding: var(--space-2) var(--space-5);
		border-radius: var(--radius-md);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		border: none;
		cursor: pointer;
		transition:
			background var(--transition-fast),
			opacity var(--transition-fast);
	}

	.btn:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}

	.btn--primary {
		background: var(--color-accent);
		color: #fff;
	}

	.btn--primary:hover:not(:disabled) {
		background: var(--color-accent-hover, color-mix(in srgb, var(--color-accent) 85%, black));
	}

	.backup-uploads-mode {
		margin-block-start: var(--space-8);
	}

	.uploads-mode-option {
		display: flex;
		gap: var(--space-3);
		align-items: flex-start;
		padding-block: var(--space-2);
		cursor: pointer;
	}

	.uploads-mode-option span {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.uploads-mode-option input {
		margin-block-start: var(--space-1);
	}

	.backup-history {
		margin-top: var(--space-6);
	}

	.backup-history h2 {
		font-size: var(--text-lg);
		font-weight: var(--font-weight-semibold);
		margin: 0 0 var(--space-4);
	}

	.backup-table-wrap {
		overflow-x: auto;
		-webkit-overflow-scrolling: touch;
	}

	.backup-table {
		width: 100%;
		border-collapse: collapse;
		font-size: var(--text-sm);
	}

	.backup-table th {
		text-align: left;
		padding: var(--space-2) var(--space-3);
		font-weight: var(--font-weight-medium);
		color: var(--color-text-tertiary);
		font-size: var(--text-xs);
		text-transform: uppercase;
		letter-spacing: 0.04em;
		border-bottom: 1px solid var(--color-border);
	}

	.backup-table td {
		padding: var(--space-2) var(--space-3);
		border-bottom: 1px solid var(--color-border);
		vertical-align: middle;
	}

	.backup-table tbody tr:hover {
		background: var(--color-bg-secondary);
	}

	.backup-filename {
		font-size: var(--text-xs);
		word-break: break-all;
	}

	@media (max-width: 767px) {
		.backup-status-row {
			flex-direction: column;
			gap: var(--space-1);
		}

		.backup-label {
			min-width: 0;
		}
	}
</style>
