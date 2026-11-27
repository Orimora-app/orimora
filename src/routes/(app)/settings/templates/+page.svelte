<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { invalidate, goto } from '$app/navigation';
	import { toast } from '#lib/stores/toast.svelte.ts';
	import EmojiPicker from '#lib/components/ui/EmojiPicker.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	let name = $state('');
	let title = $state('');
	let emoji = $state('');
	let defaultCollectionId = $state('');
	let submitting = $state(false);

	let editingId = $state<string | null>(null);
	let editName = $state('');
	let editTitle = $state('');
	let editEmoji = $state('');
	let editCollectionId = $state('');
	let editSubmitting = $state(false);

	async function parseApi<T>(
		res: Response
	): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
		const json = (await res.json()) as { ok?: boolean; data?: T; error?: string };
		if (!res.ok || !json.ok) {
			return { ok: false, error: json.error ?? `HTTP ${res.status}` };
		}
		return { ok: true, data: json.data as T };
	}

	async function refreshTemplates() {
		await invalidate('app:collections');
	}

	async function handleSubmit(e: SubmitEvent) {
		e.preventDefault();
		if (!data.canWrite || !name.trim()) return;
		submitting = true;
		try {
			const body: Record<string, unknown> = {
				name: name.trim(),
				title: title.trim() || undefined,
				emoji: emoji.trim() || null,
				defaultCollectionId: defaultCollectionId || null,
			};
			const res = await fetch('/api/templates.create', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(body),
			});
			const out = await parseApi<{ id: string }>(res);
			if (!out.ok) throw new Error(out.error);
			name = '';
			title = '';
			emoji = '';
			defaultCollectionId = '';
			await refreshTemplates();
			toast.success(m.settings_templates_toast_saved());
			await goto(`/settings/templates/${out.data.id}/edit`);
		} catch (err) {
			toast.error(
				err instanceof Error ? err.message : m.settings_templates_toast_save_failed()
			);
		} finally {
			submitting = false;
		}
	}

	function cancelEdit() {
		editingId = null;
	}

	async function startEdit(id: string) {
		try {
			const res = await fetch(`/api/templates.info?id=${encodeURIComponent(id)}`);
			const out = await parseApi<{
				name: string;
				title: string;
				emoji: string | null;
				defaultCollectionId: string | null;
			}>(res);
			if (!out.ok) throw new Error(out.error);
			editingId = id;
			editName = out.data.name;
			editTitle = out.data.title;
			editEmoji = out.data.emoji ?? '';
			editCollectionId = out.data.defaultCollectionId ?? '';
		} catch (err) {
			toast.error(
				err instanceof Error ? err.message : m.settings_templates_toast_load_failed()
			);
		}
	}

	async function saveEdit(e: SubmitEvent) {
		e.preventDefault();
		if (!editingId || !data.canWrite || !editName.trim()) return;
		editSubmitting = true;
		try {
			const res = await fetch('/api/templates.update', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					id: editingId,
					name: editName.trim(),
					title: editTitle.trim() || undefined,
					emoji: editEmoji.trim() || null,
					defaultCollectionId: editCollectionId || null,
				}),
			});
			const out = await parseApi<unknown>(res);
			if (!out.ok) throw new Error(out.error);
			cancelEdit();
			await refreshTemplates();
			toast.success(m.settings_templates_toast_updated());
		} catch (err) {
			toast.error(
				err instanceof Error ? err.message : m.settings_templates_toast_update_failed()
			);
		} finally {
			editSubmitting = false;
		}
	}

	async function duplicateTemplate(id: string) {
		if (!data.canWrite) return;
		try {
			const res = await fetch('/api/templates.duplicate', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ id }),
			});
			const out = await parseApi<unknown>(res);
			if (!out.ok) throw new Error(out.error);
			await refreshTemplates();
			toast.success(m.settings_templates_toast_duplicated());
		} catch (err) {
			toast.error(
				err instanceof Error ? err.message : m.settings_templates_toast_duplicate_failed()
			);
		}
	}

	async function deleteTemplate(id: string) {
		if (!data.canWrite) return;
		if (!confirm(m.settings_templates_delete_confirm())) return;
		try {
			const res = await fetch('/api/templates.delete', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ id }),
			});
			const out = await parseApi<unknown>(res);
			if (!out.ok) throw new Error(out.error);
			if (editingId === id) cancelEdit();
			await refreshTemplates();
			toast.success(m.settings_templates_toast_deleted());
		} catch (err) {
			toast.error(
				err instanceof Error ? err.message : m.settings_templates_toast_delete_failed()
			);
		}
	}
</script>

<svelte:head>
	<title>{m.settings_templates_title()}</title>
</svelte:head>

<div class="templates-page">
	<h1 class="page-title">{m.settings_templates_heading()}</h1>
	<p class="lead">
		{m.settings_templates_lead()}
	</p>

	{#if !data.canWrite}
		<p class="notice" role="status">{m.settings_templates_read_only()}</p>
	{/if}

	<section class="card">
		<h2 class="card-title">{m.settings_templates_existing()}</h2>
		{#if data.templates.length === 0}
			<p class="muted">{m.settings_templates_none()}</p>
		{:else}
			<ul class="template-list" aria-label={m.settings_templates_template_list_aria()}>
				{#each data.templates as t (t.id)}
					<li class="template-row-wrap">
						{#if editingId === t.id}
							<form class="edit-form" onsubmit={saveEdit}>
								<p class="edit-form__title">{m.settings_templates_edit()}</p>
								<div class="field">
									<label for="edit-name-{t.id}" class="field-label">
										{m.settings_templates_name()}
									</label>
									<input
										id="edit-name-{t.id}"
										class="field-input"
										type="text"
										bind:value={editName}
										required
										maxlength="200"
										autocomplete="off"
									/>
								</div>
								<div class="field">
									<label for="edit-title-{t.id}" class="field-label">
										{m.settings_templates_default_title()}
									</label>
									<input
										id="edit-title-{t.id}"
										class="field-input"
										type="text"
										bind:value={editTitle}
										maxlength="255"
										autocomplete="off"
									/>
								</div>
								<div class="field">
									<label for="edit-emoji-{t.id}" class="field-label">
										{m.settings_templates_emoji()}
									</label>
									<EmojiPicker id="edit-emoji-{t.id}" bind:value={editEmoji} />
								</div>
								<div class="field">
									<label for="edit-col-{t.id}" class="field-label">
										{m.settings_templates_collection()}
									</label>
									<select
										id="edit-col-{t.id}"
										class="field-input field-select"
										bind:value={editCollectionId}
									>
										<option value="">
											{m.settings_templates_collection_none()}
										</option>
										{#each data.collections as col (col.id)}
											<option value={col.id}>{col.name}</option>
										{/each}
									</select>
								</div>
								<p class="field-hint">{m.settings_templates_body_hint()}</p>
								<div class="edit-form__actions">
									<button
										type="button"
										class="btn-secondary"
										onclick={cancelEdit}
									>
										{m.cancel()}
									</button>
									<button
										type="submit"
										class="btn-primary"
										disabled={editSubmitting || !editName.trim()}
									>
										{editSubmitting ? m.settings_templates_saving() : m.save()}
									</button>
								</div>
							</form>
						{:else}
							<div class="template-row">
								<span class="template-emoji" aria-hidden="true">
									{t.emoji ?? '📋'}
								</span>
								<div class="template-meta">
									<span class="template-name">{t.name}</span>
									<span class="template-title-hint">
										{m.settings_templates_default_title_hint({
											title: t.title,
										})}
									</span>
								</div>
								{#if data.canWrite}
									<div class="template-actions">
										<a class="btn-ghost" href="/settings/templates/{t.id}/edit">
											{m.settings_templates_edit_content()}
										</a>
										<button
											type="button"
											class="btn-ghost"
											onclick={() => duplicateTemplate(t.id)}
										>
											{m.settings_templates_duplicate()}
										</button>
										<button
											type="button"
											class="btn-ghost"
											onclick={() => startEdit(t.id)}
										>
											{m.settings_templates_edit_btn()}
										</button>
										<button
											type="button"
											class="btn-ghost btn-ghost--danger"
											onclick={() => deleteTemplate(t.id)}
										>
											{m.settings_templates_delete_btn()}
										</button>
									</div>
								{/if}
							</div>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
	</section>

	{#if data.canWrite}
		<section class="card">
			<h2 class="card-title">{m.settings_templates_new()}</h2>
			<form class="form-stack" onsubmit={handleSubmit}>
				<div class="field">
					<label for="tpl-name" class="field-label">{m.settings_templates_name()}</label>
					<input
						id="tpl-name"
						class="field-input"
						type="text"
						bind:value={name}
						required
						maxlength="200"
						autocomplete="off"
						placeholder={m.settings_templates_name_placeholder()}
					/>
					<span class="field-hint">{m.settings_templates_name_hint()}</span>
				</div>
				<div class="field">
					<label for="tpl-title" class="field-label">
						{m.settings_templates_default_title()}
					</label>
					<input
						id="tpl-title"
						class="field-input"
						type="text"
						bind:value={title}
						maxlength="255"
						autocomplete="off"
						placeholder={m.settings_templates_title_placeholder()}
					/>
				</div>
				<div class="field">
					<label for="tpl-emoji" class="field-label">
						{m.settings_templates_emoji()}
					</label>
					<EmojiPicker id="tpl-emoji" bind:value={emoji} />
				</div>
				<div class="field">
					<label for="tpl-collection" class="field-label">
						{m.settings_templates_collection()}
					</label>
					<select
						id="tpl-collection"
						class="field-input field-select"
						bind:value={defaultCollectionId}
					>
						<option value="">{m.settings_templates_collection_none()}</option>
						{#each data.collections as col (col.id)}
							<option value={col.id}>{col.name}</option>
						{/each}
					</select>
				</div>
				<div class="form-actions">
					<button type="submit" class="btn-primary" disabled={submitting || !name.trim()}>
						{submitting ? m.settings_templates_saving() : m.settings_templates_create()}
					</button>
				</div>
			</form>
		</section>
	{/if}
</div>

<style>
	.templates-page {
		max-width: 640px;
	}

	.page-title {
		margin: 0 0 var(--space-2);
		font-size: var(--text-xl);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		line-height: var(--line-height-tight);
	}

	.lead {
		margin: 0 0 var(--space-6);
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		line-height: 1.5;
	}

	.notice {
		margin: 0 0 var(--space-4);
		padding: var(--space-3) var(--space-4);
		background: var(--color-surface-muted);
		border-radius: var(--radius-md);
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}

	.card {
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		padding: var(--space-6) var(--space-8);
		margin-bottom: var(--space-6);
	}

	.card-title {
		margin: 0 0 var(--space-4);
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}

	.muted {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-tertiary);
	}

	.template-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.template-row-wrap {
		margin: 0;
	}

	.template-row {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-start;
		gap: var(--space-3);
		padding: var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		min-height: var(--touch-target);
	}

	.template-emoji {
		font-size: var(--text-lg);
		line-height: 1.2;
		flex-shrink: 0;
	}

	.template-meta {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		min-width: 0;
		flex: 1 1 160px;
	}

	.template-name {
		font-weight: var(--font-weight-medium);
		color: var(--color-text);
	}

	.template-title-hint {
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
	}

	.template-actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1);
		align-items: center;
		width: 100%;
		justify-content: flex-start;
	}

	@media (min-width: 480px) {
		.template-actions {
			width: auto;
			margin-left: auto;
			justify-content: flex-end;
		}
	}

	.btn-ghost {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-height: var(--touch-target);
		min-width: var(--touch-target);
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: transparent;
		font-size: var(--text-sm);
		color: var(--color-text);
		cursor: pointer;
		font-family: inherit;
		text-decoration: none;
	}

	.btn-ghost--danger {
		color: var(--color-danger, #c62828);
		border-color: color-mix(in srgb, var(--color-danger, #c62828) 35%, var(--color-border));
	}

	.edit-form {
		padding: var(--space-4);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	.edit-form__title {
		margin: 0;
		font-size: var(--text-sm);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}

	.edit-form__actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
		margin-top: var(--space-1);
	}

	.btn-secondary {
		min-height: var(--touch-target);
		padding: 0 var(--space-4);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-surface-raised);
		font-size: var(--text-sm);
		color: var(--color-text);
		cursor: pointer;
		font-family: inherit;
	}

	.form-stack {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}

	.field {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.field-label {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text);
	}

	.field-input {
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		font-size: var(--text-sm);
		font-family: inherit;
		color: var(--color-text);
		background: var(--color-surface-raised);
		min-height: var(--touch-target);
	}

	.field-select {
		appearance: auto;
	}

	.field-hint {
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
	}

	.form-actions {
		margin-top: var(--space-2);
	}

	.btn-primary {
		min-height: var(--touch-target);
		padding: 0 var(--space-5);
		border: none;
		border-radius: var(--radius-md);
		background: var(--color-accent);
		color: var(--color-on-accent, #fff);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		cursor: pointer;
		font-family: inherit;
	}

	.btn-primary:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}

	@media (max-width: 767px) {
		.card {
			padding: var(--space-4) var(--space-4);
		}
	}
</style>
