<script lang="ts">
	import { tick } from 'svelte';
	import { invalidate } from '$app/navigation';
	import { toast } from '$lib/stores/toast.svelte';
	import { TAG_COLOR_PRESETS } from '$lib/utils/tag-presets';
	import * as m from '$lib/paraglide/messages.js';

	interface Props {
		documentId: string;
		/** Initially loaded tags for this document */
		initialTags?: Array<{ id: string; name: string; color?: string | null }>;
	}

	type DocTag = { id: string; name: string; color: string | null };
	type TeamTag = { id: string; name: string; documentCount: number; color: string | null };

	let { documentId, initialTags }: Props = $props();

	let tags = $state<DocTag[]>([]);
	let allTeamTags = $state<TeamTag[]>([]);
	let showInput = $state(false);
	let inputValue = $state('');
	let createColor = $state<string | null>(null);
	let loading = $state(false);
	let teamListFetched = $state(false);
	let inputEl = $state<HTMLInputElement | undefined>(undefined);
	let prevDocumentId = $state<string | null>(null);
	let editingColorTagId = $state<string | null>(null);

	function mapInitialTag(t: { id: string; name: string; color?: string | null }): DocTag {
		return { id: t.id, name: t.name, color: t.color ?? null };
	}

	const suggestions = $derived.by(() => {
		const assigned = new Set(tags.map((t) => t.id));
		const q = inputValue.trim().toLowerCase();
		const list = allTeamTags.filter((t) => !assigned.has(t.id));
		if (!q) return list.slice(0, 12);
		return list.filter((t) => t.name.toLowerCase().includes(q)).slice(0, 12);
	});

	$effect.pre(() => {
		if (documentId !== prevDocumentId) {
			prevDocumentId = documentId;
			tags = (initialTags ?? []).map(mapInitialTag);
			showInput = false;
			inputValue = '';
			createColor = null;
			editingColorTagId = null;
		}
	});

	$effect(() => {
		if (!showInput || teamListFetched) return;

		let cancelled = false;

		void (async () => {
			loading = true;
			try {
				const res = await fetch('/api/tags.list');
				const payload = (await res.json()) as
					| { ok: true; data: TeamTag[] }
					| { ok: false; error: string };

				if (cancelled) return;

				if (!res.ok || !payload.ok) {
					toast.error(payload.ok === false ? payload.error : m.tag_load_failed());
					return;
				}

				allTeamTags = payload.data.map((row) => ({
					id: row.id,
					name: row.name,
					documentCount: row.documentCount ?? 0,
					color: row.color ?? null,
				}));
				teamListFetched = true;
			} catch {
				if (!cancelled) toast.error(m.tag_load_failed());
			} finally {
				if (!cancelled) loading = false;
			}
		})();

		return () => {
			cancelled = true;
		};
	});

	async function toggleInput() {
		showInput = !showInput;
		if (showInput) {
			await tick();
			inputEl?.focus();
		} else {
			inputValue = '';
			createColor = null;
		}
	}

	function toggleEditColor(tagId: string) {
		editingColorTagId = editingColorTagId === tagId ? null : tagId;
	}

	async function persistTagColor(tagId: string, color: string | null) {
		loading = true;
		try {
			const res = await fetch('/api/tags.update', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ id: tagId, color }),
			});
			const payload = (await res.json()) as
				| { ok: true; data: { id: string; color: string | null } }
				| { ok: false; error: string };

			if (!res.ok || !payload.ok) {
				toast.error(payload.ok === false ? payload.error : m.tag_color_update_failed());
				return;
			}

			const nextColor = payload.data.color;
			tags = tags.map((t) => (t.id === tagId ? { ...t, color: nextColor } : t));
			allTeamTags = allTeamTags.map((t) => (t.id === tagId ? { ...t, color: nextColor } : t));
			editingColorTagId = null;
			await invalidate('app:collections');
			await invalidate('app:document-tags');
		} catch {
			toast.error(m.tag_color_update_failed());
		} finally {
			loading = false;
		}
	}

	async function ensureTagAndAttach(name: string) {
		const trimmed = name.trim();
		if (!trimmed) return;

		loading = true;
		try {
			const body: { name: string; color?: string } = { name: trimmed };
			if (createColor) body.color = createColor;

			const createRes = await fetch('/api/tags.create', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(body),
			});
			const createPayload = (await createRes.json()) as
				| { ok: true; data: { id: string; name: string; color?: string | null } }
				| { ok: false; error: string };

			if (!createRes.ok || !createPayload.ok) {
				toast.error(
					createPayload.ok === false ? createPayload.error : m.tag_create_failed()
				);
				return;
			}

			const { id: tagId, name: normalizedName, color: tagColor } = createPayload.data;

			const addRes = await fetch('/api/documents.addTag', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ documentId, tagId }),
			});
			const addPayload = (await addRes.json()) as
				| { ok: true; data: unknown }
				| { ok: false; error: string };

			if (!addRes.ok || !addPayload.ok) {
				toast.error(addPayload.ok === false ? addPayload.error : m.tag_add_to_doc_failed());
				return;
			}

			const resolvedColor = tagColor ?? null;

			if (!tags.some((t) => t.id === tagId)) {
				tags = [...tags, { id: tagId, name: normalizedName, color: resolvedColor }];
			}

			const existing = allTeamTags.find((t) => t.id === tagId);
			if (!existing) {
				allTeamTags = [
					...allTeamTags,
					{ id: tagId, name: normalizedName, documentCount: 0, color: resolvedColor },
				];
			} else {
				allTeamTags = allTeamTags.map((t) =>
					t.id === tagId ? { ...t, color: resolvedColor } : t
				);
			}

			inputValue = '';
			createColor = null;
			showInput = false;
			await invalidate('app:collections');
			await invalidate('app:document-tags');
		} catch {
			toast.error(m.tag_add_failed());
		} finally {
			loading = false;
		}
	}

	async function removeTag(tagId: string) {
		loading = true;
		try {
			const res = await fetch('/api/documents.removeTag', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ documentId, tagId }),
			});
			const payload = (await res.json()) as
				| { ok: true; data: unknown }
				| { ok: false; error: string };

			if (!res.ok || !payload.ok) {
				toast.error(payload.ok === false ? payload.error : m.tag_remove_failed());
				return;
			}

			tags = tags.filter((t) => t.id !== tagId);
			if (editingColorTagId === tagId) editingColorTagId = null;
			await invalidate('app:collections');
			await invalidate('app:document-tags');
		} catch {
			toast.error(m.tag_remove_failed());
		} finally {
			loading = false;
		}
	}

	function onInputKeydown(e: KeyboardEvent) {
		if (e.key === 'Enter') {
			e.preventDefault();
			void ensureTagAndAttach(inputValue);
		} else if (e.key === 'Escape') {
			e.preventDefault();
			showInput = false;
			inputValue = '';
			createColor = null;
		}
	}

	function pickSuggestion(tag: TeamTag) {
		void ensureTagAndAttach(tag.name);
	}
</script>

<div class="tag-picker" role="group" aria-label={m.tag_document_tags_aria()}>
	<div class="row">
		{#each tags as tag (tag.id)}
			<div class="chip-wrap">
				<span
					class="chip"
					class:chip--colored={!!tag.color}
					style={tag.color ? `--tag-tint: ${tag.color}` : undefined}
				>
					<button
						type="button"
						class="chip-color-hit"
						aria-label={m.tag_change_color_aria({ name: tag.name })}
						aria-expanded={editingColorTagId === tag.id}
						disabled={loading}
						onclick={() => toggleEditColor(tag.id)}
					>
						<span
							class="chip-swatch"
							style:background={tag.color ?? 'var(--color-text-tertiary)'}
						></span>
					</button>
					<span class="chip-label">#{tag.name}</span>
					<button
						type="button"
						class="chip-remove"
						aria-label={m.tag_remove_aria({ name: tag.name })}
						disabled={loading}
						onclick={() => void removeTag(tag.id)}
					>
						×
					</button>
				</span>
				{#if editingColorTagId === tag.id}
					<div
						class="color-presets"
						role="group"
						aria-label={m.tag_color_aria({ name: tag.name })}
					>
						{#each TAG_COLOR_PRESETS as hex (hex)}
							<button
								type="button"
								class="color-swatch-btn"
								style:background={hex}
								aria-label="Set color {hex}"
								disabled={loading}
								onclick={() => void persistTagColor(tag.id, hex)}
							></button>
						{/each}
						<button
							type="button"
							class="color-reset-btn"
							disabled={loading}
							onclick={() => void persistTagColor(tag.id, null)}
						>
							{m.tag_color_default()}
						</button>
					</div>
				{/if}
			</div>
		{/each}

		<button
			type="button"
			class="add-toggle"
			aria-expanded={showInput}
			aria-label={showInput ? m.tag_close_input() : m.tag_add_tag()}
			disabled={loading}
			onclick={() => void toggleInput()}
		>
			+
		</button>
	</div>

	{#if showInput}
		<div class="input-block">
			<div class="input-wrap">
				<input
					bind:this={inputEl}
					type="text"
					class="tag-input"
					placeholder={m.tag_name_placeholder()}
					autocomplete="off"
					aria-autocomplete="list"
					aria-controls={suggestions.length > 0 ? 'tag-suggestions' : undefined}
					bind:value={inputValue}
					disabled={loading}
					onkeydown={onInputKeydown}
				/>
				{#if suggestions.length > 0}
					<ul id="tag-suggestions" class="suggestions" role="listbox">
						{#each suggestions as s (s.id)}
							<li role="presentation">
								<button
									type="button"
									class="suggestion"
									role="option"
									aria-selected="false"
									disabled={loading}
									onclick={() => pickSuggestion(s)}
								>
									<span
										class="suggestion-swatch"
										style:background={s.color ?? 'var(--color-text-tertiary)'}
									></span>
									#{s.name}
									<span class="count">{s.documentCount}</span>
								</button>
							</li>
						{/each}
					</ul>
				{/if}
			</div>
			<div
				class="color-presets color-presets--create"
				role="group"
				aria-label={m.tag_color_new_aria()}
			>
				<span class="color-presets-label">{m.tag_color_label()}</span>
				{#each TAG_COLOR_PRESETS as hex (hex)}
					<button
						type="button"
						class="color-swatch-btn"
						class:color-swatch-btn--selected={createColor === hex}
						style:background={hex}
						aria-label="Select {hex} for new tag"
						aria-pressed={createColor === hex}
						disabled={loading}
						onclick={() => (createColor = createColor === hex ? null : hex)}
					></button>
				{/each}
			</div>
		</div>
	{/if}
</div>

<style>
	.tag-picker {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
		margin-top: var(--space-4, 16px);
	}

	.row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.25rem;
	}

	.chip-wrap {
		display: flex;
		flex-direction: column;
		gap: 0.15rem;
		max-width: 100%;
	}

	.chip {
		display: inline-flex;
		align-items: center;
		gap: 0.12rem;
		padding: 0.06rem 0.28rem 0.06rem 0.15rem;
		border-radius: var(--radius-full, 9999px);
		background: var(--color-accent-subtle);
		color: var(--color-accent);
		font-size: 0.75rem;
		line-height: 1.25;
		max-width: 100%;
		border: 1px solid transparent;
	}

	.chip--colored {
		background: color-mix(in srgb, var(--tag-tint) 22%, var(--color-surface, #fff));
		color: var(--color-text);
		border-color: color-mix(in srgb, var(--tag-tint) 45%, transparent);
	}

	.chip-color-hit {
		display: flex;
		align-items: center;
		justify-content: center;
		margin: 0;
		padding: 4px 5px;
		border: none;
		border-radius: var(--radius-full, 9999px);
		background: transparent;
		cursor: pointer;
		flex-shrink: 0;
	}

	.chip-swatch {
		display: block;
		width: 10px;
		height: 10px;
		border-radius: var(--radius-full, 9999px);
		border: 1px solid color-mix(in srgb, var(--color-border) 60%, transparent);
		box-sizing: border-box;
	}

	.chip-label {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		min-width: 0;
	}

	.chip-remove {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 1.15rem;
		height: 1.15rem;
		padding: 0;
		margin: 0 0 0 1px;
		border: none;
		border-radius: var(--radius-full, 9999px);
		background: transparent;
		color: inherit;
		font-size: 0.9rem;
		line-height: 1;
		cursor: pointer;
		opacity: 0.7;
		flex-shrink: 0;
	}

	.chip-remove:hover:not(:disabled) {
		opacity: 1;
	}

	.chip-remove:disabled {
		cursor: not-allowed;
		opacity: 0.4;
	}

	.color-presets {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.28rem;
		padding: 0.15rem 0 0 0.05rem;
	}

	.color-presets--create {
		padding-top: 0.35rem;
		align-items: center;
	}

	.color-presets-label {
		font-size: 0.75rem;
		color: var(--color-text-secondary);
		margin-right: 0.15rem;
	}

	.color-swatch-btn {
		width: 22px;
		height: 22px;
		min-width: 22px;
		min-height: 22px;
		border-radius: var(--radius-full, 9999px);
		border: 2px solid transparent;
		cursor: pointer;
		padding: 0;
		box-sizing: border-box;
	}

	.color-swatch-btn:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	.color-swatch-btn--selected {
		border-color: var(--color-text);
		box-shadow: 0 0 0 1px var(--color-surface);
	}

	.color-reset-btn {
		font-size: 0.7rem;
		padding: 0.2rem 0.4rem;
		min-height: 0;
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-border);
		background: var(--color-surface);
		color: var(--color-text-secondary);
		cursor: pointer;
		font-family: inherit;
	}

	.add-toggle {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 1.35rem;
		height: 1.35rem;
		min-width: 1.35rem;
		min-height: 1.35rem;
		padding: 0;
		border: 1px solid color-mix(in srgb, var(--color-accent, #666) 22%, transparent);
		border-radius: var(--radius-full, 9999px);
		background: transparent;
		color: var(--color-accent, #666);
		font-size: 0.95rem;
		line-height: 1;
		cursor: pointer;
		opacity: 0.65;
		flex-shrink: 0;
	}

	.add-toggle:hover:not(:disabled) {
		opacity: 1;
	}

	.add-toggle:disabled {
		cursor: not-allowed;
		opacity: 0.35;
	}

	.input-block {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
		align-self: flex-start;
		width: 100%;
		max-width: min(20rem, 100%);
	}

	.input-wrap {
		position: relative;
		width: 100%;
	}

	.tag-input {
		width: 100%;
		box-sizing: border-box;
		padding: 0.28rem 0.45rem;
		min-height: 0;
		border: 1px solid color-mix(in srgb, var(--color-accent, #666) 30%, transparent);
		border-radius: 0.3rem;
		font: inherit;
		font-size: 0.8125rem;
		background: var(--color-surface, #fff);
		color: inherit;
	}

	.suggestions {
		position: absolute;
		z-index: 20;
		left: 0;
		right: 0;
		top: calc(100% + 0.2rem);
		margin: 0;
		padding: 0.2rem 0;
		list-style: none;
		max-height: 11rem;
		overflow-y: auto;
		border-radius: 0.35rem;
		border: 1px solid color-mix(in srgb, var(--color-accent, #666) 20%, transparent);
		background: var(--color-surface, #fff);
		box-shadow: 0 4px 12px rgb(0 0 0 / 0.08);
	}

	.suggestion {
		display: flex;
		align-items: center;
		gap: 0.35rem;
		width: 100%;
		padding: 0.28rem 0.45rem;
		min-height: 0;
		border: none;
		background: transparent;
		font: inherit;
		font-size: 0.75rem;
		text-align: left;
		cursor: pointer;
		color: inherit;
		box-sizing: border-box;
	}

	.suggestion-swatch {
		width: 10px;
		height: 10px;
		border-radius: var(--radius-full, 9999px);
		flex-shrink: 0;
		border: 1px solid color-mix(in srgb, var(--color-border) 50%, transparent);
	}

	.suggestion:hover:not(:disabled) {
		background: var(--color-accent-subtle);
	}

	.suggestion:disabled {
		cursor: not-allowed;
		opacity: 0.5;
	}

	.count {
		font-size: 0.75rem;
		opacity: 0.6;
		margin-left: auto;
	}
</style>
