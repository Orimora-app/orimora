<script lang="ts">
	import { enhance } from '$app/forms';
	import * as m from '#lib/paraglide/messages.js';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import type { PageData } from './$types';

	interface Props {
		data: PageData;
	}

	let { data }: Props = $props();
	let emptyingTrash = $state(false);

	function formatDate(date: Date | string): string {
		const d = new Date(date);
		return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
	}

	/** Days remaining before auto-purge (30-day retention) */
	function daysUntilPurge(deletedAt: Date | string): number {
		const deleted = new Date(deletedAt).getTime();
		const expires = deleted + 30 * 24 * 60 * 60 * 1000;
		return Math.max(0, Math.ceil((expires - Date.now()) / (24 * 60 * 60 * 1000)));
	}
</script>

<svelte:head>
	<title>{m.trash_title()}</title>
</svelte:head>

<div class="trash-page">
	<div class="page-header">
		<div class="page-header__text">
			<h1>{m.trash_heading()}</h1>
			<p class="subtitle">{m.trash_subtitle()}</p>
		</div>
		{#if data.documents.length > 0}
			<form
				method="POST"
				action="?/emptyTrash"
				use:enhance={() => {
					emptyingTrash = true;
					return async ({ update }) => {
						await update();
						emptyingTrash = false;
					};
				}}
			>
				<button
					type="submit"
					class="btn-empty-trash"
					disabled={emptyingTrash}
					onclick={(e) => {
						if (
							!confirm(
								m.trash_confirm_empty({ count: String(data.documents.length) })
							)
						) {
							e.preventDefault();
						}
					}}
				>
					{emptyingTrash ? m.trash_emptying() : m.trash_empty_btn()}
				</button>
			</form>
		{/if}
	</div>

	{#if data.documents.length === 0}
		<EmptyState title={m.trash_empty_title()} description={m.trash_empty_desc()}>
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
					<polyline points="3 6 5 6 21 6" />
					<path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
					<path d="M10 11v6M14 11v6" />
				</svg>
			{/snippet}
		</EmptyState>
	{:else}
		<ul class="doc-list" role="list">
			{#each data.documents as doc (doc.id)}
				{@const remaining = doc.deletedAt ? daysUntilPurge(doc.deletedAt) : 30}
				<li class="doc-item">
					<div class="doc-info">
						<span class="doc-title">
							{#if doc.emoji}<span class="doc-emoji">{doc.emoji}</span>{/if}
							{doc.title || m.doc_untitled()}
						</span>
						<span class="doc-meta">
							{#if doc.deletedAt}{m.trash_deleted_date({
									date: formatDate(doc.deletedAt),
								})} ·
							{/if}
							<span
								class="doc-expiry"
								class:doc-expiry--urgent={remaining <= 3}
								class:doc-expiry--warning={remaining > 3 && remaining <= 7}
							>
								{remaining === 0
									? m.trash_purging_soon()
									: m.trash_days_left({ count: String(remaining) })}
							</span>
						</span>
					</div>
					<div class="doc-actions">
						<form method="POST" action="?/restore" use:enhance>
							<input type="hidden" name="id" value={doc.id} />
							<button type="submit" class="btn-restore">{m.trash_restore()}</button>
						</form>
						<form method="POST" action="?/purge" use:enhance>
							<input type="hidden" name="id" value={doc.id} />
							<button
								type="submit"
								class="btn-purge"
								onclick={(e) => {
									if (!confirm(m.trash_confirm_purge())) e.preventDefault();
								}}
							>
								{m.trash_delete_permanently()}
							</button>
						</form>
					</div>
				</li>
			{/each}
		</ul>
	{/if}
</div>

<style>
	.trash-page {
		max-width: 720px;
		margin: 0 auto;
		padding: 48px 32px;
	}

	.page-header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 16px;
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
	}

	.btn-empty-trash {
		flex-shrink: 0;
		padding: 7px 14px;
		font-size: 0.8125rem;
		font-weight: 500;
		font-family: inherit;
		color: var(--color-danger, #d83737);
		background: var(--color-danger-subtle, #fde8e8);
		border: 1px solid color-mix(in srgb, var(--color-danger, #d83737) 30%, transparent);
		border-radius: 6px;
		cursor: pointer;
		transition: background 0.1s;
		white-space: nowrap;
	}

	.btn-empty-trash:hover:not(:disabled) {
		background: color-mix(in srgb, var(--color-danger, #d83737) 15%, transparent);
	}

	.btn-empty-trash:disabled {
		opacity: 0.6;
		cursor: not-allowed;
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

	.doc-title {
		font-size: 0.9375rem;
		font-weight: 500;
		color: var(--color-text);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.doc-emoji {
		margin-right: 6px;
	}

	.doc-meta {
		font-size: 0.75rem;
		color: var(--color-text-secondary);
	}

	.doc-expiry {
		font-size: 0.6875rem;
		font-weight: 500;
		padding: 1px 5px;
		border-radius: 4px;
		background: var(--color-bg-overlay);
		color: var(--color-text-tertiary);
	}

	.doc-expiry--warning {
		background: var(--color-warning-subtle, #fef3dc);
		color: var(--color-warning, #c77c0a);
	}

	.doc-expiry--urgent {
		background: var(--color-danger-subtle, #fde8e8);
		color: var(--color-danger, #d83737);
	}

	.doc-actions {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-shrink: 0;
	}

	.btn-restore,
	.btn-purge {
		font-size: 0.8125rem;
		padding: 6px 12px;
		border-radius: 6px;
		border: 1px solid var(--color-border);
		cursor: pointer;
		transition:
			background 0.1s,
			color 0.1s;
		white-space: nowrap;
	}

	.btn-restore {
		background: var(--color-surface);
		color: var(--color-text);
	}

	.btn-restore:hover {
		background: var(--color-bg-overlay);
	}

	.btn-purge {
		background: transparent;
		color: var(--color-error, #ef4444);
		border-color: transparent;
	}

	.btn-purge:hover {
		background: rgba(239, 68, 68, 0.08);
	}
</style>
