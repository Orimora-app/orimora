<script lang="ts">
	import type { PageData } from './$types';
	import * as m from '#lib/paraglide/messages.js';
	import type { MaintenanceUnitValue } from '#lib/server/services/maintenance-overview.ts';

	let { data }: { data: PageData } = $props();

	const rated = (unit: MaintenanceUnitValue) =>
		unit.counts.current + unit.counts.overdue + unit.counts.stale;
	const selectedCollection = $derived(
		data.overview.collections.find((c) => c.id === data.filter.collectionId) ?? null
	);
	const selectedGroup = $derived(data.groups.find((g) => g.id === data.filter.groupId) ?? null);
	const listTitle = $derived.by(() => {
		const unit = selectedCollection ?? selectedGroup;
		return unit
			? m.maintenance_page_documents_in({ name: unit.name })
			: m.maintenance_page_documents();
	});
</script>

<svelte:head>
	<title>{m.maintenance_page_title()}</title>
</svelte:head>

{#snippet counts(unit: MaintenanceUnitValue)}
	<dl class="counts">
		<div class="count count--current">
			<dt><span class="dot" aria-hidden="true"></span>{m.home_kaizen_current()}</dt>
			<dd>{unit.counts.current}</dd>
		</div>
		<div class="count count--overdue">
			<dt><span class="dot" aria-hidden="true"></span>{m.home_kaizen_overdue()}</dt>
			<dd>{unit.counts.overdue}</dd>
		</div>
		<div class="count count--stale">
			<dt><span class="dot" aria-hidden="true"></span>{m.home_kaizen_stale()}</dt>
			<dd>{unit.counts.stale}</dd>
		</div>
		<div class="count">
			<dt>{m.doc_maintenance_state_unrated()}</dt>
			<dd>{unit.counts.unrated}</dd>
		</div>
	</dl>
{/snippet}

<div class="maintenance-page">
	<header class="page-head">
		<h1 class="page-title">{m.maintenance_page_title()}</h1>
		{#if data.canChangeSettings}
			<a class="text-link" href="/settings/admin/maintenance">
				{m.maintenance_page_settings_link()}
			</a>
		{/if}
	</header>
	<p class="lead">{m.maintenance_page_lead()}</p>

	{#if data.overview.team}
		<section class="card" aria-labelledby="maintenance-team">
			<div class="card-head">
				<h2 id="maintenance-team" class="card-title">{m.maintenance_page_team()}</h2>
				{#if data.overview.team.score !== null}
					<span class="score">
						{m.home_kaizen_score_label({ score: String(data.overview.team.score) })}
					</span>
				{/if}
			</div>
			{#if rated(data.overview.team) === 0}
				<p class="muted">{m.maintenance_page_no_rated()}</p>
			{/if}
			{@render counts(data.overview.team)}
		</section>
	{/if}

	<section class="card" aria-labelledby="maintenance-collections">
		<h2 id="maintenance-collections" class="card-title">{m.maintenance_page_collections()}</h2>
		{#if data.overview.collections.length === 0}
			<p class="muted">{m.maintenance_page_no_collections()}</p>
		{:else}
			<ul class="units">
				{#each data.overview.collections as collection (collection.id)}
					<li class="unit">
						<div class="card-head">
							<a class="unit-name" href="?collection={collection.id}#documents">
								{#if collection.icon}<span aria-hidden="true">
										{collection.icon}
									</span>{/if}
								{collection.name}
							</a>
							<span class="score">
								{#if collection.exempt}
									{m.maintenance_page_exempt()}
								{:else if collection.score === null}
									{m.maintenance_page_no_value()}
								{:else}
									{m.home_kaizen_score_label({ score: String(collection.score) })}
								{/if}
							</span>
						</div>
						{#if !collection.exempt}
							{@render counts(collection)}
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
	</section>

	{#if data.groups.length > 0}
		<section class="card" aria-labelledby="maintenance-groups">
			<h2 id="maintenance-groups" class="card-title">{m.maintenance_page_groups()}</h2>
			<p class="muted">
				{m.maintenance_page_groups_hint({ min: String(data.groupMinMembers) })}
			</p>
			<ul class="units">
				{#each data.groups as group (group.id)}
					<li class="unit">
						<div class="card-head">
							<a class="unit-name" href="?group={group.id}#documents">{group.name}</a>
							<span class="score">
								{group.score === null
									? m.maintenance_page_no_value()
									: m.home_kaizen_score_label({ score: String(group.score) })}
							</span>
						</div>
						<p class="muted">
							{m.maintenance_page_group_members({ count: String(group.memberCount) })}
						</p>
						{@render counts(group)}
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	<section id="documents" class="card" aria-labelledby="maintenance-documents">
		<h2 id="maintenance-documents" class="card-title">{listTitle}</h2>
		<p class="muted">{m.maintenance_page_documents_hint()}</p>

		<form method="GET" action="#documents" class="filters">
			<label class="filter">
				<span class="filter-label">{m.maintenance_page_filter_collection()}</span>
				<select name="collection" class="filter-select">
					<option value="">{m.maintenance_page_filter_all()}</option>
					{#each data.overview.collections as collection (collection.id)}
						{#if !collection.exempt}
							<option
								value={collection.id}
								selected={collection.id === data.filter.collectionId}
							>
								{collection.name}
							</option>
						{/if}
					{/each}
				</select>
			</label>
			{#if data.groups.length > 0}
				<label class="filter">
					<span class="filter-label">{m.maintenance_page_filter_group()}</span>
					<select name="group" class="filter-select">
						<option value="">{m.maintenance_page_filter_all()}</option>
						{#each data.groups as group (group.id)}
							<option value={group.id} selected={group.id === data.filter.groupId}>
								{group.name}
							</option>
						{/each}
					</select>
				</label>
			{/if}
			<label class="filter">
				<span class="filter-label">{m.maintenance_page_filter_owner()}</span>
				<select name="owner" class="filter-select">
					<option value="">{m.maintenance_page_filter_all()}</option>
					{#each data.list.owners as owner (owner.id)}
						<option value={owner.id} selected={owner.id === data.filter.ownerId}>
							{owner.name}
						</option>
					{/each}
				</select>
			</label>
			<button type="submit" class="btn">{m.maintenance_page_filter_apply()}</button>
		</form>

		{#if data.list.items.length === 0}
			<p class="muted">{m.maintenance_page_documents_empty()}</p>
		{:else}
			<ul class="documents">
				{#each data.list.items as doc (doc.id)}
					<li>
						<a class="document" href="/doc/{doc.id}">
							<span class="document-title">
								<span aria-hidden="true">{doc.emoji ?? '📄'}</span>
								{doc.title}
							</span>
							<span class="document-meta">
								{#if doc.collectionName}<span>{doc.collectionName}</span>{/if}
								{#if doc.ownerName}<span>{doc.ownerName}</span>{/if}
								<span class={['count', `count--${doc.state}`]}>
									<span class="dot" aria-hidden="true"></span>
									{doc.state === 'stale'
										? m.home_kaizen_stale()
										: m.home_kaizen_overdue()}
									· {m.home_kaizen_attention_age({ days: String(doc.ageDays) })}
								</span>
							</span>
						</a>
					</li>
				{/each}
			</ul>
			{#if data.list.hasMore}
				<p class="muted">
					{m.maintenance_page_documents_more({ count: String(data.list.items.length) })}
				</p>
			{/if}
		{/if}
	</section>
</div>

<style>
	.maintenance-page {
		box-sizing: border-box;
		inline-size: 100%;
		max-inline-size: 52rem;
		margin-inline: auto;
		padding: var(--space-6) var(--space-4) var(--space-12);
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}

	.page-head,
	.card-head {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		justify-content: space-between;
		gap: var(--space-2) var(--space-3);
	}

	.page-title {
		margin: 0;
		font-size: var(--text-xl);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		line-height: var(--line-height-tight);
	}

	.lead,
	.muted {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}

	.card {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		padding: var(--space-5);
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
	}

	.card-title {
		margin: 0;
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		line-height: var(--line-height-tight);
	}

	.score {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		font-variant-numeric: tabular-nums;
	}

	.counts {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2) var(--space-5);
		margin: 0;
	}

	.count {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}

	.count dt {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
	}

	.count dd {
		margin: 0;
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		font-variant-numeric: tabular-nums;
	}

	.dot {
		inline-size: var(--space-2);
		block-size: var(--space-2);
		flex-shrink: 0;
		border-radius: var(--radius-full);
	}

	.count--current .dot {
		background: var(--color-success);
	}

	.count--overdue .dot {
		background: var(--color-warning);
	}

	.count--stale .dot {
		background: var(--color-danger);
	}

	.units,
	.documents {
		list-style: none;
		margin: 0;
		padding: 0;
	}

	.unit {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		padding-block: var(--space-2);
		border-block-start: 1px solid var(--color-border);
	}

	.unit-name,
	.text-link {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		min-block-size: var(--touch-target);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-accent);
		text-decoration: none;
	}

	.unit-name {
		color: var(--color-text);
		overflow-wrap: anywhere;
	}

	.unit-name:hover,
	.text-link:hover {
		text-decoration: underline;
	}

	.filters {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-end;
		gap: var(--space-3);
	}

	.filter {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		flex: 1 1 12rem;
		min-inline-size: 0;
	}

	.filter-label {
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}

	.filter-select,
	.btn {
		box-sizing: border-box;
		min-block-size: var(--touch-target);
		padding: 0 var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg);
		color: var(--color-text);
		font-size: var(--text-sm);
		font-family: inherit;
	}

	.filter-select {
		inline-size: 100%;
	}

	.btn {
		cursor: pointer;
		font-weight: var(--font-weight-medium);
	}

	.btn:hover {
		background: var(--color-bg-overlay);
	}

	.document {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-1) var(--space-3);
		min-block-size: var(--touch-target);
		padding-block: var(--space-2);
		border-block-start: 1px solid var(--color-border);
		color: var(--color-text);
		text-decoration: none;
	}

	.document:hover .document-title {
		text-decoration: underline;
	}

	.document-title {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		overflow-wrap: anywhere;
	}

	.document-meta {
		display: inline-flex;
		flex-wrap: wrap;
		gap: var(--space-1) var(--space-3);
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}

	.unit-name:focus-visible,
	.text-link:focus-visible,
	.document:focus-visible,
	.filter-select:focus-visible,
	.btn:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}
</style>
