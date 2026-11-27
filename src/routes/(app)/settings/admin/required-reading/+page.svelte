<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	type Tab = 'docs' | 'users';
	let tab = $state<Tab>('docs');

	// ── Shared filters ──
	let search = $state('');
	let groupId = $state(''); // '' = all groups
	type DStatus = 'all' | 'overdue' | 'incomplete' | 'complete';
	type UStatus = 'all' | 'complete' | 'incomplete' | 'overdue';
	let docStatus = $state<DStatus>('all');
	let userStatus = $state<UStatus>('all');

	// ── Doc detail drill-down (per-user status for one doc) ──
	let detailDocId = $state<string | null>(null);
	let detailUsers = $state<
		Array<{
			userId: string;
			name: string;
			email: string;
			completed: boolean;
			completedAt: string | null;
		}>
	>([]);
	let detailLoading = $state(false);
	let detailTitle = $state('');

	async function openDetail(docId: string, title: string) {
		detailDocId = docId;
		detailTitle = title;
		detailLoading = true;
		try {
			const res = await fetch(`/api/requiredDocuments.adminList?detail=${docId}`);
			const json = await res.json();
			detailUsers = json.data ?? [];
		} finally {
			detailLoading = false;
		}
	}

	function closeDetail() {
		detailDocId = null;
		detailUsers = [];
	}

	async function deleteRequired(id: string, title: string) {
		if (!confirm(m.req_read_delete_confirm({ title }))) return;
		await fetch('/api/requiredDocuments.delete', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ id }),
		});
		window.location.reload();
	}

	function scopeLabel(doc: (typeof data.requiredDocs)[number]): string {
		if (doc.scope === 'group' && doc.groups.length > 0)
			return m.req_read_scope_group({ name: doc.groups.map((g) => g.name).join(', ') });
		return m.req_read_scope_team();
	}

	function deadlineStatus(dueDate: string | Date | null): 'overdue' | 'soon' | 'ok' | 'none' {
		if (!dueDate) return 'none';
		const due = new Date(dueDate);
		const now = new Date();
		const diffDays = (due.getTime() - now.getTime()) / (1000 * 60 * 60 * 24);
		if (diffDays < 0) return 'overdue';
		if (diffDays < 3) return 'soon';
		return 'ok';
	}

	function formatDate(d: string | Date | null): string {
		if (!d) return '—';
		return new Date(d).toLocaleDateString();
	}

	function progressPercent(completed: number, total: number): number {
		if (total === 0) return 0;
		return Math.round((completed / total) * 100);
	}

	// ── Doc-view: client-side filtering (the doc set is small) ──
	const filteredDocs = $derived.by(() => {
		const q = search.trim().toLowerCase();
		return data.requiredDocs.filter((doc) => {
			if (q && !`${doc.title} ${doc.note ?? ''}`.toLowerCase().includes(q)) return false;
			if (groupId) {
				if (doc.scope !== 'group') return false;
				if (!doc.groups.some((g) => g.id === groupId)) return false;
			}
			if (docStatus !== 'all') {
				const complete = doc.totalAffected > 0 && doc.completedCount >= doc.totalAffected;
				if (docStatus === 'overdue' && deadlineStatus(doc.dueDate) !== 'overdue')
					return false;
				if (docStatus === 'complete' && !complete) return false;
				if (docStatus === 'incomplete' && complete) return false;
			}
			return true;
		});
	});

	// ── User-view: server-paginated progress ──
	type UserRow = {
		userId: string;
		name: string;
		email: string;
		assigned: number;
		completed: number;
		overdue: number;
	};
	let userRows = $state<UserRow[]>([]);
	let userTotal = $state(0);
	let userPage = $state(1);
	const pageSize = 25;
	let usersLoading = $state(false);
	let usersLoaded = $state(false);

	async function loadUsers() {
		usersLoading = true;
		try {
			const p = new URLSearchParams({
				view: 'users',
				page: String(userPage),
				pageSize: String(pageSize),
			});
			const q = search.trim();
			if (q) p.set('search', q);
			if (groupId) p.set('groupId', groupId);
			if (userStatus !== 'all') p.set('status', userStatus);
			const res = await fetch(`/api/requiredDocuments.adminList?${p.toString()}`);
			const json = await res.json();
			userRows = json.data?.rows ?? [];
			userTotal = json.data?.total ?? 0;
			usersLoaded = true;
		} finally {
			usersLoading = false;
		}
	}

	function switchTab(next: Tab) {
		tab = next;
		closeDetail();
		if (next === 'users' && !usersLoaded) loadUsers();
	}

	// Filter change → reset to page 1; reload users if on that tab.
	function onFilterChange() {
		userPage = 1;
		if (tab === 'users') loadUsers();
	}

	function gotoPage(next: number) {
		userPage = next;
		loadUsers();
	}

	const pageCount = $derived(Math.max(1, Math.ceil(userTotal / pageSize)));
	const pageFrom = $derived(userTotal === 0 ? 0 : (userPage - 1) * pageSize + 1);
	const pageTo = $derived(Math.min(userPage * pageSize, userTotal));
</script>

<svelte:head>
	<title>{m.req_read_title()}</title>
</svelte:head>

<div class="req-page">
	<h1 class="page-title">{m.req_read_heading()}</h1>
	<p class="page-subtitle">{m.req_read_subtitle()}</p>

	{#if detailDocId}
		<!-- Doc detail view -->
		<section class="card">
			<div class="section-header">
				<h2 class="card-title">{m.req_read_detail_title()} — {detailTitle}</h2>
				<button type="button" class="btn-secondary" onclick={closeDetail}>
					{m.req_read_detail_back()}
				</button>
			</div>
			{#if detailLoading}
				<p class="loading-text">…</p>
			{:else}
				<div class="table-wrap">
					<table class="data-table">
						<thead>
							<tr>
								<th>{m.req_read_col_user()}</th>
								<th>{m.req_read_col_status()}</th>
								<th>{m.req_read_col_deadline()}</th>
							</tr>
						</thead>
						<tbody>
							{#each detailUsers as user (user.userId)}
								<tr>
									<td>
										<span class="cell-primary">{user.name || user.email}</span>
										<span class="cell-secondary">{user.email}</span>
									</td>
									<td>
										{#if user.completed}
											<span class="status-badge status-badge--done">
												{m.req_read_detail_completed()}
											</span>
										{:else}
											<span class="status-badge status-badge--open">
												{m.req_read_detail_open()}
											</span>
										{/if}
									</td>
									<td>
										{#if user.completedAt}
											{formatDate(user.completedAt)}
										{:else}
											<span class="muted">—</span>
										{/if}
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{/if}
		</section>
	{:else}
		<!-- Tabs -->
		<div class="tabs" role="tablist">
			<button
				class="tab"
				class:tab--active={tab === 'docs'}
				role="tab"
				aria-selected={tab === 'docs'}
				onclick={() => switchTab('docs')}
			>
				{m.req_read_tab_docs()}
			</button>
			<button
				class="tab"
				class:tab--active={tab === 'users'}
				role="tab"
				aria-selected={tab === 'users'}
				onclick={() => switchTab('users')}
			>
				{m.req_read_tab_users()}
			</button>
		</div>

		<!-- Filter bar -->
		<div class="filters">
			<input
				type="search"
				class="filter-input"
				placeholder={m.req_read_search_placeholder()}
				bind:value={search}
				oninput={onFilterChange}
			/>
			<select class="filter-select" bind:value={groupId} onchange={onFilterChange}>
				<option value="">{m.req_read_filter_group_all()}</option>
				{#each data.teamGroups as g (g.id)}
					<option value={g.id}>{g.name}</option>
				{/each}
			</select>
			{#if tab === 'docs'}
				<select class="filter-select" bind:value={docStatus}>
					<option value="all">{m.req_read_user_status_all()}</option>
					<option value="overdue">{m.req_read_user_status_overdue()}</option>
					<option value="incomplete">{m.req_read_user_status_incomplete()}</option>
					<option value="complete">{m.req_read_user_status_complete()}</option>
				</select>
			{:else}
				<select class="filter-select" bind:value={userStatus} onchange={onFilterChange}>
					<option value="all">{m.req_read_user_status_all()}</option>
					<option value="overdue">{m.req_read_user_status_overdue()}</option>
					<option value="incomplete">{m.req_read_user_status_incomplete()}</option>
					<option value="complete">{m.req_read_user_status_complete()}</option>
				</select>
			{/if}
		</div>

		{#if tab === 'docs'}
			<!-- Document overview -->
			{#if data.requiredDocs.length === 0}
				<div class="empty-state"><p>{m.req_read_empty()}</p></div>
			{:else if filteredDocs.length === 0}
				<div class="empty-state"><p>{m.req_read_empty()}</p></div>
			{:else}
				<div class="table-wrap">
					<table class="data-table">
						<thead>
							<tr>
								<th>{m.req_read_col_document()}</th>
								<th>{m.req_read_col_scope()}</th>
								<th>{m.req_read_col_deadline()}</th>
								<th>{m.req_read_col_progress()}</th>
								<th></th>
							</tr>
						</thead>
						<tbody>
							{#each filteredDocs as doc (doc.id)}
								{@const status = deadlineStatus(doc.dueDate)}
								{@const pct = progressPercent(
									doc.completedCount,
									doc.totalAffected
								)}
								<tr
									class="clickable-row"
									onclick={() => openDetail(doc.id, doc.title)}
									role="button"
									tabindex="0"
									onkeydown={(e) => {
										if (e.key === 'Enter' || e.key === ' ') {
											e.preventDefault();
											openDetail(doc.id, doc.title);
										}
									}}
								>
									<td>
										<span class="cell-primary">
											{#if doc.emoji}{doc.emoji}
											{/if}{doc.title}
										</span>
										{#if doc.note}
											<span class="cell-secondary">{doc.note}</span>
										{/if}
									</td>
									<td><span class="chip">{scopeLabel(doc)}</span></td>
									<td>
										{#if status === 'overdue'}
											<span class="deadline-badge deadline-badge--overdue">
												{m.req_read_overdue()}
											</span>
										{:else if status === 'soon'}
											<span class="deadline-badge deadline-badge--soon">
												{formatDate(doc.dueDate)}
											</span>
										{:else if status === 'ok'}
											{formatDate(doc.dueDate)}
										{:else}
											<span class="muted">{m.req_read_no_deadline()}</span>
										{/if}
									</td>
									<td>
										<div class="progress-cell">
											<span class="progress-text">
												{m.req_read_progress_label({
													completed: doc.completedCount,
													total: doc.totalAffected,
												})}
											</span>
											<div class="progress-bar">
												<div
													class="progress-fill"
													style="width: {pct}%"
												></div>
											</div>
										</div>
									</td>
									<td>
										<button
											type="button"
											class="btn-icon-danger"
											aria-label={m.req_read_delete_aria()}
											onclick={(e) => {
												e.stopPropagation();
												deleteRequired(doc.id, doc.title);
											}}
										>
											&#x2715;
										</button>
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{/if}
		{:else}
			<!-- Per-person progress -->
			{#if usersLoading && userRows.length === 0}
				<p class="loading-text">…</p>
			{:else if userRows.length === 0}
				<div class="empty-state"><p>{m.req_read_no_users()}</p></div>
			{:else}
				<div class="table-wrap" class:is-loading={usersLoading}>
					<table class="data-table">
						<thead>
							<tr>
								<th>{m.req_read_col_user()}</th>
								<th>{m.req_read_col_progress()}</th>
								<th>{m.req_read_col_overdue()}</th>
							</tr>
						</thead>
						<tbody>
							{#each userRows as u (u.userId)}
								{@const pct = progressPercent(u.completed, u.assigned)}
								<tr>
									<td>
										<span class="cell-primary">{u.name || u.email}</span>
										<span class="cell-secondary">{u.email}</span>
									</td>
									<td>
										<div class="progress-cell">
											<span class="progress-text">
												{m.req_read_progress_label({
													completed: u.completed,
													total: u.assigned,
												})}
											</span>
											<div class="progress-bar">
												<div
													class="progress-fill"
													style="width: {pct}%"
												></div>
											</div>
										</div>
									</td>
									<td>
										{#if u.overdue > 0}
											<span class="deadline-badge deadline-badge--overdue">
												{u.overdue}
											</span>
										{:else}
											<span class="muted">—</span>
										{/if}
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>

				{#if pageCount > 1}
					<div class="pagination">
						<button
							type="button"
							class="btn-secondary"
							disabled={userPage <= 1 || usersLoading}
							onclick={() => gotoPage(userPage - 1)}
						>
							{m.req_read_page_prev()}
						</button>
						<span class="pagination-info">
							{m.req_read_pagination({
								from: pageFrom,
								to: pageTo,
								total: userTotal,
							})}
						</span>
						<button
							type="button"
							class="btn-secondary"
							disabled={userPage >= pageCount || usersLoading}
							onclick={() => gotoPage(userPage + 1)}
						>
							{m.req_read_page_next()}
						</button>
					</div>
				{/if}
			{/if}
		{/if}
	{/if}
</div>

<style>
	.req-page {
		max-width: 800px;
		display: flex;
		flex-direction: column;
		gap: var(--space-5);
	}

	.page-title {
		margin: 0;
		font-size: var(--text-xl);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}

	.page-subtitle {
		margin: -8px 0 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}

	/* Tabs */
	.tabs {
		display: flex;
		gap: var(--space-1);
		border-bottom: 1px solid var(--color-border);
	}

	.tab {
		appearance: none;
		background: transparent;
		border: none;
		border-bottom: 2px solid transparent;
		padding: var(--space-2) var(--space-3);
		margin-bottom: -1px;
		font-family: inherit;
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text-secondary);
		cursor: pointer;
	}

	.tab--active {
		color: var(--color-text);
		border-bottom-color: var(--color-accent);
	}

	/* Filters */
	.filters {
		display: flex;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.filter-input,
	.filter-select {
		min-height: 40px;
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-surface);
		color: var(--color-text);
		font-family: inherit;
		font-size: var(--text-sm);
	}

	.filter-input {
		flex: 1;
		min-width: 160px;
	}

	.card {
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		padding: var(--space-6) var(--space-8);
	}

	@media (max-width: 767px) {
		.card {
			padding: var(--space-4);
		}
	}

	.card-title {
		margin: 0;
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
	}

	.section-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		margin-bottom: var(--space-4);
		flex-wrap: wrap;
	}

	.empty-state {
		text-align: center;
		padding: var(--space-8);
		color: var(--color-text-tertiary);
		font-size: var(--text-sm);
	}

	.loading-text {
		text-align: center;
		padding: var(--space-6);
		color: var(--color-text-tertiary);
	}

	/* Table */
	.table-wrap {
		overflow-x: auto;
		-webkit-overflow-scrolling: touch;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
	}

	.table-wrap.is-loading {
		opacity: 0.6;
	}

	.data-table {
		width: 100%;
		border-collapse: collapse;
		font-size: var(--text-sm);
	}

	.data-table th {
		padding: 8px 12px;
		text-align: left;
		font-size: 11px;
		font-weight: 600;
		color: var(--color-text-tertiary);
		text-transform: uppercase;
		letter-spacing: 0.04em;
		background: var(--color-bg-secondary);
		border-bottom: 1px solid var(--color-border);
	}

	.data-table td {
		padding: 8px 12px;
		border-bottom: 1px solid var(--color-border);
		vertical-align: middle;
	}

	.data-table tr:last-child td {
		border-bottom: none;
	}

	.data-table tr:hover td {
		background: var(--color-bg-secondary);
	}

	.clickable-row {
		cursor: pointer;
	}

	.cell-primary {
		display: block;
		font-weight: 500;
		color: var(--color-text);
	}

	.cell-secondary {
		display: block;
		font-size: 12px;
		color: var(--color-text-tertiary);
		margin-top: 1px;
	}

	.chip {
		display: inline-block;
		font-size: 11px;
		padding: 2px 7px;
		border-radius: 999px;
		background: color-mix(in srgb, var(--color-accent) 10%, transparent);
		color: var(--color-accent);
		white-space: nowrap;
	}

	.muted {
		color: var(--color-text-tertiary);
	}

	/* Deadline badges */
	.deadline-badge {
		display: inline-block;
		font-size: 11px;
		font-weight: 600;
		padding: 2px 8px;
		border-radius: 999px;
		white-space: nowrap;
	}

	.deadline-badge--overdue {
		background: color-mix(in srgb, var(--color-danger) 12%, transparent);
		color: var(--color-danger);
	}

	.deadline-badge--soon {
		background: color-mix(in srgb, var(--color-warning) 15%, transparent);
		color: var(--color-warning);
	}

	/* Status badges */
	.status-badge {
		display: inline-block;
		font-size: 11px;
		font-weight: 600;
		padding: 2px 8px;
		border-radius: 999px;
	}

	.status-badge--done {
		background: color-mix(in srgb, var(--color-success) 12%, transparent);
		color: var(--color-success);
	}

	.status-badge--open {
		background: color-mix(in srgb, var(--color-warning) 12%, transparent);
		color: var(--color-warning);
	}

	/* Progress */
	.progress-cell {
		display: flex;
		flex-direction: column;
		gap: 4px;
		min-width: 80px;
	}

	.progress-text {
		font-size: 12px;
		color: var(--color-text-secondary);
		font-weight: 500;
	}

	.progress-bar {
		height: 6px;
		background: var(--color-bg-secondary);
		border-radius: 3px;
		overflow: hidden;
	}

	.progress-fill {
		height: 100%;
		background: var(--color-accent);
		border-radius: 3px;
		transition: width 0.3s ease;
	}

	/* Pagination */
	.pagination {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: var(--space-3);
	}

	.pagination-info {
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}

	/* Buttons */
	.btn-secondary {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-height: var(--touch-target);
		padding: var(--space-2) var(--space-4);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: transparent;
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		font-family: inherit;
		cursor: pointer;
		transition: background var(--transition-fast);

		&:hover {
			background: var(--color-bg-secondary);
		}

		&:disabled {
			opacity: 0.5;
			cursor: default;
		}
	}

	.btn-icon-danger {
		box-sizing: border-box;
		min-width: var(--touch-target);
		min-height: var(--touch-target);
		padding: var(--space-2) var(--space-3);
		border: 1px solid color-mix(in srgb, var(--color-danger) 40%, transparent);
		border-radius: var(--radius-md);
		background: transparent;
		color: var(--color-danger);
		font-size: var(--text-sm);
		font-family: inherit;
		cursor: pointer;
		transition: background var(--transition-fast);

		&:hover {
			background: color-mix(in srgb, var(--color-danger) 8%, transparent);
		}
	}
</style>
