<script lang="ts">
	import { enhance } from '$app/forms';
	import { refreshAll } from '$app/navigation';
	import * as m from '#lib/paraglide/messages.js';
	import { TAG_COLOR_PRESETS } from '#lib/utils/tag-presets.ts';
	import { canClient } from '#lib/utils/can.ts';
	import type { PageData, ActionData } from './$types';

	type Tag = {
		id: string;
		name: string;
		color: string | null;
		teamId: string;
		createdAt: Date;
		documentCount: number;
	};

	type AclEntry = {
		id: string;
		permission: 'read_only' | 'read_write' | 'admin';
		userId: string | null;
		groupId: string | null;
		userName: string | null;
		userEmail: string | null;
		groupName: string | null;
	};

	let { data, form }: { data: PageData & { capabilities: string[] }; form: ActionData } =
		$props();

	let searchQuery = $state('');
	let editingTag = $state<Tag | null>(null);
	let deletingTag = $state<Tag | null>(null);
	let selectedColor = $state<string>(TAG_COLOR_PRESETS[0]);
	let tagName = $state('');
	let formError = $state<string | null>(null);

	let createDialog = $state<HTMLDialogElement | null>(null);
	let deleteDialog = $state<HTMLDialogElement | null>(null);

	// Permissions drawer
	let permissionsTag = $state<Tag | null>(null);
	let permissionsDrawerOpen = $state(false);
	let aclEntries = $state<AclEntry[]>([]);
	let aclLoading = $state(false);
	let aclError = $state<string | null>(null);
	let addTargetType = $state<'user' | 'group'>('user');
	let addTargetId = $state('');
	let addPermission = $state<'read_only' | 'read_write' | 'admin'>('read_write');
	let addingAcl = $state(false);

	const canManageTagPermissions = $derived(
		canClient(data.capabilities ?? [], 'tag.manage_permissions')
	);

	const filteredTags = $derived(
		searchQuery.trim() === ''
			? data.tags
			: data.tags.filter((t: Tag) =>
					t.name.toLowerCase().includes(searchQuery.trim().toLowerCase())
				)
	);

	function openCreateModal() {
		editingTag = null;
		tagName = '';
		selectedColor =
			TAG_COLOR_PRESETS[Math.floor(Math.random() * TAG_COLOR_PRESETS.length)] ??
			TAG_COLOR_PRESETS[0];
		formError = null;
		createDialog?.showModal();
	}

	function openEditModal(tag: Tag) {
		editingTag = tag;
		tagName = tag.name;
		selectedColor = tag.color ?? TAG_COLOR_PRESETS[0];
		formError = null;
		createDialog?.showModal();
	}

	function closeCreateModal() {
		editingTag = null;
		formError = null;
		createDialog?.close();
	}

	function openDeleteModal(tag: Tag) {
		deletingTag = tag;
		formError = null;
		deleteDialog?.showModal();
	}

	function closeDeleteModal() {
		deletingTag = null;
		formError = null;
		deleteDialog?.close();
	}

	async function openPermissionsDrawer(tag: Tag) {
		permissionsTag = tag;
		permissionsDrawerOpen = true;
		await loadAclEntries(tag.id);
	}

	function closePermissionsDrawer() {
		permissionsDrawerOpen = false;
		permissionsTag = null;
		aclEntries = [];
		aclError = null;
	}

	async function loadAclEntries(tagId: string) {
		aclLoading = true;
		aclError = null;
		try {
			const res = await fetch('/api/tagPermissions.list', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ tagId }),
			});
			const json = await res.json();
			if (json.ok) aclEntries = json.data;
			else aclError = json.error ?? 'Unknown error';
		} catch {
			aclError = 'Failed to load permissions';
		} finally {
			aclLoading = false;
		}
	}

	async function addAclEntry() {
		if (!permissionsTag || !addTargetId.trim()) return;
		addingAcl = true;
		aclError = null;
		try {
			const body: Record<string, unknown> = {
				tagId: permissionsTag.id,
				permission: addPermission,
			};
			if (addTargetType === 'user') body.userId = addTargetId.trim();
			else body.groupId = addTargetId.trim();

			const res = await fetch('/api/tagPermissions.set', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(body),
			});
			const json = await res.json();
			if (json.ok) {
				addTargetId = '';
				await loadAclEntries(permissionsTag.id);
			} else {
				aclError = json.error ?? 'Unknown error';
			}
		} catch {
			aclError = 'Failed to add permission';
		} finally {
			addingAcl = false;
		}
	}

	async function removeAclEntry(entry: AclEntry) {
		if (!permissionsTag) return;
		const body: Record<string, unknown> = { tagId: permissionsTag.id };
		if (entry.userId) body.userId = entry.userId;
		else body.groupId = entry.groupId;

		try {
			const res = await fetch('/api/tagPermissions.remove', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(body),
			});
			const json = await res.json();
			if (json.ok) await loadAclEntries(permissionsTag.id);
			else aclError = json.error ?? 'Unknown error';
		} catch {
			aclError = 'Failed to remove permission';
		}
	}
</script>

<svelte:window
	onkeydown={(e) => {
		if (e.key === 'Escape' && permissionsDrawerOpen) closePermissionsDrawer();
	}}
/>

<svelte:head>
	<title>{m.settings_tags_title()}</title>
</svelte:head>

<div class="tags-page">
	<div class="page-header">
		<div>
			<h1 class="page-title">{m.settings_tags_title()}</h1>
			<p class="page-desc">{m.settings_tags_description()}</p>
		</div>
		<button class="btn-primary" onclick={openCreateModal}>
			<svg
				width="16"
				height="16"
				viewBox="0 0 16 16"
				fill="none"
				aria-hidden="true"
				focusable="false"
			>
				<path
					d="M8 2.5a.5.5 0 0 1 .5.5v4.5H13a.5.5 0 0 1 0 1H8.5V13a.5.5 0 0 1-1 0V8.5H3a.5.5 0 0 1 0-1h4.5V3a.5.5 0 0 1 .5-.5Z"
					fill="currentColor"
				/>
			</svg>
			{m.settings_tags_create()}
		</button>
	</div>

	<div class="toolbar">
		<div class="search-wrap">
			<svg
				class="search-icon"
				width="16"
				height="16"
				viewBox="0 0 16 16"
				fill="none"
				aria-hidden="true"
				focusable="false"
			>
				<path
					d="M6.5 1a5.5 5.5 0 1 0 3.537 9.744l3.11 3.11a.75.75 0 0 0 1.06-1.061l-3.11-3.11A5.5 5.5 0 0 0 6.5 1ZM2.5 6.5a4 4 0 1 1 8 0 4 4 0 0 1-8 0Z"
					fill="currentColor"
				/>
			</svg>
			<input
				class="search-input"
				type="search"
				placeholder={m.settings_tags_search_placeholder()}
				bind:value={searchQuery}
			/>
		</div>
	</div>

	{#if filteredTags.length === 0}
		<div class="empty-state">
			<div class="empty-icon" aria-hidden="true">
				<svg width="32" height="32" viewBox="0 0 24 24" fill="none">
					<path
						d="M7.05 3.606l13.49 13.49a2 2 0 0 1 0 2.83l-.354.353a2 2 0 0 1-2.828 0l-1.08-1.08A2 2 0 0 1 15 20H9a2 2 0 0 1-1.697-.94l-4.272-6.544A2 2 0 0 1 3 11.5V7a2 2 0 0 1 2-2h.172a2 2 0 0 1 1.415.586l.292.292a2 2 0 0 0-.829 1.544V10h4V7.422l-3.586-3.586a2 2 0 0 1 .586-1.414l.354-.354a2 2 0 0 1 2.828 0ZM9 12l1.5 2.296L12 12l1.5 2.296L15 12H9Z"
						fill="var(--color-text-tertiary)"
					/>
				</svg>
			</div>
			{#if searchQuery.trim() !== ''}
				<p class="empty-title">{filteredTags.length === 0 ? 'No matching tags' : ''}</p>
			{:else}
				<p class="empty-title">{m.settings_tags_empty()}</p>
				<p class="empty-desc">{m.settings_tags_empty_desc()}</p>
			{/if}
		</div>
	{:else}
		<!-- Desktop table -->
		<div class="table-wrap">
			<table class="tags-table">
				<thead>
					<tr>
						<th class="col-tag">{m.settings_tags_col_tag()}</th>
						<th class="col-docs">{m.settings_tags_col_documents()}</th>
						<th class="col-actions">{m.settings_tags_col_actions()}</th>
					</tr>
				</thead>
				<tbody>
					{#each filteredTags as tag (tag.id)}
						<tr class="tag-row">
							<td class="col-tag">
								<span
									class="tag-pill"
									style="
										--tag-color: {tag.color ?? 'var(--color-text-secondary)'};
										border-color: {tag.color ?? 'var(--color-border)'};
										background: color-mix(in srgb, {tag.color ?? 'var(--color-text-secondary)'} 12%, transparent);
										color: {tag.color ?? 'var(--color-text-secondary)'};
									"
								>
									<span
										class="tag-dot"
										style="background: {tag.color ??
											'var(--color-text-secondary)'}"
									></span>
									#{tag.name}
								</span>
							</td>
							<td class="col-docs">
								<span class="doc-count">{tag.documentCount}</span>
							</td>
							<td class="col-actions">
								<div class="action-btns">
									{#if canManageTagPermissions}
										<button
											class="icon-btn"
											onclick={() => openPermissionsDrawer(tag)}
											aria-label="Manage permissions for #{tag.name}"
										>
											<svg
												width="15"
												height="15"
												viewBox="0 0 15 15"
												fill="none"
												aria-hidden="true"
											>
												<path
													d="M7.5 0a3.5 3.5 0 0 0-3.5 3.5V5H3a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-1V3.5A3.5 3.5 0 0 0 7.5 0Zm-2.5 5V3.5a2.5 2.5 0 0 1 5 0V5h-5Zm2.5 4.5a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"
													fill="currentColor"
												/>
											</svg>
										</button>
									{/if}
									<button
										class="icon-btn"
										onclick={() => openEditModal(tag)}
										aria-label={m.settings_tags_edit_aria({ name: tag.name })}
									>
										<svg
											width="15"
											height="15"
											viewBox="0 0 15 15"
											fill="none"
											aria-hidden="true"
										>
											<path
												d="M11.854.146a.5.5 0 0 0-.707 0l-1.5 1.5a.5.5 0 0 0 0 .707l3 3a.5.5 0 0 0 .707 0l1.5-1.5a.5.5 0 0 0 0-.707l-3-3ZM9.5 3.207 1.854 10.854A.5.5 0 0 0 1.707 11L1 14l3-.707a.5.5 0 0 0 .147-.147L11.793 5.5 9.5 3.207Z"
												fill="currentColor"
											/>
										</svg>
									</button>
									<button
										class="icon-btn icon-btn--danger"
										onclick={() => openDeleteModal(tag)}
										aria-label={m.settings_tags_delete_aria({ name: tag.name })}
									>
										<svg
											width="15"
											height="15"
											viewBox="0 0 15 15"
											fill="none"
											aria-hidden="true"
										>
											<path
												d="M5.5 1a.5.5 0 0 0 0 1h4a.5.5 0 0 0 0-1h-4ZM3 3.5a.5.5 0 0 1 .5-.5h8a.5.5 0 0 1 0 1H11v7.5A1.5 1.5 0 0 1 9.5 13h-4A1.5 1.5 0 0 1 4 11.5V4h-.5a.5.5 0 0 1-.5-.5ZM5 4v7.5a.5.5 0 0 0 .5.5h4a.5.5 0 0 0 .5-.5V4H5Z"
												fill="currentColor"
											/>
										</svg>
									</button>
								</div>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>

		<!-- Mobile card list -->
		<ul class="tag-cards" role="list">
			{#each filteredTags as tag (tag.id)}
				<li class="tag-card">
					<span
						class="tag-pill tag-pill--truncate"
						title={`#${tag.name}`}
						style="
							border-color: {tag.color ?? 'var(--color-border)'};
							background: color-mix(in srgb, {tag.color ?? 'var(--color-text-secondary)'} 12%, transparent);
							color: {tag.color ?? 'var(--color-text-secondary)'};
						"
					>
						<span
							class="tag-dot"
							style="background: {tag.color ?? 'var(--color-text-secondary)'}"
						></span>
						<span class="tag-pill-name">#{tag.name}</span>
					</span>
					<div class="tag-card-meta">
						<span class="doc-count-label">
							{tag.documentCount}
							{m.settings_tags_col_documents()}
						</span>
						<div class="action-btns">
							{#if canManageTagPermissions}
								<button
									class="icon-btn"
									onclick={() => openPermissionsDrawer(tag)}
									aria-label="Manage permissions for #{tag.name}"
								>
									<svg
										width="15"
										height="15"
										viewBox="0 0 15 15"
										fill="none"
										aria-hidden="true"
									>
										<path
											d="M7.5 0a3.5 3.5 0 0 0-3.5 3.5V5H3a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-1V3.5A3.5 3.5 0 0 0 7.5 0Zm-2.5 5V3.5a2.5 2.5 0 0 1 5 0V5h-5Zm2.5 4.5a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"
											fill="currentColor"
										/>
									</svg>
								</button>
							{/if}
							<button
								class="icon-btn"
								onclick={() => openEditModal(tag)}
								aria-label={m.settings_tags_edit_aria({ name: tag.name })}
							>
								<svg
									width="15"
									height="15"
									viewBox="0 0 15 15"
									fill="none"
									aria-hidden="true"
								>
									<path
										d="M11.854.146a.5.5 0 0 0-.707 0l-1.5 1.5a.5.5 0 0 0 0 .707l3 3a.5.5 0 0 0 .707 0l1.5-1.5a.5.5 0 0 0 0-.707l-3-3ZM9.5 3.207 1.854 10.854A.5.5 0 0 0 1.707 11L1 14l3-.707a.5.5 0 0 0 .147-.147L11.793 5.5 9.5 3.207Z"
										fill="currentColor"
									/>
								</svg>
							</button>
							<button
								class="icon-btn icon-btn--danger"
								onclick={() => openDeleteModal(tag)}
								aria-label={m.settings_tags_delete_aria({ name: tag.name })}
							>
								<svg
									width="15"
									height="15"
									viewBox="0 0 15 15"
									fill="none"
									aria-hidden="true"
								>
									<path
										d="M5.5 1a.5.5 0 0 0 0 1h4a.5.5 0 0 0 0-1h-4ZM3 3.5a.5.5 0 0 1 .5-.5h8a.5.5 0 0 1 0 1H11v7.5A1.5 1.5 0 0 1 9.5 13h-4A1.5 1.5 0 0 1 4 11.5V4h-.5a.5.5 0 0 1-.5-.5ZM5 4v7.5a.5.5 0 0 0 .5.5h4a.5.5 0 0 0 .5-.5V4H5Z"
										fill="currentColor"
									/>
								</svg>
							</button>
						</div>
					</div>
				</li>
			{/each}
		</ul>
	{/if}
</div>

<!-- Create / Edit modal -->
<dialog bind:this={createDialog} class="modal" onclose={closeCreateModal}>
	<div class="modal-inner">
		<h2 class="modal-title">
			{editingTag ? m.settings_tags_modal_edit_title() : m.settings_tags_modal_create_title()}
		</h2>

		<form
			method="POST"
			action={editingTag ? '?/update' : '?/create'}
			use:enhance={({ formData }) => {
				formError = null;
				if (editingTag) formData.set('id', editingTag.id);
				formData.set('color', selectedColor);
				return async ({ result, update }) => {
					if (result.type === 'success' && result.data?.success) {
						closeCreateModal();
						await refreshAll();
					} else if (result.type === 'success' && result.data?.error) {
						formError = result.data.error as string;
					} else {
						await update();
					}
				};
			}}
			class="modal-form"
		>
			{#if editingTag}
				<input type="hidden" name="id" value={editingTag.id} />
			{/if}
			<input type="hidden" name="color" value={selectedColor} />

			<div class="field">
				<label class="field-label" for="tag-name">
					{m.settings_tags_modal_name_label()}
				</label>
				<input
					id="tag-name"
					name="name"
					type="text"
					class="field-input"
					placeholder={m.settings_tags_modal_name_placeholder()}
					bind:value={tagName}
					required
					minlength="1"
					maxlength="50"
					autocomplete="off"
				/>
			</div>

			<div class="field">
				<span class="field-label">{m.settings_tags_modal_color_label()}</span>
				<div class="color-swatches">
					{#each TAG_COLOR_PRESETS as color}
						<button
							type="button"
							class="color-swatch"
							class:selected={selectedColor === color}
							style="--swatch-color: {color}"
							onclick={() => (selectedColor = color)}
							aria-label={color}
							aria-pressed={selectedColor === color}
						>
							{#if selectedColor === color}
								<svg
									width="12"
									height="12"
									viewBox="0 0 12 12"
									fill="none"
									aria-hidden="true"
								>
									<path
										d="M2 6l3 3 5-5"
										stroke="white"
										stroke-width="1.8"
										stroke-linecap="round"
										stroke-linejoin="round"
									/>
								</svg>
							{/if}
						</button>
					{/each}
				</div>
			</div>

			<div class="field">
				<span class="field-label">{m.settings_tags_modal_preview_label()}</span>
				<div class="preview-wrap">
					<span
						class="tag-pill"
						style="
							border-color: {selectedColor};
							background: color-mix(in srgb, {selectedColor} 12%, transparent);
							color: {selectedColor};
						"
					>
						<span class="tag-dot" style="background: {selectedColor}"></span>
						#{tagName || m.settings_tags_modal_name_placeholder()}
					</span>
				</div>
			</div>

			{#if formError}
				<p class="form-msg form-msg--error" role="alert">{formError}</p>
			{/if}

			<div class="modal-actions">
				<button type="button" class="btn-ghost" onclick={closeCreateModal}>
					{m.settings_tags_modal_cancel()}
				</button>
				<button type="submit" class="btn-primary">
					{editingTag ? m.settings_tags_modal_save() : m.settings_tags_modal_create_btn()}
				</button>
			</div>
		</form>
	</div>
</dialog>

<!-- Delete confirmation modal -->
<dialog bind:this={deleteDialog} class="modal" onclose={closeDeleteModal}>
	<div class="modal-inner">
		<h2 class="modal-title">{m.settings_tags_delete_confirm_title()}</h2>

		<p class="modal-body">
			{#if deletingTag && deletingTag.documentCount > 0}
				{m.settings_tags_delete_confirm_body({ count: deletingTag.documentCount })}
			{:else}
				{m.settings_tags_delete_confirm_none()}
			{/if}
		</p>

		<form
			method="POST"
			action="?/delete"
			use:enhance={({ formData }) => {
				formError = null;
				return async ({ result, update }) => {
					if (result.type === 'success' && result.data?.success) {
						closeDeleteModal();
						await refreshAll();
					} else if (result.type === 'success' && result.data?.error) {
						formError = result.data.error as string;
					} else {
						await update();
					}
				};
			}}
		>
			{#if deletingTag}
				<input type="hidden" name="id" value={deletingTag.id} />
			{/if}

			{#if formError}
				<p class="form-msg form-msg--error" role="alert">{formError}</p>
			{/if}

			<div class="modal-actions">
				<button type="button" class="btn-ghost" onclick={closeDeleteModal}>
					{m.settings_tags_modal_cancel()}
				</button>
				<button type="submit" class="btn-danger-solid">
					{m.settings_tags_delete_confirm_btn()}
				</button>
			</div>
		</form>
	</div>
</dialog>

<!-- Permissions Drawer -->
{#if permissionsDrawerOpen}
	<div
		class="permissions-drawer-backdrop"
		onclick={closePermissionsDrawer}
		aria-hidden="true"
	></div>
{/if}

<div
	class="permissions-drawer"
	class:open={permissionsDrawerOpen}
	role="complementary"
	aria-label="Tag permissions"
	aria-hidden={!permissionsDrawerOpen}
>
	{#if permissionsTag}
		<div class="drawer-header">
			<div class="drawer-header-main">
				<span
					class="tag-pill tag-pill--truncate"
					title={`#${permissionsTag.name}`}
					style="
						border-color: {permissionsTag.color ?? 'var(--color-border)'};
						background: color-mix(in srgb, {permissionsTag.color ??
						'var(--color-text-secondary)'} 12%, transparent);
						color: {permissionsTag.color ?? 'var(--color-text-secondary)'};
					"
				>
					<span
						class="tag-dot"
						style="background: {permissionsTag.color ?? 'var(--color-text-secondary)'}"
					></span>
					<span class="tag-pill-name">#{permissionsTag.name}</span>
				</span>
				<button
					class="icon-btn drawer-close"
					onclick={closePermissionsDrawer}
					aria-label="Close permissions drawer"
				>
					<svg width="15" height="15" viewBox="0 0 15 15" fill="none" aria-hidden="true">
						<path
							d="M11.782 4.032a.575.575 0 1 0-.813-.814L7.5 6.687 4.031 3.218a.575.575 0 0 0-.814.814L6.687 7.5l-3.47 3.468a.575.575 0 0 0 .814.814L7.5 8.313l3.469 3.469a.575.575 0 0 0 .813-.814L8.313 7.5l3.469-3.468Z"
							fill="currentColor"
						/>
					</svg>
				</button>
			</div>
			<p class="drawer-subtitle">
				Access Control — If no ACL is set, all users with the <code>tag.use</code> capability
				can use this tag.
			</p>
		</div>

		<div class="drawer-body">
			{#if aclError}
				<p class="form-msg form-msg--error" role="alert">{aclError}</p>
			{/if}

			<!-- ACL Entries -->
			<div class="acl-section">
				<h3 class="acl-section-title">Current Restrictions</h3>

				{#if aclLoading}
					<p class="acl-loading">Loading…</p>
				{:else if aclEntries.length === 0}
					<p class="acl-empty">
						No access restrictions. Anyone with the <code>tag.use</code> capability can use
						this tag.
					</p>
				{:else}
					<ul class="acl-list" role="list">
						{#each aclEntries as entry (entry.id)}
							<li class="acl-entry">
								<div class="acl-entry-info">
									<span
										class="acl-type-badge acl-type-badge--{entry.userId
											? 'user'
											: 'group'}"
									>
										{entry.userId ? 'User' : 'Group'}
									</span>
									<span class="acl-name">
										{#if entry.userId}
											{entry.userName ?? entry.userEmail ?? entry.userId}
										{:else}
											{entry.groupName ?? entry.groupId}
										{/if}
									</span>
								</div>
								<div class="acl-entry-actions">
									<span
										class="acl-permission-chip acl-permission-chip--{entry.permission}"
									>
										{#if entry.permission === 'read_only'}
											Read Only
										{:else if entry.permission === 'read_write'}
											Read+Write
										{:else}
											Admin
										{/if}
									</span>
									<button
										class="icon-btn icon-btn--danger acl-remove-btn"
										onclick={() => removeAclEntry(entry)}
										aria-label="Remove access for {entry.userName ??
											entry.groupName ??
											'entry'}"
									>
										<svg
											width="13"
											height="13"
											viewBox="0 0 15 15"
											fill="none"
											aria-hidden="true"
										>
											<path
												d="M11.782 4.032a.575.575 0 1 0-.813-.814L7.5 6.687 4.031 3.218a.575.575 0 0 0-.814.814L6.687 7.5l-3.47 3.468a.575.575 0 0 0 .814.814L7.5 8.313l3.469 3.469a.575.575 0 0 0 .813-.814L8.313 7.5l3.469-3.468Z"
												fill="currentColor"
											/>
										</svg>
									</button>
								</div>
							</li>
						{/each}
					</ul>
				{/if}
			</div>

			<!-- Add Entry Form -->
			<div class="acl-section">
				<h3 class="acl-section-title">Add Restriction</h3>

				<div class="acl-add-form">
					<div class="acl-type-toggle" role="group" aria-label="Target type">
						<label class="acl-radio-label">
							<input
								type="radio"
								name="acl-target-type"
								value="user"
								bind:group={addTargetType}
								class="acl-radio"
							/>
							User
						</label>
						<label class="acl-radio-label">
							<input
								type="radio"
								name="acl-target-type"
								value="group"
								bind:group={addTargetType}
								class="acl-radio"
							/>
							Group
						</label>
					</div>

					<input
						type="text"
						class="field-input"
						placeholder="{addTargetType === 'user' ? 'User' : 'Group'} ID (UUID)"
						bind:value={addTargetId}
						autocomplete="off"
						autocorrect="off"
						spellcheck="false"
					/>

					<select class="field-input" data-native-arrow bind:value={addPermission}>
						<option value="read_only">Read Only</option>
						<option value="read_write">Read + Write</option>
						<option value="admin">Admin</option>
					</select>

					<button
						class="btn-primary"
						onclick={addAclEntry}
						disabled={addingAcl || !addTargetId.trim()}
					>
						{addingAcl ? 'Adding…' : 'Add'}
					</button>
				</div>
			</div>
		</div>
	{/if}
</div>

<style>
	.tags-page {
		max-width: 720px;
		display: flex;
		flex-direction: column;
		gap: var(--space-5);
	}

	/* ── Header ── */
	.page-header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: var(--space-4);
		flex-wrap: wrap;
	}

	.page-title {
		margin: 0 0 var(--space-1);
		font-size: var(--text-xl);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		line-height: var(--line-height-tight);
	}

	.page-desc {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		line-height: 1.5;
	}

	/* ── Toolbar ── */
	.toolbar {
		display: flex;
		gap: var(--space-3);
	}

	.search-wrap {
		position: relative;
		flex: 1;
		max-width: 320px;
	}

	.search-icon {
		position: absolute;
		left: var(--space-3);
		top: 50%;
		transform: translateY(-50%);
		color: var(--color-text-tertiary);
		pointer-events: none;
	}

	.search-input {
		box-sizing: border-box;
		width: 100%;
		min-height: var(--touch-target);
		padding: 0 var(--space-3) 0 calc(var(--space-3) + 16px + var(--space-2));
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

		&::-webkit-search-cancel-button {
			cursor: pointer;
		}
	}

	/* ── Empty state ── */
	.empty-state {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-8) var(--space-4);
		border: 1px dashed var(--color-border);
		border-radius: var(--radius-lg);
		text-align: center;
	}

	.empty-icon {
		opacity: 0.45;
		margin-bottom: var(--space-1);
	}

	.empty-title {
		margin: 0;
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text);
	}

	.empty-desc {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}

	/* ── Table (desktop) ── */
	.table-wrap {
		display: none;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		overflow: hidden;
	}

	@media (min-width: 480px) {
		.table-wrap {
			display: block;
		}

		.tag-cards {
			display: none !important;
		}
	}

	.tags-table {
		width: 100%;
		border-collapse: collapse;
		font-size: var(--text-sm);
	}

	.tags-table thead tr {
		background: var(--color-bg-secondary);
		border-bottom: 1px solid var(--color-border);
	}

	.tags-table th {
		padding: var(--space-3) var(--space-4);
		text-align: left;
		font-size: var(--text-xs);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text-secondary);
		text-transform: uppercase;
		letter-spacing: 0.05em;
		white-space: nowrap;
	}

	.tags-table th.col-docs,
	.tags-table td.col-docs {
		text-align: right;
		width: 100px;
	}

	.tags-table th.col-actions,
	.tags-table td.col-actions {
		width: 88px;
		text-align: right;
	}

	.tag-row {
		border-bottom: 1px solid var(--color-border);
		transition: background var(--transition-fast);

		&:last-child {
			border-bottom: none;
		}

		&:hover {
			background: var(--color-bg-secondary);
		}
	}

	.tags-table td {
		padding: var(--space-3) var(--space-4);
		vertical-align: middle;
	}

	.doc-count {
		color: var(--color-text-secondary);
		font-variant-numeric: tabular-nums;
	}

	/* ── Mobile cards ── */
	.tag-cards {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.tag-card {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		padding: var(--space-3) var(--space-4);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-surface);
		min-width: 0;
		overflow: hidden;
	}

	/* Pill darf in der Mobile-Card schrumpfen, damit die Action-Buttons immer
	   sichtbar bleiben. Der Tag-Name selbst bekommt unten eine Ellipsis. */
	.tag-card > .tag-pill {
		flex: 1 1 auto;
		min-width: 0;
		overflow: hidden;
	}

	.tag-card-meta {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		flex-shrink: 0;
	}

	.doc-count-label {
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
		white-space: nowrap;
	}

	/* ── Tag pill ── */
	.tag-pill {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 2px 10px 2px 8px;
		border-radius: var(--radius-full);
		border: 1.5px solid;
		font-size: var(--text-sm);
		font-weight: 500;
		white-space: nowrap;
		max-width: 100%;
	}

	.tag-pill-name {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* In shrinkable contexts (mobile card, drawer header) the pill must be able
	   to cap its inner width — otherwise the tag name overlaps the adjacent
	   action buttons. */
	.tag-pill--truncate {
		min-width: 0;
		overflow: hidden;
	}

	.tag-dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		flex-shrink: 0;
	}

	/* ── Action buttons ── */
	.action-btns {
		display: flex;
		align-items: center;
		gap: var(--space-1);
		justify-content: flex-end;
	}

	.icon-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		width: var(--touch-target);
		height: var(--touch-target);
		border: none;
		border-radius: var(--radius-md);
		background: transparent;
		color: var(--color-text-tertiary);
		cursor: pointer;
		transition:
			background var(--transition-fast),
			color var(--transition-fast);

		&:hover {
			background: var(--color-bg-secondary);
			color: var(--color-text);
		}

		&:focus-visible {
			outline: 2px solid var(--color-accent);
			outline-offset: 2px;
		}
	}

	.icon-btn--danger {
		&:hover {
			background: color-mix(in srgb, var(--color-danger) 8%, transparent);
			color: var(--color-danger);
		}
	}

	/* ── Buttons ── */
	.btn-primary {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		padding: 0 var(--space-4);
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

	.btn-ghost {
		padding: 0 var(--space-4);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: transparent;
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		font-family: inherit;
		cursor: pointer;
		min-height: var(--touch-target);
		transition:
			background var(--transition-fast),
			border-color var(--transition-fast);

		&:hover {
			background: var(--color-bg-secondary);
			border-color: var(--color-text-tertiary);
		}

		&:focus-visible {
			outline: 2px solid var(--color-accent);
			outline-offset: 2px;
		}
	}

	.btn-danger-solid {
		padding: 0 var(--space-4);
		border: none;
		border-radius: var(--radius-md);
		background: var(--color-danger);
		color: #fff;
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		font-family: inherit;
		cursor: pointer;
		min-height: var(--touch-target);
		transition: filter var(--transition-fast);

		&:hover {
			filter: brightness(1.08);
		}

		&:focus-visible {
			outline: 2px solid var(--color-danger);
			outline-offset: 2px;
		}
	}

	/* ── Form fields ── */
	.field-input {
		box-sizing: border-box;
		width: 100%;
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

	.form-msg {
		font-size: var(--text-sm);
		margin: 0;
	}

	.form-msg--error {
		color: var(--color-danger);
	}

	/* ── Modal ── */
	.modal {
		margin: auto;
		padding: 0;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		background: var(--color-surface);
		box-shadow:
			0 8px 32px rgba(0, 0, 0, 0.12),
			0 2px 8px rgba(0, 0, 0, 0.06);
		width: min(480px, calc(100vw - var(--space-8)));
		max-height: calc(100dvh - var(--space-8));
		overflow-y: auto;

		&::backdrop {
			background: rgba(0, 0, 0, 0.4);
			backdrop-filter: blur(2px);
		}
	}

	@media (max-width: 479px) {
		.modal {
			position: fixed;
			bottom: 0;
			left: 0;
			right: 0;
			top: auto;
			margin: 0;
			width: 100%;
			max-width: 100%;
			border-radius: var(--radius-lg) var(--radius-lg) 0 0;
			border-bottom: none;
			max-height: 90dvh;
			padding-bottom: env(safe-area-inset-bottom);
		}
	}

	.modal-inner {
		padding: var(--space-6);
		display: flex;
		flex-direction: column;
		gap: var(--space-5);
	}

	.modal-title {
		margin: 0;
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		line-height: var(--line-height-tight);
	}

	.modal-body {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		line-height: 1.6;
	}

	.modal-form {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}

	.modal-actions {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-2);
		margin-top: var(--space-1);
	}

	/* ── Form fields in modal ── */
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

	/* ── Color swatches ── */
	.color-swatches {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}

	.color-swatch {
		width: 28px;
		height: 28px;
		border-radius: 50%;
		border: 2px solid transparent;
		background: var(--swatch-color);
		cursor: pointer;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 0;
		transition:
			transform var(--transition-fast),
			box-shadow var(--transition-fast);

		&:hover {
			transform: scale(1.15);
		}

		&:focus-visible {
			outline: 2px solid var(--color-accent);
			outline-offset: 2px;
		}

		&.selected {
			box-shadow:
				0 0 0 2px var(--color-surface),
				0 0 0 4px var(--swatch-color);
		}
	}

	/* ── Preview ── */
	.preview-wrap {
		display: flex;
		align-items: center;
		min-height: var(--touch-target);
		padding: var(--space-2) var(--space-3);
		background: var(--color-bg-secondary);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
	}

	/* ── Permissions Drawer ── */
	.permissions-drawer-backdrop {
		position: fixed;
		inset: 0;
		background: rgba(0, 0, 0, 0.4);
		z-index: 199;
	}

	.permissions-drawer {
		position: fixed;
		right: 0;
		top: 0;
		height: 100dvh;
		width: min(480px, 100vw);
		background: var(--color-surface);
		border-left: 1px solid var(--color-border);
		z-index: 200;
		display: flex;
		flex-direction: column;
		transform: translateX(100%);
		transition: transform 0.22s cubic-bezier(0.4, 0, 0.2, 1);
		overflow: hidden;

		&.open {
			transform: translateX(0);
		}
	}

	.drawer-header {
		flex-shrink: 0;
		padding: var(--space-5) var(--space-5) var(--space-4);
		border-bottom: 1px solid var(--color-border);
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	.drawer-header-main {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		min-width: 0;
	}

	.drawer-header-main > .tag-pill {
		flex: 1 1 auto;
		min-width: 0;
		overflow: hidden;
	}

	.drawer-close {
		flex-shrink: 0;
	}

	.drawer-subtitle {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		line-height: 1.5;

		code {
			font-family: var(--font-mono, monospace);
			font-size: 0.9em;
			background: var(--color-bg-secondary);
			border: 1px solid var(--color-border);
			border-radius: var(--radius-sm);
			padding: 1px 5px;
		}
	}

	.drawer-body {
		flex: 1;
		overflow-y: auto;
		padding: var(--space-5);
		display: flex;
		flex-direction: column;
		gap: var(--space-6);
	}

	/* ── ACL section ── */
	.acl-section {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	.acl-section-title {
		margin: 0;
		font-size: var(--text-xs);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text-secondary);
		text-transform: uppercase;
		letter-spacing: 0.05em;
	}

	.acl-loading,
	.acl-empty {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		line-height: 1.5;

		code {
			font-family: var(--font-mono, monospace);
			font-size: 0.9em;
			background: var(--color-bg-secondary);
			border: 1px solid var(--color-border);
			border-radius: var(--radius-sm);
			padding: 1px 5px;
		}
	}

	.acl-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.acl-entry {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		padding: var(--space-3) var(--space-4);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg);
	}

	.acl-entry-info {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-width: 0;
	}

	.acl-name {
		font-size: var(--text-sm);
		color: var(--color-text);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.acl-type-badge {
		flex-shrink: 0;
		display: inline-block;
		padding: 2px 8px;
		border-radius: var(--radius-full);
		font-size: var(--text-xs);
		font-weight: var(--font-weight-medium);
	}

	.acl-type-badge--user {
		background: color-mix(in srgb, var(--color-accent) 12%, transparent);
		color: var(--color-accent);
	}

	.acl-type-badge--group {
		background: color-mix(in srgb, var(--color-warning, #f59e0b) 12%, transparent);
		color: var(--color-warning, #f59e0b);
	}

	.acl-entry-actions {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-shrink: 0;
	}

	.acl-permission-chip {
		display: inline-block;
		padding: 2px 8px;
		border-radius: var(--radius-full);
		font-size: var(--text-xs);
		font-weight: var(--font-weight-medium);
		white-space: nowrap;
		border: 1px solid var(--color-border);
		color: var(--color-text-secondary);
		background: var(--color-bg-secondary);
	}

	.acl-permission-chip--admin {
		background: color-mix(in srgb, var(--color-danger) 10%, transparent);
		border-color: color-mix(in srgb, var(--color-danger) 30%, transparent);
		color: var(--color-danger);
	}

	.acl-remove-btn {
		width: 36px;
		height: 36px;
	}

	/* ── Add form ── */
	.acl-add-form {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	.acl-type-toggle {
		display: flex;
		gap: var(--space-4);
	}

	.acl-radio-label {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-sm);
		color: var(--color-text);
		cursor: pointer;
		min-height: var(--touch-target);
	}

	.acl-radio {
		accent-color: var(--color-accent);
		width: 16px;
		height: 16px;
		cursor: pointer;
	}
</style>
