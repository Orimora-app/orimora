<script lang="ts">
	import { SvelteSet } from 'svelte/reactivity';
	import { innerWidth } from 'svelte/reactivity/window';
	import * as m from '#lib/paraglide/messages.js';

	interface Props {
		allCapabilities: readonly string[];
		activeCapabilities: string[];
		readonly?: boolean;
		saving?: boolean;
		onsave?: (capabilities: string[]) => void;
	}

	let {
		allCapabilities,
		activeCapabilities,
		readonly = false,
		saving = false,
		onsave,
	}: Props = $props();

	/** Maps a capability string to its i18n key prefix (dots/underscores normalized). */
	function capMsgKey(cap: string): string {
		return 'cap_' + cap.replace(/\./g, '_').replace(/-/g, '_');
	}

	function getCapMeta(cap: string): { label: string; description: string } {
		const key = capMsgKey(cap);
		const labelKey = key + '_label';
		const descKey = key + '_desc';
		const label =
			(m as unknown as Record<string, (() => string) | undefined>)[labelKey]?.() ?? cap;
		const description =
			(m as unknown as Record<string, (() => string) | undefined>)[descKey]?.() ?? '';
		return { label, description };
	}

	const SECTION_DEFS: { key: string; capabilities: string[] }[] = [
		{
			key: 'documents',
			capabilities: [
				'document.create',
				'document.delete_any',
				'document.archive_any',
				'document.send',
			],
		},
		{
			key: 'collections',
			capabilities: [
				'collection.create',
				'collection.delete_any',
				'collection.manage_permissions',
			],
		},
		{
			key: 'tags',
			capabilities: ['tag.create', 'tag.use', 'tag.manage', 'tag.manage_permissions'],
		},
		{
			key: 'templates',
			capabilities: ['template.create', 'template.update_any', 'template.delete_any'],
		},
		{
			key: 'members',
			capabilities: ['member.invite', 'member.suspend', 'member.manage_groups'],
		},
		{ key: 'groups', capabilities: ['group.manage'] },
		{
			key: 'settings',
			capabilities: [
				'settings.team_edit',
				'settings.required_reading',
				'settings.gamification',
				'settings.maintenance',
				'settings.audit',
				'settings.backup',
				'settings.ai',
			],
		},
		{
			key: 'developer',
			capabilities: ['developer.api_key', 'developer.webhook', 'developer.mcp'],
		},
		{ key: 'comments', capabilities: ['comment.delete_any'] },
		{
			key: 'publishing',
			capabilities: ['publishing.manage', 'collection.share'],
		},
	];

	const sections = $derived(
		SECTION_DEFS.map((s) => ({
			...s,
			label:
				(m as unknown as Record<string, (() => string) | undefined>)[
					'caps_section_' + s.key
				]?.() ?? s.key,
			capabilities: s.capabilities.filter((cap) =>
				(allCapabilities as string[]).includes(cap)
			),
		})).filter((s) => s.capabilities.length > 0)
	);

	let draftCaps = $state(new SvelteSet(activeCapabilities));

	$effect(() => {
		draftCaps = new SvelteSet(activeCapabilities);
	});

	const diffCount = $derived.by(() => {
		const original = new Set(activeCapabilities);
		let count = 0;
		for (const cap of draftCaps) {
			if (!original.has(cap)) count++;
		}
		for (const cap of original) {
			if (!draftCaps.has(cap)) count++;
		}
		return count;
	});

	// SvelteSet mutations are reactive — no $state wrapper or reassignment needed.
	const openSections = new SvelteSet<string>();

	const isMobile = $derived((innerWidth.current ?? 1024) < 768);

	function toggleCap(cap: string) {
		if (readonly) return;
		const next = new SvelteSet(draftCaps);
		if (next.has(cap)) {
			next.delete(cap);
		} else {
			next.add(cap);
		}
		draftCaps = next;
	}

	function toggleSection(key: string) {
		if (openSections.has(key)) {
			openSections.delete(key);
		} else {
			openSections.add(key);
		}
	}

	function handleSave() {
		if (readonly || saving || diffCount === 0) return;
		onsave?.(Array.from(draftCaps));
	}

	const saveLabel = $derived(
		saving
			? m.groups_caps_saving()
			: diffCount > 0
				? m.groups_caps_save_n({ count: diffCount, suffix: diffCount === 1 ? '' : 's' })
				: m.groups_caps_save()
	);
</script>

<div class="permissions-matrix">
	{#each sections as section (section.key)}
		<div class="section">
			<h3 class="section-heading">
				{#if isMobile}
					<button
						type="button"
						class="section-header section-header--interactive"
						aria-expanded={openSections.has(section.key)}
						aria-controls="section-body-{section.key}"
						onclick={() => toggleSection(section.key)}
					>
						<span>{section.label}</span>
						<span
							class="chevron"
							class:open={openSections.has(section.key)}
							aria-hidden="true"
						>
							<svg
								width="16"
								height="16"
								viewBox="0 0 16 16"
								fill="none"
								aria-hidden="true"
							>
								<path
									d="M4 6l4 4 4-4"
									stroke="currentColor"
									stroke-width="1.5"
									stroke-linecap="round"
									stroke-linejoin="round"
								/>
							</svg>
						</span>
					</button>
				{:else}
					<span class="section-header">{section.label}</span>
				{/if}
			</h3>

			<div
				id="section-body-{section.key}"
				class="section-body"
				class:collapsed={isMobile && !openSections.has(section.key)}
			>
				{#each section.capabilities as cap (cap)}
					{@const meta = getCapMeta(cap)}
					{@const isActive = draftCaps.has(cap)}
					<label class="cap-row" class:cap-row--disabled={readonly}>
						<span class="cap-info">
							<span class="cap-label">{meta.label}</span>
							{#if meta.description}
								<span class="cap-desc">{meta.description}</span>
							{/if}
						</span>
						<span class="toggle-wrap">
							<input
								type="checkbox"
								class="toggle-input"
								checked={isActive}
								disabled={readonly}
								onchange={() => toggleCap(cap)}
							/>
							<span class="toggle-track">
								<span class="toggle-thumb"></span>
							</span>
						</span>
					</label>
				{/each}
			</div>
		</div>
	{/each}

	<div class="save-bar">
		<button
			type="button"
			class="save-btn"
			disabled={readonly || saving || diffCount === 0}
			onclick={handleSave}
		>
			{saveLabel}
		</button>
	</div>
</div>

<style>
	.permissions-matrix {
		display: flex;
		flex-direction: column;
	}

	.section {
		border-bottom: 1px solid var(--color-border, #e5e7eb);
	}

	.section:first-child {
		border-top: 1px solid var(--color-border, #e5e7eb);
	}

	.section-heading {
		margin: 0;
		font-size: inherit;
		font-weight: inherit;
	}

	.section-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		width: 100%;
		padding: 0.75rem 0;
		font-weight: 600;
		font-size: 0.85rem;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--color-text-secondary, #6b7280);
	}

	.section-header--interactive {
		background: none;
		border: none;
		cursor: pointer;
		min-height: var(--touch-target);
		text-align: left;
	}

	.section-header--interactive:focus-visible {
		outline: 2px solid var(--color-accent, #4f46e5);
		outline-offset: 2px;
		border-radius: 4px;
	}

	.chevron {
		display: flex;
		align-items: center;
		flex-shrink: 0;
		color: var(--color-text-secondary, #6b7280);
		transition: transform 0.2s ease;
	}

	@media (prefers-reduced-motion: reduce) {
		.chevron {
			transition: none;
		}
	}

	.chevron.open {
		transform: rotate(180deg);
	}

	.section-body {
		display: flex;
		flex-direction: column;
	}

	@media (max-width: 767px) {
		.section-body.collapsed {
			display: none;
		}
	}

	.cap-row {
		display: grid;
		grid-template-columns: 1fr auto;
		align-items: center;
		gap: 1rem;
		padding: 0.75rem 0;
		border-top: 1px solid var(--color-border-subtle, #f3f4f6);
		cursor: pointer;
		min-height: var(--touch-target);
	}

	.cap-row--disabled {
		cursor: default;
		opacity: 0.6;
	}

	.cap-info {
		display: flex;
		flex-direction: column;
		gap: 0.125rem;
	}

	.cap-label {
		font-size: 0.9rem;
		font-weight: 500;
		color: var(--color-text-primary, #111827);
		line-height: 1.3;
	}

	.cap-desc {
		font-size: 0.78rem;
		color: var(--color-text-secondary, #6b7280);
		line-height: 1.4;
	}

	/* Pill toggle */
	.toggle-wrap {
		position: relative;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		min-width: var(--touch-target);
		min-height: var(--touch-target);
	}

	.toggle-input {
		position: absolute;
		opacity: 0;
		width: 40px;
		height: 24px;
		margin: 0;
		cursor: pointer;
		z-index: 1;
	}

	.cap-row--disabled .toggle-input {
		cursor: not-allowed;
	}

	.toggle-track {
		display: flex;
		align-items: center;
		width: 40px;
		height: 24px;
		border-radius: 12px;
		background: var(--color-toggle-off, #d1d5db);
		padding: 2px;
		box-sizing: border-box;
		pointer-events: none;
		transition: background 0.15s ease;
	}

	.toggle-thumb {
		width: 20px;
		height: 20px;
		border-radius: 50%;
		background: #ffffff;
		box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2);
		flex-shrink: 0;
		transition: transform 0.15s ease;
	}

	@media (prefers-reduced-motion: reduce) {
		.toggle-track,
		.toggle-thumb {
			transition: none;
		}
	}

	.toggle-input:checked + .toggle-track {
		background: var(--color-accent, #4f46e5);
	}

	.toggle-input:checked + .toggle-track .toggle-thumb {
		transform: translateX(16px);
	}

	.toggle-input:focus-visible + .toggle-track {
		outline: 2px solid var(--color-accent, #4f46e5);
		outline-offset: 2px;
	}

	.toggle-input:disabled + .toggle-track {
		opacity: 0.5;
	}

	/* Save bar */
	.save-bar {
		display: flex;
		justify-content: flex-end;
		padding-top: 1rem;
	}

	.save-btn {
		padding: 0.5rem 1.25rem;
		font-size: 0.875rem;
		font-weight: 500;
		border: none;
		border-radius: var(--radius-md, 6px);
		background: var(--color-accent, #4f46e5);
		color: var(--color-on-accent, #fff);
		cursor: pointer;
		min-height: var(--touch-target);
		min-width: 80px;
		transition:
			background 0.15s ease,
			opacity 0.15s ease;
	}

	@media (prefers-reduced-motion: reduce) {
		.save-btn {
			transition: none;
		}
	}

	.save-btn:hover:not(:disabled) {
		background: var(--color-accent-hover, #4338ca);
	}

	.save-btn:focus-visible {
		outline: 2px solid var(--color-accent, #4f46e5);
		outline-offset: 2px;
	}

	.save-btn:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
</style>
