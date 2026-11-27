<script lang="ts">
	import { enhance } from '$app/forms';
	import * as m from '#lib/paraglide/messages.js';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import type { PageData } from './$types';

	interface Props {
		data: PageData;
	}

	let { data }: Props = $props();

	function formatDate(date: Date | string | null): string {
		if (!date) return '';
		const d = new Date(date);
		return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
	}
</script>

<svelte:head>
	<title>{m.archive_title()}</title>
</svelte:head>

<div class="archive-page">
	<div class="page-header">
		<div class="page-header__text">
			<h1>{m.archive_heading()}</h1>
			<p class="subtitle">{m.archive_subtitle()}</p>
		</div>
	</div>

	{#if data.documents.length === 0}
		<EmptyState title={m.archive_empty_title()} description={m.archive_empty_desc()}>
			{#snippet icon()}
				<svg
					width="22"
					height="22"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="1.75"
					stroke-linecap="round"
					stroke-linejoin="round"
					aria-hidden="true"
				>
					<path d="M21 8v13H3V8" />
					<path d="M1 3h22v5H1z" />
					<path d="M10 12h4" />
				</svg>
			{/snippet}
		</EmptyState>
	{:else}
		<ul class="doc-list" role="list">
			{#each data.documents as doc (doc.id)}
				<li class="doc-item">
					<div class="doc-info">
						<a href="/doc/{doc.id}" class="doc-title-link">
							{#if doc.emoji}<span class="doc-emoji">{doc.emoji}</span>{/if}
							<span class="doc-title">{doc.title || m.doc_untitled()}</span>
						</a>
						<span class="doc-meta">
							{m.archive_archived_date({ date: formatDate(doc.archivedAt) })}
							{#if doc.collectionName}
								· {doc.collectionName}
							{/if}
						</span>
					</div>
					{#if data.canWrite}
						<div class="doc-actions">
							<form method="POST" action="?/unarchive" use:enhance>
								<input type="hidden" name="id" value={doc.id} />
								<button type="submit" class="btn-unarchive">
									{m.archive_restore()}
								</button>
							</form>
						</div>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
</div>

<style>
	.archive-page {
		max-width: 720px;
		margin: 0 auto;
		padding: 48px 32px;
	}

	.page-header {
		margin-bottom: 32px;
	}

	.page-header__text {
		min-width: 0;
	}

	.page-header h1 {
		font-size: 1.75rem;
		font-weight: 700;
		color: var(--color-text);
		margin: 0 0 8px;
	}

	.subtitle {
		font-size: 0.875rem;
		color: var(--color-text-secondary);
		margin: 0;
		line-height: 1.5;
	}

	.doc-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.doc-item {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 12px 16px;
		border-radius: 8px;
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		gap: 16px;
	}

	.doc-info {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}

	.doc-title-link {
		display: flex;
		align-items: center;
		min-width: 0;
		text-decoration: none;
		color: var(--color-text);
		border-radius: 4px;
	}

	.doc-title-link:hover {
		text-decoration: underline;
		color: var(--color-accent);
	}

	.doc-title {
		font-size: 0.9375rem;
		font-weight: 500;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.doc-emoji {
		margin-right: 6px;
		flex-shrink: 0;
	}

	.doc-meta {
		font-size: 0.75rem;
		color: var(--color-text-secondary);
	}

	.doc-actions {
		flex-shrink: 0;
	}

	.btn-unarchive {
		min-height: var(--touch-target);
		min-width: var(--touch-target);
		padding: 0 14px;
		font-size: 0.8125rem;
		font-weight: 500;
		font-family: inherit;
		border-radius: 6px;
		border: 1px solid var(--color-border);
		background: var(--color-surface);
		color: var(--color-text);
		cursor: pointer;
		transition: background 0.1s;
		white-space: nowrap;
	}

	.btn-unarchive:hover {
		background: var(--color-bg-overlay);
	}

	@media (max-width: 767px) {
		.archive-page {
			padding: 24px 16px 80px;
		}

		.doc-item {
			flex-direction: column;
			align-items: stretch;
		}

		.doc-actions {
			align-self: flex-end;
		}
	}
</style>
