<script lang="ts">
	import { onMount } from 'svelte';
	import * as m from '#lib/paraglide/messages.js';

	type PermissionLevel = 'read_only' | 'read_write' | 'admin';
	type AddType = 'user' | 'group';

	interface PermissionEntry {
		id: string;
		collectionId: string;
		permission: PermissionLevel;
		userId: string | null;
		groupId: string | null;
		userName: string | null;
		userEmail: string | null;
		groupName: string | null;
		groupColor: string | null;
	}

	interface TeamMember {
		id: string;
		name: string;
		// Optional: only present when the caller has a member/admin cap
		// (see EMAIL_VISIBILITY_CAPS in `/api/users.list/+server.ts`).
		// Members / Viewers / Collection-Owners without admin caps see
		// a redacted shape — render falls back to name-only below.
		email?: string;
	}

	interface Group {
		id: string;
		name: string;
		color: string | null;
		isSystem: boolean;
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
	let permissions = $state<PermissionEntry[]>([]);
	let isRestricted = $state(false);
	let teamMembers = $state<TeamMember[]>([]);
	let teamGroups = $state<Group[]>([]);
	let saving = $state(false);

	// Add-form state
	let addType = $state<AddType>('user');
	let addTargetId = $state('');
	let addLevel = $state<PermissionLevel>('read_write');

	let dialogEl = $state<HTMLDivElement | null>(null);
	let previouslyFocused: HTMLElement | null = null;

	const FOCUSABLE =
		'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

	/** Members not yet explicitly listed. */
	const availableMembers = $derived(
		teamMembers.filter((tm) => !permissions.some((p) => p.userId === tm.id))
	);

	/** Groups not yet explicitly listed. */
	const availableGroups = $derived(
		teamGroups.filter((g) => !permissions.some((p) => p.groupId === g.id))
	);

	/** Reset the add-form target when switching type. */
	$effect(() => {
		void addType;
		addTargetId = '';
	});

	async function fetchData() {
		loading = true;
		error = null;
		try {
			const [permRes, membersRes, groupsRes] = await Promise.all([
				fetch('/api/collections.permissions.list', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ collectionId }),
				}),
				fetch('/api/users.list'),
				fetch('/api/groups.list'),
			]);

			const permJson = (await permRes.json()) as {
				ok: boolean;
				data: { permissions: PermissionEntry[]; isRestricted: boolean };
			};
			const membersJson = (await membersRes.json()) as { ok: boolean; data: TeamMember[] };
			const groupsJson = (await groupsRes.json()) as { ok: boolean; data: Group[] };

			if (!permJson.ok) throw new Error('permissions');
			if (!membersJson.ok) throw new Error('members');
			if (!groupsJson.ok) throw new Error('groups');

			permissions = permJson.data.permissions;
			isRestricted = permJson.data.isRestricted;
			teamMembers = membersJson.data;
			teamGroups = groupsJson.data;
		} catch {
			error = m.collection_access_error();
		} finally {
			loading = false;
		}
	}

	async function toggleRestrict(value: boolean) {
		if (saving) return;
		saving = true;
		const previous = isRestricted;
		isRestricted = value;
		try {
			const res = await fetch('/api/collections.restrict', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ collectionId, restricted: value }),
			});
			const json = (await res.json()) as { ok: boolean };
			if (!json.ok) throw new Error();
			await fetchData();
		} catch {
			isRestricted = previous;
			error = m.collection_access_error();
		} finally {
			saving = false;
		}
	}

	async function removePermission(permissionId: string) {
		if (saving) return;
		saving = true;
		const snapshot = [...permissions];
		permissions = permissions.filter((p) => p.id !== permissionId);
		try {
			const res = await fetch('/api/collections.permissions.remove', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ permissionId, collectionId }),
			});
			const json = (await res.json()) as { ok: boolean };
			if (!json.ok) throw new Error();
		} catch {
			permissions = snapshot;
			error = m.collection_access_error();
		} finally {
			saving = false;
		}
	}

	async function submitAdd() {
		if (!addTargetId || saving) return;
		saving = true;
		error = null;
		try {
			const body =
				addType === 'user'
					? { collectionId, permission: addLevel, userId: addTargetId }
					: { collectionId, permission: addLevel, groupId: addTargetId };

			const res = await fetch('/api/collections.permissions.upsert', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(body),
			});
			const json = (await res.json()) as { ok: boolean };
			if (!json.ok) throw new Error();
			addTargetId = '';
			addLevel = 'read_write';
			await fetchData();
		} catch {
			error = m.collection_access_error();
		} finally {
			saving = false;
		}
	}

	function permissionLabel(level: PermissionLevel): string {
		if (level === 'read_only') return m.collection_access_permission_read_only();
		if (level === 'read_write') return m.collection_access_permission_read_write();
		return m.collection_access_permission_admin();
	}

	function entryLabel(entry: PermissionEntry): string {
		if (entry.userId) return entry.userName ?? entry.userEmail ?? entry.userId;
		return entry.groupName ?? entry.groupId ?? '';
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape' && open) {
			e.stopPropagation();
			onclose();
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
			void fetchData();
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
			if (e.target === e.currentTarget) onclose();
		}}
	>
		<div
			bind:this={dialogEl}
			class="modal"
			role="dialog"
			aria-modal="true"
			aria-labelledby="cam-title"
			tabindex="-1"
		>
			<!-- Header -->
			<div class="modal-header">
				<h2 id="cam-title" class="modal-title">
					{m.collection_access_modal_title({ name: collectionName })}
				</h2>
				<button class="close-btn" onclick={onclose} aria-label={m.modal_close_aria()}>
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

			<!-- Body -->
			<div class="modal-body">
				{#if loading}
					<p class="hint-text">{m.collection_access_loading()}</p>
				{:else if error && permissions.length === 0}
					<p class="error-text">{error}</p>
				{:else}
					<!-- Restrict toggle -->
					<div class="toggle-row">
						<label class="toggle-label" for="cam-restrict">
							{m.collection_access_restricted_label()}
						</label>
						<button
							id="cam-restrict"
							class="toggle-switch"
							class:active={isRestricted}
							role="switch"
							aria-checked={isRestricted}
							aria-label={m.collection_access_restricted_label()}
							disabled={saving}
							onclick={() => toggleRestrict(!isRestricted)}
							type="button"
						>
							<span class="toggle-thumb"></span>
						</button>
					</div>
					<p class="hint-text">
						{#if isRestricted}
							{m.collection_access_restricted_hint()}
						{:else}
							{m.collection_access_open_hint()}
						{/if}
					</p>

					{#if error}
						<p class="error-text" role="alert">{error}</p>
					{/if}

					{#if isRestricted}
						<!-- Who has access -->
						<section class="section" aria-label={m.collection_access_who_has_access()}>
							<h3 class="section-title">{m.collection_access_who_has_access()}</h3>

							{#if permissions.length === 0}
								<p class="hint-text">{m.collection_access_no_entries()}</p>
							{:else}
								<ul class="perm-list" role="list">
									{#each permissions as entry (entry.id)}
										{@const label = entryLabel(entry)}
										{@const isGroup = !!entry.groupId}
										{@const groupColor = entry.groupColor}
										<li class="perm-item">
											<!-- Avatar/icon -->
											<span
												class="perm-avatar"
												class:perm-avatar--group={isGroup}
												style={isGroup && groupColor
													? `--entry-color: ${groupColor}`
													: undefined}
												aria-hidden="true"
											>
												{#if isGroup}
													<svg
														width="12"
														height="12"
														viewBox="0 0 24 24"
														fill="none"
														stroke="currentColor"
														stroke-width="2"
														stroke-linecap="round"
													>
														<path
															d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"
														/>
														<circle cx="9" cy="7" r="4" />
														<path d="M23 21v-2a4 4 0 0 0-3-3.87" />
														<path d="M16 3.13a4 4 0 0 1 0 7.75" />
													</svg>
												{:else}
													{label.slice(0, 1).toUpperCase()}
												{/if}
											</span>

											<span class="perm-name">{label}</span>

											<!-- Type badge -->
											<span class="badge badge--type">
												{isGroup
													? m.collection_access_type_group()
													: m.collection_access_type_user()}
											</span>

											<!-- Level badge -->
											<span class="badge badge--level">
												{permissionLabel(entry.permission)}
											</span>

											<button
												class="remove-btn"
												onclick={() => removePermission(entry.id)}
												disabled={saving}
												aria-label="{m.collection_access_remove()} {label}"
											>
												<svg
													width="12"
													height="12"
													viewBox="0 0 24 24"
													fill="none"
													stroke="currentColor"
													stroke-width="2.5"
													stroke-linecap="round"
													aria-hidden="true"
												>
													<line x1="18" y1="6" x2="6" y2="18" /><line
														x1="6"
														y1="6"
														x2="18"
														y2="18"
													/>
												</svg>
											</button>
										</li>
									{/each}
								</ul>
							{/if}
						</section>

						<!-- Add section -->
						<section class="section" aria-label={m.collection_access_add_entry()}>
							<h3 class="section-title">{m.collection_access_add_entry()}</h3>

							<!-- Type toggle -->
							<div
								class="type-tabs"
								role="tablist"
								aria-label={m.collection_access_add_entry()}
							>
								<button
									role="tab"
									class="type-tab"
									class:active={addType === 'user'}
									aria-selected={addType === 'user'}
									onclick={() => (addType = 'user')}
									type="button"
								>
									<svg
										width="13"
										height="13"
										viewBox="0 0 24 24"
										fill="none"
										stroke="currentColor"
										stroke-width="2"
										stroke-linecap="round"
										aria-hidden="true"
									>
										<path
											d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"
										/><circle cx="12" cy="7" r="4" />
									</svg>
									{m.collection_access_tab_users()}
								</button>
								<button
									role="tab"
									class="type-tab"
									class:active={addType === 'group'}
									aria-selected={addType === 'group'}
									onclick={() => (addType = 'group')}
									type="button"
								>
									<svg
										width="13"
										height="13"
										viewBox="0 0 24 24"
										fill="none"
										stroke="currentColor"
										stroke-width="2"
										stroke-linecap="round"
										aria-hidden="true"
									>
										<path
											d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"
										/><circle cx="9" cy="7" r="4" />
										<path d="M23 21v-2a4 4 0 0 0-3-3.87" /><path
											d="M16 3.13a4 4 0 0 1 0 7.75"
										/>
									</svg>
									{m.collection_access_tab_groups()}
								</button>
							</div>

							<div class="add-form">
								{#if addType === 'user'}
									<select
										class="target-select"
										bind:value={addTargetId}
										aria-label={m.collection_access_tab_users()}
										disabled={availableMembers.length === 0 || saving}
									>
										<option value="" disabled>
											{m.collection_access_add_placeholder_user()}
										</option>
										{#each availableMembers as member (member.id)}
											<option value={member.id}>
												{member.email
													? `${member.name} – ${member.email}`
													: member.name}
											</option>
										{/each}
									</select>
								{:else}
									<select
										class="target-select"
										bind:value={addTargetId}
										aria-label={m.collection_access_tab_groups()}
										disabled={availableGroups.length === 0 || saving}
									>
										<option value="" disabled>
											{m.collection_access_add_placeholder_group()}
										</option>
										{#each availableGroups as group (group.id)}
											<option value={group.id}>
												{group.name}{group.isSystem
													? ' (' +
														m.collection_access_system_group() +
														')'
													: ''}
											</option>
										{/each}
									</select>
								{/if}

								<select
									class="level-select"
									bind:value={addLevel}
									aria-label={m.collection_access_permission_read_write()}
									disabled={saving}
								>
									<option value="read_only">
										{m.collection_access_permission_read_only()}
									</option>
									<option value="read_write">
										{m.collection_access_permission_read_write()}
									</option>
									<option value="admin">
										{m.collection_access_permission_admin()}
									</option>
								</select>

								<button
									class="add-btn"
									onclick={submitAdd}
									disabled={!addTargetId || saving}
									type="button"
								>
									{m.collection_access_add_btn()}
								</button>
							</div>
						</section>
					{/if}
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

	/* ── Header ── */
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

	/* ── Body ── */
	.modal-body {
		padding: var(--space-5);
		overflow-y: auto;
		-webkit-overflow-scrolling: touch;
		flex: 1;
		min-height: 0;
	}

	/* ── Toggle ── */
	.toggle-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-4);
		margin-bottom: var(--space-2);
	}

	.toggle-label {
		font-size: var(--text-sm, 14px);
		font-weight: var(--font-weight-medium, 500);
		color: var(--color-text, #1a1a1a);
		cursor: pointer;
		user-select: none;
	}

	.toggle-switch {
		position: relative;
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		width: 40px;
		height: 24px;
		border: none;
		border-radius: var(--radius-full, 9999px);
		background: var(--color-border-strong, #c5cdd3);
		cursor: pointer;
		padding: 0;
		transition: background var(--transition-base);
	}

	.toggle-switch:focus-visible {
		outline: 2px solid var(--color-accent, #0069db);
		outline-offset: 2px;
	}
	.toggle-switch.active {
		background: var(--color-accent, #0069db);
	}
	.toggle-switch:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.toggle-thumb {
		position: absolute;
		left: 3px;
		width: 18px;
		height: 18px;
		border-radius: var(--radius-full, 9999px);
		background: white;
		box-shadow: var(--shadow-xs);
		transition: transform var(--transition-base);
	}

	.toggle-switch.active .toggle-thumb {
		transform: translateX(16px);
	}

	/* ── Text helpers ── */
	.hint-text {
		font-size: var(--text-sm, 14px);
		color: var(--color-text-secondary, #4a5568);
		margin: 0 0 var(--space-3);
		line-height: var(--line-height-normal, 1.5);
	}

	.error-text {
		font-size: var(--text-sm, 14px);
		color: var(--color-danger, #d83737);
		margin: 0 0 var(--space-3);
		line-height: var(--line-height-normal, 1.5);
	}

	/* ── Sections ── */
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

	/* ── Permission list ── */
	.perm-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.perm-item {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md, 6px);
		background: var(--color-bg-secondary, #f8f9fa);
		min-height: var(--touch-target);
	}

	/* Avatar/icon */
	.perm-avatar {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 28px;
		height: 28px;
		border-radius: var(--radius-full, 9999px);
		background: var(--color-accent-subtle, #e8f0fe);
		color: var(--color-accent, #0069db);
		font-size: var(--text-xs, 12px);
		font-weight: var(--font-weight-semibold, 600);
	}

	.perm-avatar--group {
		border-radius: var(--radius-sm, 4px);
		background: color-mix(
			in srgb,
			var(--entry-color, var(--color-accent, #0069db)) 18%,
			var(--color-surface, #fff)
		);
		color: var(--entry-color, var(--color-accent, #0069db));
	}

	.perm-name {
		flex: 1;
		font-size: var(--text-sm, 14px);
		color: var(--color-text, #1a1a1a);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* ── Badges ── */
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
		background: var(--color-bg-tertiary, #f0f1f3);
		color: var(--color-text-secondary, #4a5568);
	}

	.badge--level {
		background: var(--color-accent-subtle, #e8f0fe);
		color: var(--color-accent, #0069db);
	}

	/* ── Remove button ── */
	.remove-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 28px;
		height: 28px;
		min-width: var(--touch-target);
		min-height: var(--touch-target);
		padding: 0;
		border: none;
		border-radius: var(--radius-sm, 4px);
		background: transparent;
		color: var(--color-text-tertiary, #9ca3af);
		cursor: pointer;
		transition:
			background var(--transition-fast),
			color var(--transition-fast);
	}

	.remove-btn:hover:not(:disabled) {
		background: var(--color-danger-subtle, #fde8e8);
		color: var(--color-danger, #d83737);
	}

	.remove-btn:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}

	/* ── Type tabs (User / Group toggle) ── */
	.type-tabs {
		display: flex;
		gap: 2px;
		padding: 3px;
		background: var(--color-bg-secondary, #f8f9fa);
		border-radius: var(--radius-md, 6px);
		margin-bottom: var(--space-3);
		width: fit-content;
	}

	.type-tab {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		padding: var(--space-1) var(--space-3);
		min-height: 32px;
		border: none;
		border-radius: calc(var(--radius-md, 6px) - 2px);
		background: transparent;
		color: var(--color-text-secondary, #4a5568);
		font-size: var(--text-sm, 14px);
		font-family: inherit;
		cursor: pointer;
		transition:
			background var(--transition-fast),
			color var(--transition-fast),
			box-shadow var(--transition-fast);
		white-space: nowrap;
	}

	.type-tab.active {
		background: var(--color-surface, #fff);
		color: var(--color-text, #1a1a1a);
		box-shadow: var(--shadow-xs);
	}

	.type-tab:focus-visible {
		outline: 2px solid var(--color-accent, #0069db);
		outline-offset: 1px;
	}

	/* ── Add form ── */
	.add-form {
		display: grid;
		grid-template-columns: 1fr;
		gap: var(--space-2);
	}

	@media (min-width: 480px) {
		.add-form {
			grid-template-columns: 1fr auto auto;
		}
	}

	.target-select,
	.level-select {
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

	.target-select:focus,
	.level-select:focus {
		outline: none;
		border-color: var(--color-accent, #0069db);
		box-shadow: 0 0 0 3px var(--color-accent-subtle, #e8f0fe);
	}

	.target-select:disabled,
	.level-select:disabled {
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
</style>
