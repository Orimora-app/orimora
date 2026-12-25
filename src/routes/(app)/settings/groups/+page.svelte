<script lang="ts">
	import { enhance, deserialize } from '$app/forms';
	import { refreshAll } from '$app/navigation';
	import { SvelteSet } from 'svelte/reactivity';
	import type { PageData, ActionData } from './$types';
	import * as m from '#lib/paraglide/messages.js';
	import { reverifyStepUp } from '#lib/client/step-up.ts';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	type Group = {
		id: string;
		name: string;
		description: string | null;
		color: string | null;
		isSystem: boolean;
		createdAt: Date;
		memberCount: number;
	};

	type Member = {
		userId: string;
		userName: string | null;
		userEmail: string;
	};

	// ── Modal state ──
	let groupModalOpen = $state(false);
	let groupModalMode = $state<'create' | 'edit'>('create');
	let editingGroup = $state<Group | null>(null);
	let formName = $state('');
	let formDescription = $state('');
	let formColor = $state('#6366f1');
	let deleteDialogOpen = $state(false);
	let deletingGroup = $state<Group | null>(null);

	// ── Drawer state ──
	let drawerGroup = $state<Group | null>(null);
	let drawerTab = $state<'members' | 'capabilities'>('members');
	let drawerMembers = $state<Member[]>([]);
	let drawerMembersLoading = $state(false);
	let drawerError = $state<string | null>(null);

	// ── Capabilities draft ──
	let capabilitiesDraft = new SvelteSet<string>();
	let capsOriginal = $state<string[]>([]);
	let capsSaving = $state(false);
	let capsSaved = $state(false);
	let capsError = $state<string | null>(null);

	// ── Add member ──
	let addMemberUserId = $state('');
	let addMemberSearch = $state('');
	let addMemberDropdownOpen = $state(false);
	let addMemberError = $state<string | null>(null);
	let addMemberLoading = $state(false);

	/** Members not yet in the currently open group */
	const availableMembers = $derived.by(() => {
		if (!drawerGroup) return [];
		const inGroup = new Set(drawerMembers.map((m) => m.userId));
		const q = addMemberSearch.toLowerCase().trim();
		return data.teamMembers.filter((m) => {
			if (inGroup.has(m.id)) return false;
			if (!q) return true;
			return (m.name ?? '').toLowerCase().includes(q) || m.email.toLowerCase().includes(q);
		});
	});

	const PRESET_COLORS = ['#6366f1', '#8b5cf6', '#ec4899', '#ef4444', '#f97316', '#22c55e'];

	function getCapMeta(cap: string): { label: string; description: string } {
		const key = 'cap_' + cap.replace(/\./g, '_').replace(/-/g, '_');
		const msgs = m as unknown as Record<string, (() => string) | undefined>;
		return {
			label: msgs[key + '_label']?.() ?? cap,
			description: msgs[key + '_desc']?.() ?? '',
		};
	}

	const SYSTEM_GROUP_DESCS: Record<string, (() => string) | undefined> = {
		admins: m.system_group_desc_admins,
		editors: m.system_group_desc_editors,
		members: m.system_group_desc_members,
		viewers: m.system_group_desc_viewers,
	};

	function groupDescription(group: Group): string | null {
		if (group.isSystem) {
			return SYSTEM_GROUP_DESCS[group.name.toLowerCase()]?.() ?? group.description;
		}
		return group.description;
	}

	const CAPABILITY_SECTIONS = [
		{
			labelKey: 'caps_section_documents',
			caps: ['document.create', 'document.delete_any', 'document.archive_any'],
		},
		{
			labelKey: 'caps_section_collections',
			caps: ['collection.create', 'collection.delete_any', 'collection.manage_permissions'],
		},
		{
			labelKey: 'caps_section_tags',
			caps: ['tag.create', 'tag.use', 'tag.manage', 'tag.manage_permissions'],
		},
		{
			labelKey: 'caps_section_templates',
			caps: ['template.create', 'template.update_any', 'template.delete_any'],
		},
		{
			labelKey: 'caps_section_members',
			caps: ['member.invite', 'member.suspend', 'member.manage_groups'],
		},
		{ labelKey: 'caps_section_groups', caps: ['group.manage'] },
		{
			labelKey: 'caps_section_settings',
			caps: [
				'settings.team_edit',
				'settings.required_reading',
				'settings.gamification',
				'settings.audit',
				'settings.backup',
				'settings.ai',
			],
		},
		{
			labelKey: 'caps_section_developer',
			caps: ['developer.api_key', 'developer.webhook', 'developer.mcp'],
		},
		{ labelKey: 'caps_section_comments', caps: ['comment.delete_any'] },
		{ labelKey: 'caps_section_publishing', caps: ['publishing.manage'] },
	];

	const capsDiffCount = $derived(
		[...capabilitiesDraft].filter((c) => !capsOriginal.includes(c)).length +
			capsOriginal.filter((c) => !capabilitiesDraft.has(c)).length
	);

	function isAdminsGroup(group: Group): boolean {
		return group.isSystem && group.name.toLowerCase() === 'admins';
	}

	function openCreateModal() {
		formName = '';
		formDescription = '';
		formColor = '#6366f1';
		groupModalMode = 'create';
		editingGroup = null;
		groupModalOpen = true;
	}

	function openEditModal(group: Group) {
		formName = group.name;
		formDescription = group.description ?? '';
		formColor = group.color ?? '#6366f1';
		groupModalMode = 'edit';
		editingGroup = group;
		groupModalOpen = true;
	}

	function openDeleteDialog(group: Group) {
		deletingGroup = group;
		deleteDialogOpen = true;
	}

	function openDrawer(group: Group) {
		drawerGroup = group;
		drawerTab = 'members';
		drawerMembers = [];
		capabilitiesDraft.clear();
		capsOriginal = [];
		capsSaved = false;
		capsError = null;
		drawerError = null;
		addMemberUserId = '';
		addMemberSearch = '';
		addMemberDropdownOpen = false;
		addMemberError = null;
		loadDrawerData(group.id);
	}

	function closeDrawer() {
		drawerGroup = null;
	}

	async function loadDrawerData(groupId: string) {
		drawerMembersLoading = true;
		drawerError = null;
		try {
			const res = await fetch('/api/groups.members', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ groupId }),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				drawerError =
					(err as { error?: string }).error ??
					m.settings_groups_load_error({ status: res.status });
				return;
			}
			const body = (await res.json()) as {
				data?: { members?: Member[]; capabilities?: string[] };
			};
			const d = body?.data;
			drawerMembers = d?.members ?? [];
			const caps = d?.capabilities ?? [];
			capsOriginal = [...caps];
			capabilitiesDraft.clear();
			for (const cap of caps) capabilitiesDraft.add(cap);
		} catch {
			drawerError = m.settings_groups_load_network_error();
		} finally {
			drawerMembersLoading = false;
		}
	}

	async function saveCapabilities() {
		if (!drawerGroup) return;
		capsSaving = true;
		capsError = null;
		capsSaved = false;
		try {
			const fd = new FormData();
			fd.set('groupId', drawerGroup.id);
			fd.set('capabilities', JSON.stringify([...capabilitiesDraft]));
			const res = await fetch('?/setCapabilities', {
				method: 'POST',
				headers: { 'x-sveltekit-action': 'true' },
				body: fd,
			});
			const result = deserialize(await res.text());
			if (result.type === 'success') {
				capsOriginal = [...capabilitiesDraft];
				capsSaved = true;
				await refreshAll();
			} else {
				capsError =
					(result.type === 'failure'
						? (result.data as { error?: string } | undefined)?.error
						: undefined) ?? 'Failed to save.';
			}
		} catch {
			capsError = 'Network error while saving capabilities.';
		} finally {
			capsSaving = false;
		}
	}

	async function removeMember(userId: string) {
		if (!drawerGroup) return;
		drawerError = null;
		try {
			const fd = new FormData();
			fd.set('groupId', drawerGroup.id);
			fd.set('userId', userId);
			const res = await fetch('?/removeMember', {
				method: 'POST',
				headers: { 'x-sveltekit-action': 'true' },
				body: fd,
			});
			const result = deserialize(await res.text());
			if (result.type === 'success') {
				await loadDrawerData(drawerGroup.id);
				await refreshAll();
			} else {
				drawerError =
					(result.type === 'failure'
						? (result.data as { error?: string } | undefined)?.error
						: undefined) ?? 'Failed to remove member.';
			}
		} catch {
			drawerError = 'Network error while removing member.';
		}
	}

	async function selectMemberFromDropdown(userId: string) {
		addMemberUserId = userId;
		addMemberDropdownOpen = false;
		addMemberSearch = data.teamMembers.find((m) => m.id === userId)?.name ?? '';
		await submitAddMember();
	}

	async function submitAddMember(retried = false) {
		if (!drawerGroup || !addMemberUserId.trim()) return;
		addMemberLoading = true;
		addMemberError = null;
		try {
			const fd = new FormData();
			fd.set('groupId', drawerGroup.id);
			fd.set('userId', addMemberUserId.trim());
			const res = await fetch('?/addMember', {
				method: 'POST',
				headers: { 'x-sveltekit-action': 'true' },
				body: fd,
			});
			const result = deserialize(await res.text());
			if (result.type === 'success') {
				addMemberUserId = '';
				addMemberSearch = '';
				addMemberDropdownOpen = false;
				await loadDrawerData(drawerGroup.id);
				await refreshAll();
			} else {
				const data = result.type === 'failure' ? (result.data as FailData) : undefined;
				// E2.6 step-up: adding to a system group (Admins) needs re-verification.
				if (data?.stepUpRequired && !retried && (await reverifyStepUp())) {
					addMemberLoading = false;
					return submitAddMember(true);
				}
				addMemberError = data?.error ?? 'Failed to add member.';
			}
		} catch {
			addMemberError = 'Network error.';
		} finally {
			addMemberLoading = false;
		}
	}

	type FailData = { error?: string; stepUpRequired?: boolean };

	function handleCapToggle(cap: string, checked: boolean) {
		if (checked) {
			capabilitiesDraft.add(cap);
		} else {
			capabilitiesDraft.delete(cap);
		}
		capsSaved = false;
	}
</script>

<svelte:head>
	<title>{m.groups_page_title()}</title>
</svelte:head>

<svelte:window
	onkeydown={(e) => {
		if (e.key !== 'Escape') return;
		if (deleteDialogOpen) {
			deleteDialogOpen = false;
			return;
		}
		if (groupModalOpen) {
			groupModalOpen = false;
			return;
		}
		if (drawerGroup) {
			closeDrawer();
		}
	}}
/>

<div class="groups-page">
	<div class="page-header">
		<div>
			<h1 class="page-title">{m.groups_page_title()}</h1>
			<p class="page-subtitle">{m.groups_page_subtitle()}</p>
		</div>
		<button type="button" class="btn-primary" onclick={openCreateModal}>
			{m.groups_create_group()}
		</button>
	</div>

	<section class="card">
		<h2 class="card-title">
			{m.groups_section_title()} <span class="count">({data.groups.length})</span>
		</h2>

		{#if data.groups.length === 0}
			<p class="empty-state">{m.groups_empty_state()}</p>
		{:else}
			<ul class="group-list" role="list">
				{#each data.groups as group (group.id)}
					<li>
						<div
							class="group-row"
							role="button"
							tabindex="0"
							onclick={() => openDrawer(group)}
							onkeydown={(e) =>
								(e.key === 'Enter' || e.key === ' ') && openDrawer(group)}
							aria-label="Open details for {group.name}"
						>
							<div
								class="group-color"
								style="background: {group.color ?? 'var(--color-accent)'};"
								aria-hidden="true"
							></div>
							<div class="group-info">
								<div class="group-name-row">
									<span class="group-name">{group.name}</span>
									{#if group.isSystem}
										<span class="badge badge--system">
											{m.groups_badge_system()}
										</span>
									{/if}
								</div>
								{#if groupDescription(group)}
									<span class="group-description">{groupDescription(group)}</span>
								{/if}
							</div>
							<span class="member-count">
								{group.memberCount}&nbsp;{group.memberCount !== 1
									? m.groups_member_other()
									: m.groups_member_one()}
							</span>
							<div
								class="group-actions"
								role="none"
								onclick={(e) => e.stopPropagation()}
								onkeydown={(e) => e.stopPropagation()}
							>
								<button
									type="button"
									class="btn-sm"
									onclick={() => openEditModal(group)}
									aria-label="{m.groups_edit()} {group.name}"
								>
									{m.groups_edit()}
								</button>
								{#if !group.isSystem}
									<button
										type="button"
										class="btn-sm btn-sm--danger"
										onclick={() => openDeleteDialog(group)}
										aria-label="{m.groups_delete()} {group.name}"
									>
										{m.groups_delete()}
									</button>
								{/if}
							</div>
						</div>
					</li>
				{/each}
			</ul>
		{/if}
	</section>
</div>

<!-- ── Create / Edit Modal ── -->
{#if groupModalOpen}
	<div
		class="overlay"
		role="presentation"
		aria-hidden="true"
		onclick={() => (groupModalOpen = false)}
	></div>
	<div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
		<div class="modal-header">
			<h2 class="modal-title" id="modal-title">
				{groupModalMode === 'create'
					? m.groups_modal_create_title()
					: m.groups_modal_edit_title()}
			</h2>
			<button
				type="button"
				class="btn-icon"
				onclick={() => (groupModalOpen = false)}
				aria-label="Close dialog"
			>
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
					<line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
				</svg>
			</button>
		</div>

		<form
			method="POST"
			action={groupModalMode === 'create' ? '?/create' : '?/update'}
			use:enhance={() => {
				return async ({ result, update }) => {
					if (result.type === 'success') {
						groupModalOpen = false;
						editingGroup = null;
						await refreshAll();
					} else {
						await update();
					}
				};
			}}
			class="modal-form"
		>
			{#if groupModalMode === 'edit' && editingGroup}
				<input type="hidden" name="id" value={editingGroup.id} />
			{/if}

			<div class="field-group">
				<label class="field-label" for="group-name">
					{m.groups_modal_name_label()} <span class="required" aria-hidden="true">*</span>
				</label>
				<input
					id="group-name"
					name="name"
					type="text"
					class="field-input"
					placeholder={m.groups_modal_name_placeholder()}
					required
					maxlength="100"
					bind:value={formName}
				/>
			</div>

			<div class="field-group">
				<label class="field-label" for="group-description">
					{m.groups_modal_description_label()}
				</label>
				<textarea
					id="group-description"
					name="description"
					class="field-input field-textarea"
					placeholder={m.groups_modal_description_placeholder()}
					maxlength="500"
					rows="2"
					bind:value={formDescription}></textarea>
			</div>

			<div class="field-group">
				<span class="field-label" id="color-label">{m.groups_modal_color_label()}</span>
				<div class="color-picker" aria-labelledby="color-label">
					{#each PRESET_COLORS as color (color)}
						<button
							type="button"
							class="color-swatch"
							class:color-swatch--active={formColor === color}
							style="background: {color};"
							onclick={() => (formColor = color)}
							aria-label="Select color {color}"
							aria-pressed={formColor === color}
						></button>
					{/each}
					<input
						type="text"
						class="field-input color-hex"
						placeholder="#6366f1"
						maxlength="7"
						bind:value={formColor}
						pattern={'#[0-9a-fA-F]{6}'}
						aria-label="Custom hex color"
					/>
				</div>
				<input type="hidden" name="color" value={formColor} />
			</div>

			{#if form?.error}
				<p class="form-msg form-msg--error" role="alert">{form.error}</p>
			{/if}

			<div class="modal-footer">
				<button type="button" class="btn-ghost" onclick={() => (groupModalOpen = false)}>
					{m.groups_modal_cancel()}
				</button>
				<button type="submit" class="btn-primary">
					{groupModalMode === 'create'
						? m.groups_modal_create_btn()
						: m.groups_modal_save()}
				</button>
			</div>
		</form>
	</div>
{/if}

<!-- ── Delete Confirmation Dialog ── -->
{#if deleteDialogOpen && deletingGroup}
	<div
		class="overlay"
		role="presentation"
		aria-hidden="true"
		onclick={() => (deleteDialogOpen = false)}
	></div>
	<div class="modal modal--narrow" role="dialog" aria-modal="true" aria-labelledby="delete-title">
		<div class="modal-header">
			<h2 class="modal-title" id="delete-title">{m.groups_delete_title()}</h2>
			<button
				type="button"
				class="btn-icon"
				onclick={() => (deleteDialogOpen = false)}
				aria-label="Close dialog"
			>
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
					<line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
				</svg>
			</button>
		</div>

		<p class="modal-body-text">
			{m.groups_delete_msg({ name: deletingGroup.name })}
		</p>

		<form
			method="POST"
			action="?/delete"
			use:enhance={() => {
				const groupToDelete = deletingGroup;
				return async ({ result, update }) => {
					if (result.type === 'success') {
						deleteDialogOpen = false;
						if (drawerGroup?.id === groupToDelete?.id) closeDrawer();
						deletingGroup = null;
						await refreshAll();
					} else {
						await update();
					}
				};
			}}
		>
			<input type="hidden" name="id" value={deletingGroup.id} />

			{#if form?.error}
				<p class="form-msg form-msg--error" role="alert">{form.error}</p>
			{/if}

			<div class="modal-footer">
				<button type="button" class="btn-ghost" onclick={() => (deleteDialogOpen = false)}>
					{m.groups_modal_cancel()}
				</button>
				<button type="submit" class="btn-danger-solid">{m.groups_delete_confirm()}</button>
			</div>
		</form>
	</div>
{/if}

<!-- ── Detail Drawer ── -->
{#if drawerGroup}
	<div class="drawer-backdrop" role="presentation" aria-hidden="true" onclick={closeDrawer}></div>
	<aside class="drawer" aria-label="{drawerGroup.name} details">
		<div class="drawer-header">
			<div class="drawer-title-row">
				<div
					class="group-color group-color--lg"
					style="background: {drawerGroup.color ?? 'var(--color-accent)'};"
					aria-hidden="true"
				></div>
				<h2 class="drawer-title">{drawerGroup.name}</h2>
				{#if drawerGroup.isSystem}
					<span class="badge badge--system">{m.groups_badge_system()}</span>
				{/if}
			</div>
			<button type="button" class="btn-icon" onclick={closeDrawer} aria-label="Close drawer">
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
					<line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
				</svg>
			</button>
		</div>

		<div class="drawer-tabs" role="tablist">
			<button
				type="button"
				role="tab"
				id="drawer-tab-members"
				class="drawer-tab"
				class:drawer-tab--active={drawerTab === 'members'}
				aria-selected={drawerTab === 'members'}
				aria-controls="drawer-panel-members"
				onclick={() => (drawerTab = 'members')}
			>
				{m.groups_tab_members()}
				{#if drawerMembers.length > 0}
					<span class="tab-count">{drawerMembers.length}</span>
				{/if}
			</button>
			<button
				type="button"
				role="tab"
				id="drawer-tab-capabilities"
				class="drawer-tab"
				class:drawer-tab--active={drawerTab === 'capabilities'}
				aria-selected={drawerTab === 'capabilities'}
				aria-controls="drawer-panel-capabilities"
				onclick={() => (drawerTab = 'capabilities')}
			>
				{m.groups_tab_capabilities()}
			</button>
		</div>

		<div class="drawer-body">
			{#if drawerError}
				<p class="form-msg form-msg--error" role="alert">{drawerError}</p>
			{/if}

			{#if drawerTab === 'members'}
				<div
					role="tabpanel"
					id="drawer-panel-members"
					aria-labelledby="drawer-tab-members"
					class="tab-panel"
				>
					{#if isAdminsGroup(drawerGroup)}
						<div class="warning-banner">
							<svg
								width="15"
								height="15"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								stroke-linecap="round"
								aria-hidden="true"
							>
								<path
									d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"
								/>
								<line x1="12" y1="9" x2="12" y2="13" /><line
									x1="12"
									y1="17"
									x2="12.01"
									y2="17"
								/>
							</svg>
							<span>{m.groups_admins_warning()}</span>
						</div>
					{/if}

					{#if drawerMembersLoading}
						<p class="loading-text">Loading…</p>
					{:else}
						<div class="add-member">
							<h3 class="section-label">{m.groups_add_member_title()}</h3>
							<!-- svelte-ignore a11y_no_static_element_interactions -->
							<div
								class="member-picker"
								onkeydown={(e) => {
									if (e.key === 'Escape') addMemberDropdownOpen = false;
								}}
							>
								<div class="member-picker-input-row">
									<div class="member-picker-input-wrap">
										<input
											type="search"
											class="field-input"
											placeholder={m.groups_search_placeholder()}
											bind:value={addMemberSearch}
											onfocus={() => (addMemberDropdownOpen = true)}
											oninput={() => {
												addMemberUserId = '';
												addMemberDropdownOpen = true;
											}}
											aria-label={m.settings_groups_search_member_aria()}
											aria-expanded={addMemberDropdownOpen}
											aria-haspopup="listbox"
											autocomplete="off"
										/>
										{#if addMemberSearch}
											<button
												type="button"
												class="picker-clear"
												onclick={() => {
													addMemberSearch = '';
													addMemberUserId = '';
													addMemberDropdownOpen = false;
												}}
												aria-label={m.settings_groups_search_reset_aria()}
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
										{/if}
									</div>
								</div>

								{#if addMemberDropdownOpen && availableMembers.length > 0}
									<!-- svelte-ignore a11y_no_static_element_interactions -->
									<div
										class="member-dropdown"
										role="listbox"
										aria-label={m.settings_groups_available_members_aria()}
										onmousedown={(e) => e.preventDefault()}
									>
										{#each availableMembers.slice(0, 12) as member (member.id)}
											<button
												type="button"
												role="option"
												class="member-option"
												aria-selected={addMemberUserId === member.id}
												onclick={() => selectMemberFromDropdown(member.id)}
											>
												<div
													class="member-avatar member-avatar--sm"
													aria-hidden="true"
												>
													{(member.name ??
														member.email)[0]?.toUpperCase()}
												</div>
												<div class="member-option-info">
													<span class="member-option-name">
														{member.name ?? '—'}
													</span>
													<span class="member-option-email">
														{member.email}
													</span>
												</div>
											</button>
										{/each}
										{#if availableMembers.length > 12}
											<p class="member-dropdown-hint">
												{m.groups_more_results({
													count: availableMembers.length - 12,
												})}
											</p>
										{/if}
									</div>
								{:else if addMemberDropdownOpen && addMemberSearch.trim() && availableMembers.length === 0}
									<div class="member-dropdown member-dropdown--empty">
										<p>{m.groups_no_members()}</p>
									</div>
								{/if}

								{#if addMemberDropdownOpen}
									<!-- svelte-ignore a11y_no_static_element_interactions -->
									<div
										class="member-picker-backdrop"
										onclick={() => (addMemberDropdownOpen = false)}
										aria-hidden="true"
									></div>
								{/if}
							</div>
							{#if addMemberError}
								<p class="form-msg form-msg--error" role="alert">
									{addMemberError}
								</p>
							{/if}
						</div>

						{#if drawerMembers.length === 0}
							<p class="empty-state empty-state--sm">{m.groups_no_members()}</p>
						{:else}
							<ul class="drawer-member-list" role="list">
								{#each drawerMembers as member (member.userId)}
									<li class="drawer-member-row">
										<div class="member-avatar" aria-hidden="true">
											{(member.userName ??
												member.userEmail)[0]?.toUpperCase()}
										</div>
										<div class="member-info">
											<span class="member-name">
												{member.userName ?? '—'}
											</span>
											<span class="member-email">{member.userEmail}</span>
										</div>
										<button
											type="button"
											class="btn-icon btn-icon--danger"
											onclick={() => removeMember(member.userId)}
											aria-label="Remove {member.userName ??
												member.userEmail} from group"
										>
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
					{/if}
				</div>
			{/if}

			{#if drawerTab === 'capabilities'}
				<div
					role="tabpanel"
					id="drawer-panel-capabilities"
					aria-labelledby="drawer-tab-capabilities"
					class="tab-panel"
				>
					{#if isAdminsGroup(drawerGroup)}
						<div class="warning-banner warning-banner--info">
							<svg
								width="15"
								height="15"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								stroke-linecap="round"
								aria-hidden="true"
							>
								<circle cx="12" cy="12" r="10" />
								<line x1="12" y1="8" x2="12" y2="12" /><line
									x1="12"
									y1="16"
									x2="12.01"
									y2="16"
								/>
							</svg>
							<span>{m.groups_admins_note()}</span>
						</div>
					{/if}

					{#if drawerMembersLoading}
						<p class="loading-text">Loading capabilities…</p>
					{:else}
						<div class="caps-list">
							{#each CAPABILITY_SECTIONS as section (section.labelKey)}
								{@const sectionCaps = section.caps.filter((c) =>
									(data.capabilities as readonly string[]).includes(c)
								)}
								{#if sectionCaps.length > 0}
									{@const sectionLabel =
										(
											m as unknown as Record<
												string,
												(() => string) | undefined
											>
										)[section.labelKey]?.() ?? section.labelKey}
									<div class="caps-section">
										<h3 class="caps-section-title">{sectionLabel}</h3>
										{#each sectionCaps as cap (cap)}
											{@const meta = getCapMeta(cap)}
											{@const isChecked =
												isAdminsGroup(drawerGroup) ||
												capabilitiesDraft.has(cap)}
											{@const isDisabled = isAdminsGroup(drawerGroup)}
											<label
												class="cap-row"
												class:cap-row--disabled={isDisabled}
											>
												<div class="cap-info">
													<span class="cap-label">{meta.label}</span>
													<span class="cap-desc">{meta.description}</span>
												</div>
												<input
													type="checkbox"
													class="cap-checkbox"
													checked={isChecked}
													disabled={isDisabled}
													onchange={(e) =>
														handleCapToggle(
															cap,
															e.currentTarget.checked
														)}
													aria-label={meta.label}
												/>
											</label>
										{/each}
									</div>
								{/if}
							{/each}
						</div>

						{#if !isAdminsGroup(drawerGroup)}
							<div class="caps-footer">
								{#if capsError}
									<p class="form-msg form-msg--error" role="alert">{capsError}</p>
								{/if}
								{#if capsSaved}
									<p class="form-msg form-msg--success" role="status">
										{m.settings_groups_caps_saved({
											label: m.groups_tab_capabilities(),
										})}
									</p>
								{/if}
								<button
									type="button"
									class="btn-primary"
									disabled={capsSaving || capsDiffCount === 0}
									onclick={saveCapabilities}
								>
									{#if capsSaving}
										{m.groups_caps_save()}…
									{:else if capsDiffCount > 0}
										{m.groups_caps_save_n({
											count: capsDiffCount,
											suffix: capsDiffCount !== 1 ? 'en' : '',
										})}
									{:else}
										{m.groups_caps_no_changes()}
									{/if}
								</button>
							</div>
						{/if}
					{/if}
				</div>
			{/if}
		</div>
	</aside>
{/if}

<style>
	/* ── Page ── */
	.groups-page {
		max-width: 720px;
		display: flex;
		flex-direction: column;
		gap: var(--space-6);
	}

	.page-header {
		display: flex;
		align-items: flex-start;
		gap: var(--space-4);
		justify-content: space-between;
	}

	.page-title {
		margin: 0;
		font-size: var(--text-xl);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		line-height: var(--line-height-tight);
	}

	.page-subtitle {
		margin: var(--space-1) 0 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		line-height: 1.5;
	}

	/* ── Card ── */
	.card {
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		padding: var(--space-6) var(--space-8);
	}

	@media (max-width: 767px) {
		.card {
			padding: var(--space-5) var(--space-4);
		}
	}

	.card-title {
		margin: 0 0 var(--space-4);
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		line-height: var(--line-height-tight);
	}

	.count {
		font-weight: 400;
		color: var(--color-text-tertiary);
		font-size: 0.9em;
	}

	/* ── Group list ── */
	.group-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.group-row {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-3) var(--space-2);
		border-radius: var(--radius-md);
		width: 100%;
		background: none;
		border: none;
		cursor: pointer;
		text-align: left;
		min-height: 56px;
		transition: background var(--transition-fast);
		font-family: inherit;

		&:hover {
			background: var(--color-bg-secondary);
		}

		&:focus-visible {
			outline: 2px solid var(--color-accent);
			outline-offset: 2px;
		}
	}

	.group-color {
		width: 12px;
		height: 12px;
		border-radius: var(--radius-full);
		flex-shrink: 0;
	}

	.group-color--lg {
		width: 16px;
		height: 16px;
	}

	.group-info {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.group-name-row {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.group-name {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text);
	}

	.group-description {
		font-size: 12px;
		color: var(--color-text-tertiary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.member-count {
		font-size: 12px;
		color: var(--color-text-tertiary);
		flex-shrink: 0;
		white-space: nowrap;
	}

	.group-actions {
		display: flex;
		gap: var(--space-2);
		flex-shrink: 0;
	}

	/* ── Badges ── */
	.badge {
		display: inline-flex;
		align-items: center;
		padding: 2px 8px;
		border-radius: 999px;
		font-size: 11px;
		font-weight: var(--font-weight-medium);
		white-space: nowrap;
	}

	.badge--system {
		background: color-mix(in srgb, var(--color-accent) 10%, transparent);
		color: var(--color-accent);
		border: 1px solid color-mix(in srgb, var(--color-accent) 25%, transparent);
	}

	/* ── Buttons ── */
	.btn-primary {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		padding: var(--space-2) var(--space-5);
		border: none;
		border-radius: var(--radius-md);
		background: var(--color-accent);
		color: var(--color-text-inverse);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		font-family: inherit;
		cursor: pointer;
		min-height: var(--touch-target);
		transition: filter var(--transition-fast);
		white-space: nowrap;

		&:hover:not(:disabled) {
			filter: brightness(1.05);
		}

		&:focus-visible {
			outline: 2px solid var(--color-accent);
			outline-offset: 2px;
		}

		&:disabled {
			opacity: 0.5;
			cursor: not-allowed;
		}
	}

	.btn-ghost {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		padding: var(--space-2) var(--space-4);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: transparent;
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
		font-family: inherit;
		cursor: pointer;
		min-height: var(--touch-target);
		transition: background var(--transition-fast);

		&:hover {
			background: var(--color-bg-secondary);
		}

		&:focus-visible {
			outline: 2px solid var(--color-accent);
			outline-offset: 2px;
		}
	}

	.btn-danger-solid {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		padding: var(--space-2) var(--space-4);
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
			filter: brightness(1.05);
		}

		&:focus-visible {
			outline: 2px solid var(--color-danger);
			outline-offset: 2px;
		}
	}

	.btn-sm {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-height: var(--touch-target);
		min-width: var(--touch-target);
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: transparent;
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
		font-family: inherit;
		cursor: pointer;
		transition: background var(--transition-fast);

		&:hover {
			background: var(--color-bg-secondary);
		}

		&:focus-visible {
			outline: 2px solid var(--color-accent);
			outline-offset: 2px;
		}
	}

	.btn-sm--danger {
		color: var(--color-danger);

		&:hover {
			background: color-mix(in srgb, var(--color-danger) 8%, transparent);
			border-color: var(--color-danger);
		}
	}

	.btn-icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: var(--touch-target);
		height: var(--touch-target);
		flex-shrink: 0;
		border: none;
		border-radius: var(--radius-md);
		background: transparent;
		color: var(--color-text-secondary);
		cursor: pointer;
		transition: background var(--transition-fast);

		&:hover {
			background: var(--color-bg-secondary);
		}

		&:focus-visible {
			outline: 2px solid var(--color-accent);
			outline-offset: 2px;
		}
	}

	.btn-icon--danger {
		color: var(--color-danger);

		&:hover {
			background: color-mix(in srgb, var(--color-danger) 8%, transparent);
		}
	}

	.btn-inline {
		flex-shrink: 0;
		padding: var(--space-2) var(--space-4);
		min-height: var(--touch-target);
	}

	/* ── Form fields ── */
	.field-group {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.field-label {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text);
	}

	.required {
		color: var(--color-danger);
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
		font-family: inherit;
		width: 100%;
		transition:
			border-color var(--transition-fast),
			box-shadow var(--transition-fast);

		&:focus-visible {
			outline: none;
			border-color: var(--color-accent);
			box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-accent) 25%, transparent);
		}
	}

	.field-textarea {
		min-height: 72px;
		padding: var(--space-2) var(--space-3);
		resize: vertical;
		line-height: 1.5;
	}

	/* ── Color picker ── */
	.color-picker {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.color-swatch {
		width: 28px;
		height: 28px;
		border-radius: var(--radius-full);
		border: 2px solid transparent;
		cursor: pointer;
		transition:
			transform var(--transition-fast),
			border-color var(--transition-fast);
		flex-shrink: 0;

		/* Expand touch target */
		&::after {
			content: '';
			position: absolute;
			inset: -8px;
		}

		position: relative;

		&:hover {
			transform: scale(1.15);
		}

		&:focus-visible {
			outline: 2px solid var(--color-accent);
			outline-offset: 2px;
		}
	}

	.color-swatch--active {
		border-color: var(--color-text);
		transform: scale(1.1);
	}

	.color-hex {
		width: 100px;
		min-height: 36px;
		padding: 0 var(--space-2);
		font-size: 12px;
		font-family: monospace;
		flex-shrink: 0;
	}

	/* ── Form messages ── */
	.form-msg {
		font-size: var(--text-sm);
		margin: 0;
	}

	.form-msg--error {
		color: var(--color-danger);
	}

	.form-msg--success {
		color: var(--color-success);
	}

	/* ── Modals ── */
	.overlay {
		position: fixed;
		inset: 0;
		background: color-mix(in srgb, var(--color-bg) 60%, transparent);
		backdrop-filter: blur(2px);
		z-index: 50;
	}

	.modal {
		position: fixed;
		top: 50%;
		left: 50%;
		transform: translate(-50%, -50%);
		z-index: 51;
		width: min(560px, calc(100vw - var(--space-8)));
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		box-shadow: var(--shadow-lg, 0 20px 60px rgba(0, 0, 0, 0.15));
		display: flex;
		flex-direction: column;
		max-height: calc(100dvh - var(--space-8));
		overflow-y: auto;
	}

	.modal--narrow {
		width: min(440px, calc(100vw - var(--space-8)));
	}

	@media (max-width: 479px) {
		.modal {
			position: fixed;
			top: auto;
			bottom: 0;
			left: 0;
			right: 0;
			transform: none;
			width: 100%;
			border-radius: var(--radius-lg) var(--radius-lg) 0 0;
			max-height: 90dvh;
			padding-bottom: env(safe-area-inset-bottom);
		}
	}

	.modal-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: var(--space-5) var(--space-6) var(--space-4);
		border-bottom: 1px solid var(--color-border);
	}

	.modal-title {
		margin: 0;
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}

	.modal-form {
		padding: var(--space-5) var(--space-6);
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}

	.modal-body-text {
		margin: 0;
		padding: var(--space-5) var(--space-6) 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		line-height: 1.6;
	}

	.modal-footer {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-3);
		padding: var(--space-2) 0 0;
		flex-wrap: wrap;
	}

	/* When modal-footer is inside modal-form the padding applies within. 
	   When it's a direct child of modal (delete dialog), add bottom padding. */
	form > .modal-footer:last-child {
		padding-bottom: var(--space-5);
	}

	/* ── Drawer ── */
	.drawer-backdrop {
		position: fixed;
		inset: 0;
		background: color-mix(in srgb, var(--color-bg) 50%, transparent);
		backdrop-filter: blur(1px);
		z-index: 40;
	}

	.drawer {
		position: fixed;
		right: 0;
		top: 0;
		height: 100dvh;
		width: min(420px, 100vw);
		background: var(--color-surface);
		border-left: 1px solid var(--color-border);
		box-shadow: var(--shadow-xl, -8px 0 32px rgba(0, 0, 0, 0.12));
		z-index: 41;
		display: flex;
		flex-direction: column;
		overflow: hidden;
		padding-bottom: env(safe-area-inset-bottom);
	}

	@media (max-width: 767px) {
		.drawer {
			right: 0;
			left: 0;
			top: auto;
			bottom: 0;
			height: 90dvh;
			width: 100%;
			border-left: none;
			border-top: 1px solid var(--color-border);
			border-radius: var(--radius-lg) var(--radius-lg) 0 0;
		}
	}

	.drawer-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: var(--space-4) var(--space-5);
		border-bottom: 1px solid var(--color-border);
		flex-shrink: 0;
	}

	.drawer-title-row {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-width: 0;
	}

	.drawer-title {
		margin: 0;
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.drawer-tabs {
		display: flex;
		border-bottom: 1px solid var(--color-border);
		padding: 0 var(--space-5);
		gap: var(--space-1);
		flex-shrink: 0;
	}

	.drawer-tab {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-3) var(--space-3);
		border: none;
		border-bottom: 2px solid transparent;
		background: none;
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
		font-family: inherit;
		cursor: pointer;
		min-height: var(--touch-target);
		transition: color var(--transition-fast);
		margin-bottom: -1px;

		&:hover {
			color: var(--color-text);
		}

		&:focus-visible {
			outline: 2px solid var(--color-accent);
			outline-offset: -2px;
		}
	}

	.drawer-tab--active {
		color: var(--color-accent);
		border-bottom-color: var(--color-accent);
		font-weight: var(--font-weight-medium);
	}

	.tab-count {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 18px;
		height: 18px;
		padding: 0 4px;
		border-radius: 999px;
		background: var(--color-bg-secondary);
		color: var(--color-text-secondary);
		font-size: 11px;
		font-weight: var(--font-weight-medium);
	}

	.drawer-body {
		flex: 1;
		overflow-y: auto;
		padding: var(--space-5);
		display: flex;
		flex-direction: column;
		gap: var(--space-5);
	}

	.tab-panel {
		display: flex;
		flex-direction: column;
		gap: var(--space-5);
	}

	/* ── Warning banner ── */
	.warning-banner {
		display: flex;
		align-items: flex-start;
		gap: var(--space-2);
		padding: var(--space-3) var(--space-4);
		border-radius: var(--radius-md);
		background: color-mix(in srgb, var(--color-warning, #f97316) 10%, transparent);
		color: var(--color-warning, #f97316);
		font-size: var(--text-sm);
		line-height: 1.5;
		border: 1px solid color-mix(in srgb, var(--color-warning, #f97316) 20%, transparent);
	}

	.warning-banner svg {
		flex-shrink: 0;
		margin-top: 1px;
	}

	.warning-banner--info {
		background: color-mix(in srgb, var(--color-accent) 10%, transparent);
		color: var(--color-accent);
		border-color: color-mix(in srgb, var(--color-accent) 20%, transparent);
	}

	/* ── Add member ── */
	.add-member {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		padding-bottom: var(--space-5);
		border-bottom: 1px solid var(--color-border);
	}

	.section-label {
		margin: 0;
		font-size: var(--text-sm);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}

	.section-hint {
		margin: 0;
		font-size: 12px;
		color: var(--color-text-tertiary);
		line-height: 1.5;
	}

	.add-member-row {
		display: flex;
		gap: var(--space-2);
		align-items: stretch;
	}

	/* ── Drawer member list ── */
	.drawer-member-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.drawer-member-row {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md);
		min-height: 60px;
		transition: background var(--transition-fast);

		&:hover {
			background: var(--color-bg-secondary);
		}
	}

	.member-avatar {
		width: 36px;
		height: 36px;
		border-radius: var(--radius-full);
		background: var(--color-accent);
		color: var(--color-text-inverse);
		display: flex;
		align-items: center;
		justify-content: center;
		font-size: 13px;
		font-weight: 600;
		flex-shrink: 0;
	}

	.member-info {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 1px;
	}

	.member-name {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text);
	}

	.member-email {
		font-size: 12px;
		color: var(--color-text-tertiary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* ── Capabilities ── */
	.caps-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-5);
	}

	.caps-section {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.caps-section-title {
		margin: 0 0 var(--space-2);
		font-size: 11px;
		font-weight: var(--font-weight-semibold);
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--color-text-tertiary);
	}

	.cap-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-4);
		padding: var(--space-3) var(--space-2);
		border-radius: var(--radius-md);
		cursor: pointer;
		min-height: 56px;
		transition: background var(--transition-fast);

		&:hover:not(.cap-row--disabled) {
			background: var(--color-bg-secondary);
		}
	}

	.cap-row--disabled {
		cursor: default;
		opacity: 0.6;
	}

	.cap-info {
		display: flex;
		flex-direction: column;
		gap: 2px;
		flex: 1;
		min-width: 0;
	}

	.cap-label {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text);
	}

	.cap-desc {
		font-size: 12px;
		color: var(--color-text-tertiary);
		line-height: 1.4;
	}

	.cap-checkbox {
		width: 18px;
		height: 18px;
		flex-shrink: 0;
		accent-color: var(--color-accent);
		cursor: pointer;

		&:disabled {
			cursor: not-allowed;
		}
	}

	.caps-footer {
		position: sticky;
		bottom: 0;
		padding: var(--space-4) 0 0;
		border-top: 1px solid var(--color-border);
		background: var(--color-surface);
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		margin-top: auto;
	}

	/* ── Misc ── */
	.empty-state {
		font-size: var(--text-sm);
		color: var(--color-text-tertiary);
		text-align: center;
		padding: var(--space-8) 0;
		margin: 0;
	}

	.empty-state--sm {
		padding: var(--space-5) 0 var(--space-3);
		text-align: left;
	}

	.loading-text {
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		margin: 0;
		padding: var(--space-4) 0;
	}

	/* ── Member Picker Combobox ── */
	.member-picker {
		position: relative;
	}

	.member-picker-input-row {
		display: flex;
		gap: var(--space-2);
	}

	.member-picker-input-wrap {
		position: relative;
		flex: 1;
	}

	.member-picker-input-wrap .field-input {
		width: 100%;
		padding-right: 2.25rem;
	}

	.picker-clear {
		position: absolute;
		right: var(--space-1);
		top: 50%;
		transform: translateY(-50%);
		background: none;
		border: none;
		cursor: pointer;
		padding: 0;
		color: var(--color-text-tertiary);
		line-height: 0;
		min-width: var(--touch-target);
		min-height: var(--touch-target);
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.picker-clear:hover {
		color: var(--color-text);
	}

	.member-dropdown {
		position: absolute;
		top: calc(100% + var(--space-1));
		left: 0;
		right: 0;
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		box-shadow: var(--shadow-md);
		z-index: 50;
		max-height: 240px;
		overflow-y: auto;
		overscroll-behavior: contain;
	}

	.member-dropdown--empty {
		padding: var(--space-3) var(--space-4);
	}

	.member-dropdown--empty p {
		font-size: var(--text-sm);
		color: var(--color-text-tertiary);
		margin: 0;
	}

	.member-option {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		width: 100%;
		padding: var(--space-2) var(--space-3);
		background: none;
		border: none;
		cursor: pointer;
		text-align: left;
		min-height: var(--touch-target);
		transition: background 0.1s;
	}

	.member-option:hover,
	.member-option[aria-selected='true'] {
		background: var(--color-surface-hover);
	}

	.member-avatar--sm {
		width: 28px;
		height: 28px;
		min-width: 28px;
		font-size: var(--text-xs);
		border-radius: 50%;
		background: var(--color-accent);
		color: var(--color-on-accent, #fff);
		display: flex;
		align-items: center;
		justify-content: center;
		font-weight: var(--font-weight-semibold);
	}

	.member-option-info {
		display: flex;
		flex-direction: column;
		gap: 1px;
		min-width: 0;
	}

	.member-option-name {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.member-option-email {
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.member-dropdown-hint {
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
		padding: var(--space-2) var(--space-3);
		margin: 0;
		border-top: 1px solid var(--color-border);
	}

	.member-picker-backdrop {
		position: fixed;
		inset: 0;
		z-index: 49;
	}
</style>
