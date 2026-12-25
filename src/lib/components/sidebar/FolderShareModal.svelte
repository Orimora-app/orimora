<script lang="ts">
	/**
	 * Folder-share manager (internal/backlog/design-folder-share.md). Connects a collection
	 * to an external service (static site / CMS) by minting a restricted,
	 * read-only, **published-only** API key scoped to that one folder. The raw
	 * token is shown ONCE on creation. Structure + styling mirror
	 * `CollectionAccessModal` (single modal idiom: overlay, focus trap, bottom
	 * sheet on mobile); data flows through the `/api/folderShares.*` routes.
	 */
	import { onMount } from 'svelte';
	import * as m from '#lib/paraglide/messages.js';

	type ServiceType = 'static_site' | 'cms';
	type PickType = ServiceType | 'git_mirror';

	interface ShareRow {
		id: string;
		collectionId: string;
		serviceType: ServiceType;
		createdAt: string;
		keyPrefix: string;
		lastUsedAt: string | null;
	}

	interface GitMirrorConn {
		id: string;
		repoUrl: string;
		branch: string;
		pathPrefix: string;
		enabled: boolean;
		lastSyncedAt: string | null;
		lastErrorAt: string | null;
		lastErrorMessage: string | null;
	}

	interface Props {
		collectionId: string;
		collectionName: string;
		open: boolean;
		onclose: () => void;
	}

	let { collectionId, collectionName, open, onclose }: Props = $props();

	let loading = $state(false);
	let error = $state<string | null>(null);
	let shares = $state<ShareRow[]>([]);
	let saving = $state(false);

	let newServiceType = $state<PickType>('static_site');
	// Raw token of the just-created share — shown ONCE, then cleared on close.
	let createdToken = $state<string | null>(null);
	let copied = $state(false);

	// Git-mirror (push) connections + create form.
	let gitConns = $state<GitMirrorConn[]>([]);
	let gitForm = $state({ repoUrl: '', branch: '', pathPrefix: '', token: '' });

	let dialogEl = $state<HTMLDivElement | null>(null);
	let previouslyFocused: HTMLElement | null = null;

	const FOCUSABLE =
		'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

	/** Pull endpoint the consumer points its service at (client-only). */
	const pullEndpoint = $derived(
		typeof window !== 'undefined'
			? `${window.location.origin}/api/v1/documents`
			: '/api/v1/documents'
	);

	function serviceLabel(type: ServiceType): string {
		return type === 'cms' ? m.folder_share_service_cms() : m.folder_share_service_static_site();
	}

	function formatDate(iso: string): string {
		const d = new Date(iso);
		return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString();
	}

	async function fetchShares() {
		loading = true;
		error = null;
		try {
			const res = await fetch('/api/folderShares.list', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ collectionId }),
			});
			const json = (await res.json()) as { ok: boolean; data?: { shares: ShareRow[] } };
			if (!json.ok || !json.data) throw new Error('list');
			shares = json.data.shares;
		} catch {
			error = m.folder_share_error();
		} finally {
			loading = false;
		}
	}

	async function createShare() {
		if (saving) return;
		saving = true;
		error = null;
		createdToken = null;
		copied = false;
		try {
			const res = await fetch('/api/folderShares.create', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ collectionId, serviceType: newServiceType }),
			});
			const json = (await res.json()) as { ok: boolean; data?: { token: string } };
			if (!json.ok || !json.data) throw new Error('create');
			createdToken = json.data.token;
			await fetchShares();
		} catch {
			error = m.folder_share_error();
		} finally {
			saving = false;
		}
	}

	async function revokeShare(id: string) {
		if (saving) return;
		if (!window.confirm(m.folder_share_revoke_confirm())) return;
		saving = true;
		error = null;
		const snapshot = [...shares];
		shares = shares.filter((s) => s.id !== id);
		try {
			const res = await fetch('/api/folderShares.revoke', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ id }),
			});
			const json = (await res.json()) as { ok: boolean };
			if (!json.ok) throw new Error('revoke');
		} catch {
			shares = snapshot;
			error = m.folder_share_error();
		} finally {
			saving = false;
		}
	}

	async function fetchGitMirror() {
		try {
			const res = await fetch('/api/folderConnections.gitMirror.list', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ collectionId }),
			});
			const json = (await res.json()) as {
				ok: boolean;
				data?: { connections: GitMirrorConn[] };
			};
			gitConns = json.ok && json.data ? json.data.connections : [];
		} catch {
			/* non-fatal — the read-share section still works */
		}
	}

	async function createGitMirror() {
		if (saving || !gitForm.repoUrl.trim() || !gitForm.token.trim()) return;
		saving = true;
		error = null;
		try {
			const res = await fetch('/api/folderConnections.gitMirror.create', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					collectionId,
					repoUrl: gitForm.repoUrl.trim(),
					branch: gitForm.branch.trim() || undefined,
					pathPrefix: gitForm.pathPrefix.trim() || undefined,
					token: gitForm.token.trim(),
				}),
			});
			const json = (await res.json()) as { ok: boolean; error?: string };
			if (!json.ok) throw new Error(json.error ?? 'create');
			gitForm = { repoUrl: '', branch: '', pathPrefix: '', token: '' };
			await fetchGitMirror();
		} catch (err) {
			error =
				err instanceof Error && err.message !== 'create'
					? err.message
					: m.folder_share_error();
		} finally {
			saving = false;
		}
	}

	async function resyncGitMirror(id: string) {
		if (saving) return;
		saving = true;
		error = null;
		try {
			const res = await fetch('/api/folderConnections.resync', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ connectionId: id }),
			});
			if (!((await res.json()) as { ok: boolean }).ok) throw new Error('resync');
		} catch {
			error = m.folder_share_error();
		} finally {
			saving = false;
		}
	}

	async function revokeGitMirror(id: string) {
		if (saving) return;
		if (!window.confirm(m.git_mirror_revoke_confirm())) return;
		saving = true;
		error = null;
		const snapshot = [...gitConns];
		gitConns = gitConns.filter((c) => c.id !== id);
		try {
			const res = await fetch('/api/folderShares.revoke', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ id }),
			});
			if (!((await res.json()) as { ok: boolean }).ok) throw new Error('revoke');
		} catch {
			gitConns = snapshot;
			error = m.folder_share_error();
		} finally {
			saving = false;
		}
	}

	async function copyToken() {
		if (!createdToken) return;
		try {
			await navigator.clipboard.writeText(createdToken);
			copied = true;
			setTimeout(() => (copied = false), 2000);
		} catch {
			// Clipboard denied — the token stays visible for manual copy.
		}
	}

	function close() {
		createdToken = null;
		copied = false;
		onclose();
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape' && open) {
			e.stopPropagation();
			close();
			return;
		}
		if (e.key === 'Tab' && open && dialogEl) {
			const focusable = [...dialogEl.querySelectorAll<HTMLElement>(FOCUSABLE)];
			const first = focusable[0];
			const last = focusable[focusable.length - 1];
			if (!first || !last) return;
			if (e.shiftKey && document.activeElement === first) {
				e.preventDefault();
				last.focus();
			} else if (!e.shiftKey && document.activeElement === last) {
				e.preventDefault();
				first.focus();
			}
		}
	}

	$effect(() => {
		if (open) {
			previouslyFocused = document.activeElement as HTMLElement | null;
			void fetchShares();
			void fetchGitMirror();
			requestAnimationFrame(() => {
				const firstFocusable = dialogEl?.querySelector<HTMLElement>(
					'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
				);
				(firstFocusable ?? dialogEl)?.focus();
			});
		} else if (!open && previouslyFocused) {
			previouslyFocused.focus();
			previouslyFocused = null;
		}
	});

	onMount(() => {
		window.addEventListener('keydown', handleKeydown, { capture: true });
		return () => window.removeEventListener('keydown', handleKeydown, { capture: true });
	});
</script>

{#if open}
	<div
		class="overlay"
		role="presentation"
		onclick={(e) => {
			if (e.target === e.currentTarget) close();
		}}
	>
		<div
			bind:this={dialogEl}
			class="modal"
			role="dialog"
			aria-modal="true"
			aria-labelledby="fsm-title"
			tabindex="-1"
		>
			<div class="modal-header">
				<h2 id="fsm-title" class="modal-title">
					{m.folder_share_modal_title({ name: collectionName })}
				</h2>
				<button class="close-btn" onclick={close} aria-label={m.modal_close_aria()}>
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
						<line x1="18" y1="6" x2="6" y2="18" />
						<line x1="6" y1="6" x2="18" y2="18" />
					</svg>
				</button>
			</div>

			<div class="modal-body">
				<p class="hint-text">{m.folder_share_intro()}</p>
				<p class="hint-text hint-text--note">{m.folder_share_published_only_note()}</p>

				{#if error}
					<p class="error-text" role="alert">{error}</p>
				{/if}

				<!-- Token shown once after creation -->
				{#if createdToken}
					<section class="section token-box" aria-label={m.folder_share_token_title()}>
						<h3 class="section-title">{m.folder_share_token_title()}</h3>
						<p class="hint-text hint-text--warning">{m.folder_share_token_warning()}</p>
						<div class="token-row">
							<code class="token-value">{createdToken}</code>
							<button class="copy-btn" onclick={copyToken} type="button">
								{copied
									? m.folder_share_token_copied()
									: m.folder_share_token_copy()}
							</button>
						</div>
						<h3 class="section-title section-title--spaced">
							{m.folder_share_endpoint_label()}
						</h3>
						<code class="token-value token-value--block">{pullEndpoint}</code>
					</section>
				{/if}

				<!-- Create -->
				<section class="section" aria-label={m.folder_share_create_title()}>
					<h3 class="section-title">{m.folder_share_create_title()}</h3>
					<div class="add-form">
						<select
							class="target-select"
							bind:value={newServiceType}
							aria-label={m.folder_share_service_label()}
							disabled={saving}
						>
							<option value="static_site">
								{m.folder_share_service_static_site()}
							</option>
							<option value="cms">{m.folder_share_service_cms()}</option>
							<option value="git_mirror">
								{m.folder_share_service_git_mirror()}
							</option>
						</select>
						{#if newServiceType !== 'git_mirror'}
							<button
								class="add-btn"
								onclick={createShare}
								disabled={saving}
								type="button"
							>
								{saving ? m.folder_share_creating() : m.folder_share_create_btn()}
							</button>
						{/if}
					</div>

					{#if newServiceType === 'git_mirror'}
						<div class="git-form">
							<input
								class="target-select"
								type="url"
								bind:value={gitForm.repoUrl}
								placeholder="https://github.com/org/repo"
								aria-label={m.git_mirror_repo_url()}
							/>
							<input
								class="target-select"
								type="text"
								bind:value={gitForm.branch}
								placeholder={m.git_mirror_branch_ph()}
								aria-label={m.git_mirror_branch()}
							/>
							<input
								class="target-select"
								type="text"
								bind:value={gitForm.pathPrefix}
								placeholder={m.git_mirror_path_ph()}
								aria-label={m.git_mirror_path()}
							/>
							<input
								class="target-select"
								type="password"
								autocomplete="off"
								bind:value={gitForm.token}
								placeholder={m.git_mirror_token_ph()}
								aria-label={m.git_mirror_token()}
							/>
							<button
								class="add-btn"
								onclick={createGitMirror}
								disabled={saving ||
									!gitForm.repoUrl.trim() ||
									!gitForm.token.trim()}
								type="button"
							>
								{saving ? m.folder_share_creating() : m.git_mirror_connect_btn()}
							</button>
						</div>
						<p class="hint-text hint-text--service">{m.git_mirror_hint()}</p>
					{:else}
						<p class="hint-text hint-text--service">
							{#if newServiceType === 'cms'}
								{m.folder_share_service_cms_hint()}
							{:else}
								{m.folder_share_service_static_site_hint()}
							{/if}
						</p>
					{/if}
				</section>

				<!-- Existing shares -->
				<section class="section" aria-label={m.folder_share_list_title()}>
					<h3 class="section-title">{m.folder_share_list_title()}</h3>
					{#if loading}
						<p class="hint-text">{m.folder_share_loading()}</p>
					{:else if shares.length === 0}
						<p class="hint-text">{m.folder_share_empty()}</p>
					{:else}
						<ul class="share-list" role="list">
							{#each shares as share (share.id)}
								<li class="share-item">
									<span class="share-main">
										<span class="badge badge--type">
											{serviceLabel(share.serviceType)}
										</span>
										<code class="share-prefix">{share.keyPrefix}…</code>
									</span>
									<span class="share-date">{formatDate(share.createdAt)}</span>
									<button
										class="remove-btn"
										onclick={() => revokeShare(share.id)}
										disabled={saving}
										aria-label="{m.folder_share_revoke()} {share.keyPrefix}"
									>
										{m.folder_share_revoke()}
									</button>
								</li>
							{/each}
						</ul>
					{/if}
				</section>

				<!-- Git-mirror connections -->
				{#if gitConns.length > 0}
					<section class="section" aria-label={m.git_mirror_list_title()}>
						<h3 class="section-title">{m.git_mirror_list_title()}</h3>
						<ul class="share-list" role="list">
							{#each gitConns as conn (conn.id)}
								<li class="git-item">
									<div class="git-main">
										<code class="git-repo">{conn.repoUrl}</code>
										<span class="git-meta">
											{conn.branch || 'main'}
											{#if !conn.enabled}
												· <span class="git-paused">
													{m.git_mirror_paused()}
												</span>
											{:else if conn.lastSyncedAt}
												· {formatDate(conn.lastSyncedAt)}
											{/if}
										</span>
										{#if conn.lastErrorMessage}
											<span class="git-error">{conn.lastErrorMessage}</span>
										{/if}
									</div>
									<button
										class="copy-btn"
										onclick={() => resyncGitMirror(conn.id)}
										disabled={saving}
										type="button"
									>
										{m.git_mirror_resync()}
									</button>
									<button
										class="remove-btn"
										onclick={() => revokeGitMirror(conn.id)}
										disabled={saving}
										aria-label={m.git_mirror_disconnect()}
									>
										{m.git_mirror_disconnect()}
									</button>
								</li>
							{/each}
						</ul>
					</section>
				{/if}
			</div>
		</div>
	</div>
{/if}

<style>
	.overlay {
		position: fixed;
		inset: 0;
		z-index: var(--z-modal, 400);
		display: flex;
		align-items: center;
		justify-content: center;
		padding: var(--space-4);
		background: rgba(0, 0, 0, 0.45);
		backdrop-filter: blur(2px);
		animation: overlay-in 0.15s ease;
	}

	@keyframes overlay-in {
		from {
			opacity: 0;
		}
		to {
			opacity: 1;
		}
	}

	.modal {
		position: relative;
		background: var(--color-surface, #fff);
		border: 1px solid var(--color-border, #e8ebed);
		border-radius: var(--radius-lg, 8px);
		width: calc(100vw - 32px);
		max-width: 520px;
		max-height: calc(100dvh - 64px);
		display: flex;
		flex-direction: column;
		box-shadow: var(--shadow-lg);
		animation: modal-in 0.15s ease;
		outline: none;
		overflow: hidden;
	}

	@keyframes modal-in {
		from {
			opacity: 0;
			transform: scale(0.96) translateY(-4px);
		}
		to {
			opacity: 1;
			transform: scale(1) translateY(0);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.overlay,
		.modal {
			animation: none;
		}
	}

	/* Mobile: bottom sheet */
	@media (max-width: 479px) {
		.overlay {
			align-items: flex-end;
			padding: 0;
		}
		.modal {
			width: 100%;
			max-width: 100%;
			border-radius: var(--radius-lg, 8px) var(--radius-lg, 8px) 0 0;
			max-height: 90dvh;
			padding-bottom: env(safe-area-inset-bottom);
		}
	}

	.modal-header {
		display: flex;
		align-items: flex-start;
		gap: var(--space-3);
		padding: var(--space-5) var(--space-5) var(--space-4);
		border-bottom: 1px solid var(--color-border, #e8ebed);
		flex-shrink: 0;
	}

	.modal-title {
		flex: 1;
		font-size: var(--text-base, 15px);
		font-weight: var(--font-weight-semibold, 600);
		color: var(--color-text, #1a1a1a);
		margin: 0;
		line-height: var(--line-height-tight, 1.3);
	}

	.close-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: var(--touch-target);
		height: var(--touch-target);
		margin: -10px -10px -10px 0;
		padding: 0;
		border: none;
		border-radius: var(--radius-md, 6px);
		background: transparent;
		color: var(--color-text-tertiary, #718096);
		cursor: pointer;
		transition:
			background var(--transition-fast),
			color var(--transition-fast);
	}

	.close-btn:hover {
		background: var(--color-bg-secondary, #f8f9fa);
		color: var(--color-text, #1a1a1a);
	}

	.modal-body {
		padding: var(--space-5);
		overflow-y: auto;
		-webkit-overflow-scrolling: touch;
		flex: 1;
		min-height: 0;
	}

	.hint-text {
		font-size: var(--text-sm, 14px);
		color: var(--color-text-secondary, #4a5568);
		margin: 0 0 var(--space-3);
		line-height: var(--line-height-normal, 1.5);
	}

	.hint-text--note {
		font-size: var(--text-xs, 12px);
		color: var(--color-text-tertiary, #718096);
	}

	.hint-text--service {
		margin-top: var(--space-2);
		margin-bottom: 0;
		font-size: var(--text-xs, 12px);
		color: var(--color-text-tertiary, #718096);
	}

	.hint-text--warning {
		color: var(--color-warning-text, #92600a);
	}

	.error-text {
		font-size: var(--text-sm, 14px);
		color: var(--color-danger, #d83737);
		margin: 0 0 var(--space-3);
		line-height: var(--line-height-normal, 1.5);
	}

	.section {
		margin-top: var(--space-5);
	}

	.section-title {
		font-size: var(--text-xs, 12px);
		font-weight: var(--font-weight-semibold, 600);
		color: var(--color-text-tertiary, #718096);
		text-transform: uppercase;
		letter-spacing: 0.06em;
		margin: 0 0 var(--space-3);
	}

	.section-title--spaced {
		margin-top: var(--space-4);
	}

	/* Token box */
	.token-box {
		padding: var(--space-4);
		border: 1px solid var(--color-warning-border, #f0d9a8);
		border-radius: var(--radius-md, 6px);
		background: var(--color-warning-subtle, #fdf6e7);
	}

	.token-row {
		display: flex;
		align-items: stretch;
		gap: var(--space-2);
	}

	.token-value {
		flex: 1;
		display: block;
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border, #e8ebed);
		border-radius: var(--radius-md, 6px);
		background: var(--color-surface, #fff);
		color: var(--color-text, #1a1a1a);
		font-family: var(--font-mono, monospace);
		font-size: var(--text-xs, 12px);
		word-break: break-all;
		overflow-wrap: anywhere;
	}

	.token-value--block {
		display: block;
	}

	.copy-btn {
		flex-shrink: 0;
		padding: 0 var(--space-4);
		min-height: var(--touch-target);
		border: 1px solid var(--color-border, #e8ebed);
		border-radius: var(--radius-md, 6px);
		background: var(--color-surface, #fff);
		color: var(--color-text, #1a1a1a);
		font-size: var(--text-sm, 14px);
		font-family: inherit;
		cursor: pointer;
		transition: background var(--transition-fast);
	}

	.copy-btn:hover {
		background: var(--color-bg-secondary, #f8f9fa);
	}

	/* Add form (service select + create) */
	.add-form {
		display: grid;
		grid-template-columns: 1fr;
		gap: var(--space-2);
	}

	@media (min-width: 480px) {
		.add-form {
			grid-template-columns: 1fr auto;
		}
	}

	.target-select {
		height: var(--touch-target);
		padding: 0 var(--space-3);
		border: 1px solid var(--color-border, #e8ebed);
		border-radius: var(--radius-md, 6px);
		background: var(--color-surface, #fff);
		color: var(--color-text, #1a1a1a);
		font-size: var(--text-sm, 14px);
		font-family: inherit;
		transition: border-color var(--transition-fast);
		width: 100%;
		box-sizing: border-box;
	}

	.target-select:focus {
		outline: none;
		border-color: var(--color-accent, #0069db);
		box-shadow: 0 0 0 3px var(--color-accent-subtle, #e8f0fe);
	}

	.target-select:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.add-btn {
		height: var(--touch-target);
		padding: 0 var(--space-4);
		border: none;
		border-radius: var(--radius-md, 6px);
		background: var(--color-accent, #0069db);
		color: var(--color-on-accent, #fff);
		font-size: var(--text-sm, 14px);
		font-weight: var(--font-weight-medium, 500);
		font-family: inherit;
		cursor: pointer;
		white-space: nowrap;
		transition: background var(--transition-fast);
		width: 100%;
	}

	@media (min-width: 480px) {
		.add-btn {
			width: auto;
		}
	}

	.add-btn:hover:not(:disabled) {
		background: var(--color-accent-hover, #0052b3);
	}
	.add-btn:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	/* Share list */
	.share-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.share-item {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md, 6px);
		background: var(--color-bg-secondary, #f8f9fa);
		min-height: var(--touch-target);
	}

	.share-main {
		flex: 1;
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-width: 0;
	}

	.share-prefix {
		font-family: var(--font-mono, monospace);
		font-size: var(--text-xs, 12px);
		color: var(--color-text-secondary, #4a5568);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.share-date {
		font-size: 11px;
		color: var(--color-text-tertiary, #718096);
		white-space: nowrap;
		flex-shrink: 0;
	}

	.badge {
		display: inline-flex;
		align-items: center;
		padding: 2px var(--space-2);
		border-radius: var(--radius-sm, 4px);
		font-size: 11px;
		font-weight: var(--font-weight-medium, 500);
		white-space: nowrap;
		flex-shrink: 0;
	}

	.badge--type {
		background: var(--color-accent-subtle, #e8f0fe);
		color: var(--color-accent, #0069db);
	}

	.remove-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		min-width: var(--touch-target);
		min-height: var(--touch-target);
		padding: 0 var(--space-2);
		border: none;
		border-radius: var(--radius-sm, 4px);
		background: transparent;
		color: var(--color-danger, #d83737);
		font-size: var(--text-xs, 12px);
		font-family: inherit;
		cursor: pointer;
		transition: background var(--transition-fast);
	}

	.remove-btn:hover:not(:disabled) {
		background: var(--color-danger-subtle, #fde8e8);
	}

	.remove-btn:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}

	/* Git-mirror */
	.git-form {
		display: grid;
		grid-template-columns: 1fr;
		gap: var(--space-2);
		margin-top: var(--space-2);
	}

	.git-item {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md, 6px);
		background: var(--color-bg-secondary, #f8f9fa);
		min-height: var(--touch-target);
	}

	.git-main {
		flex: 1;
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}

	.git-repo {
		font-family: var(--font-mono, monospace);
		font-size: var(--text-xs, 12px);
		color: var(--color-text, #1a1a1a);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.git-meta {
		font-size: 11px;
		color: var(--color-text-tertiary, #718096);
	}

	.git-paused {
		color: var(--color-warning-text, #92600a);
		font-weight: var(--font-weight-medium, 500);
	}

	.git-error {
		font-size: 11px;
		color: var(--color-danger, #d83737);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
</style>
