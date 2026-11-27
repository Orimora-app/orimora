<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { toast } from '#lib/stores/toast.svelte.ts';
	import Editor from '#lib/components/editor/Editor.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	type SaveState = 'idle' | 'saving' | 'saved' | 'error';
	let saveState = $state<SaveState>('idle');

	/** Monotonic counter so a slow response can't overwrite a newer save. */
	let saveSeq = 0;
	let pendingContent: object | null = null;
	let savedResetTimer: ReturnType<typeof setTimeout> | null = null;

	function debounce<T extends (...args: never[]) => unknown>(fn: T, ms: number): T {
		let timer: ReturnType<typeof setTimeout>;
		return ((...args: Parameters<T>) => {
			clearTimeout(timer);
			timer = setTimeout(() => fn(...args), ms);
		}) as T;
	}

	async function persist(content: object, seq: number): Promise<void> {
		saveState = 'saving';
		try {
			const res = await fetch('/api/templates.update', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ id: data.template.id, content }),
			});
			if (seq !== saveSeq) return;
			if (!res.ok) {
				const body = (await res.json().catch(() => ({}))) as { error?: string };
				throw new Error(body.error ?? `HTTP ${res.status}`);
			}
			pendingContent = null;
			saveState = 'saved';
			if (savedResetTimer) clearTimeout(savedResetTimer);
			savedResetTimer = setTimeout(() => {
				if (saveState === 'saved') saveState = 'idle';
			}, 2000);
		} catch (err) {
			if (seq !== saveSeq) return;
			saveState = 'error';
			toast.error(err instanceof Error ? err.message : m.template_editor_save_failed());
		}
	}

	const debouncedPersist = debounce(persist, 1000);

	function handleUpdate(content: object): void {
		pendingContent = content;
		const seq = ++saveSeq;
		debouncedPersist(content, seq);
	}

	async function forceSave(): Promise<void> {
		if (!pendingContent) return;
		const seq = ++saveSeq;
		await persist(pendingContent, seq);
	}

	function handleKeydown(e: KeyboardEvent): void {
		if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
			e.preventDefault();
			void forceSave();
		}
	}
</script>

<svelte:head>
	<title>{m.template_editor_title({ name: data.template.name })}</title>
</svelte:head>

<svelte:window onkeydown={handleKeydown} />

<div class="tpl-editor">
	<header class="tpl-editor__bar">
		<a class="tpl-editor__back" href="/settings/templates">
			<svg
				width="16"
				height="16"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				stroke-linecap="round"
				stroke-linejoin="round"
				aria-hidden="true"
			>
				<polyline points="15 18 9 12 15 6" />
			</svg>
			{m.template_editor_back()}
		</a>
		<div class="tpl-editor__meta">
			<span class="tpl-editor__emoji" aria-hidden="true">{data.template.emoji ?? '📋'}</span>
			<span class="tpl-editor__name">{data.template.name}</span>
		</div>
		<span
			class="tpl-editor__status"
			class:tpl-editor__status--error={saveState === 'error'}
			role="status"
			aria-live="polite"
		>
			{#if saveState === 'saving'}
				{m.template_editor_saving()}
			{:else if saveState === 'saved'}
				{m.template_editor_saved()}
			{:else if saveState === 'error'}
				{m.template_editor_save_failed()}
			{/if}
		</span>
	</header>

	<p class="tpl-editor__hint">{m.template_editor_hint()}</p>

	<div class="tpl-editor__surface">
		<Editor
			content={data.template.content as object | null}
			editable={true}
			fullWidth={true}
			showSaveIndicator={false}
			onUpdate={(content) => handleUpdate(content)}
		/>
	</div>
</div>

<style>
	.tpl-editor {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		min-height: 100%;
	}

	.tpl-editor__bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-3);
		padding-bottom: var(--space-3);
		border-bottom: 1px solid var(--color-border);
	}

	.tpl-editor__back {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		min-height: var(--touch-target);
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-md);
		color: var(--color-text-secondary);
		text-decoration: none;
		font-size: var(--text-sm);
	}

	.tpl-editor__back:hover {
		color: var(--color-text);
		background: var(--color-surface-muted, var(--color-surface));
	}

	.tpl-editor__meta {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-width: 0;
	}

	.tpl-editor__emoji {
		font-size: var(--text-lg);
		line-height: 1;
	}

	.tpl-editor__name {
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.tpl-editor__status {
		margin-left: auto;
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
		min-height: 1.2em;
	}

	.tpl-editor__status--error {
		color: var(--color-danger);
	}

	.tpl-editor__hint {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
	}

	.tpl-editor__surface {
		min-height: 50dvh;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		background: var(--color-surface);
	}
</style>
