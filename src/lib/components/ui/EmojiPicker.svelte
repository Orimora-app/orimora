<script lang="ts" module>
	interface EmojiEntry {
		char: string;
		/** Space-separated English keywords used for the search filter. */
		keywords: string;
	}

	/**
	 * Curated, dependency-free emoji set geared towards document / knowledge-base
	 * use. Not exhaustive by design — covers the glyphs people actually reach for
	 * when labelling templates, plus a free-text fallback for anything else.
	 */
	const CURATED_EMOJIS: readonly EmojiEntry[] = [
		{ char: '📄', keywords: 'document page file paper' },
		{ char: '📝', keywords: 'memo note write edit' },
		{ char: '📋', keywords: 'clipboard list tasks' },
		{ char: '📑', keywords: 'bookmark tabs sections' },
		{ char: '🗒️', keywords: 'notepad spiral note' },
		{ char: '📁', keywords: 'folder directory' },
		{ char: '📂', keywords: 'folder open directory' },
		{ char: '🗂️', keywords: 'dividers index files' },
		{ char: '🔖', keywords: 'bookmark label' },
		{ char: '🏷️', keywords: 'tag label price' },
		{ char: '📌', keywords: 'pin pushpin location' },
		{ char: '📎', keywords: 'paperclip attach' },
		{ char: '✅', keywords: 'check done complete approved' },
		{ char: '☑️', keywords: 'checkbox done task' },
		{ char: '📊', keywords: 'chart bar report stats analytics' },
		{ char: '📈', keywords: 'chart up growth trend' },
		{ char: '📉', keywords: 'chart down decline trend' },
		{ char: '📅', keywords: 'calendar date schedule' },
		{ char: '📆', keywords: 'calendar tear date' },
		{ char: '🗓️', keywords: 'calendar spiral planner' },
		{ char: '⏰', keywords: 'alarm clock time reminder' },
		{ char: '⭐', keywords: 'star favorite important' },
		{ char: '🌟', keywords: 'star glow shine highlight' },
		{ char: '🔥', keywords: 'fire hot trending urgent' },
		{ char: '💡', keywords: 'idea bulb tip insight' },
		{ char: '🎯', keywords: 'target goal objective aim' },
		{ char: '🚀', keywords: 'rocket launch start ship' },
		{ char: '🧩', keywords: 'puzzle piece component module' },
		{ char: '🛠️', keywords: 'tools build maintenance' },
		{ char: '⚙️', keywords: 'gear settings config' },
		{ char: '🔧', keywords: 'wrench fix tool' },
		{ char: '🔍', keywords: 'search find magnify research' },
		{ char: '📚', keywords: 'books library knowledge docs' },
		{ char: '📖', keywords: 'book open read guide' },
		{ char: '✏️', keywords: 'pencil write edit draft' },
		{ char: '🖊️', keywords: 'pen write sign' },
		{ char: '💼', keywords: 'briefcase work business' },
		{ char: '🏆', keywords: 'trophy win award goal' },
		{ char: '🎓', keywords: 'graduation learn education onboarding' },
		{ char: '🧪', keywords: 'experiment test lab science' },
		{ char: '🔬', keywords: 'microscope research analysis' },
		{ char: '💻', keywords: 'laptop computer dev code' },
		{ char: '🖥️', keywords: 'desktop computer monitor' },
		{ char: '📱', keywords: 'phone mobile device' },
		{ char: '✉️', keywords: 'email envelope message mail' },
		{ char: '📧', keywords: 'email mail inbox' },
		{ char: '💬', keywords: 'chat comment message speech' },
		{ char: '🔔', keywords: 'bell notification alert' },
		{ char: '🔒', keywords: 'lock secure private security' },
		{ char: '🔑', keywords: 'key access password' },
		{ char: '👤', keywords: 'user person profile account' },
		{ char: '👥', keywords: 'users team people group' },
		{ char: '🤝', keywords: 'handshake deal agreement partner' },
		{ char: '🌍', keywords: 'globe world earth global' },
		{ char: '🏠', keywords: 'home house overview start' },
		{ char: '🏢', keywords: 'office building company org' },
		{ char: '🛒', keywords: 'cart shopping order buy' },
		{ char: '💰', keywords: 'money finance budget bag' },
		{ char: '💳', keywords: 'card payment billing' },
		{ char: '📦', keywords: 'package box shipping product' },
		{ char: '🚚', keywords: 'truck delivery logistics' },
		{ char: '☕', keywords: 'coffee break meeting' },
		{ char: '🎉', keywords: 'party celebrate launch release' },
		{ char: '🎁', keywords: 'gift present reward' },
		{ char: '❤️', keywords: 'heart love favorite' },
		{ char: '⚠️', keywords: 'warning caution alert risk' },
		{ char: '❗', keywords: 'exclamation important alert' },
		{ char: '❓', keywords: 'question help faq unknown' },
		{ char: 'ℹ️', keywords: 'info information note' },
		{ char: '✨', keywords: 'sparkles new feature magic' },
		{ char: '📍', keywords: 'pin location place marker' },
		{ char: '🎨', keywords: 'art design palette creative' },
		{ char: '📷', keywords: 'camera photo image' },
		{ char: '🎬', keywords: 'clapper video film media' },
		{ char: '🎵', keywords: 'music note audio sound' },
		{ char: '🔗', keywords: 'link url reference chain' },
		{ char: '🧭', keywords: 'compass navigate direction guide' },
		{ char: '🗺️', keywords: 'map roadmap plan overview' },
		{ char: '🧠', keywords: 'brain mind idea knowledge' },
		{ char: '🩺', keywords: 'stethoscope health medical checkup' },
		{ char: '🛡️', keywords: 'shield security protection policy' },
	];
</script>

<script lang="ts">
	import { Popover } from 'bits-ui';
	import type { Snippet } from 'svelte';
	import * as m from '#lib/paraglide/messages.js';

	interface Props {
		/** Selected emoji (empty string = none). Bindable. */
		value: string;
		/** Forwarded to the trigger button so a `<label for>` can target it. */
		id?: string;
		/** Disables the trigger. */
		disabled?: boolean;
		/**
		 * Optional custom trigger. Receives `props` to spread onto the clickable
		 * element. When omitted, the default field-style trigger is rendered.
		 */
		trigger?: Snippet<[{ props: Record<string, unknown> }]>;
		/** Popover content alignment relative to the trigger. */
		align?: 'start' | 'center' | 'end';
		/** Called after the value changes via selection or clearing. */
		onValueChange?: (value: string) => void;
	}

	let {
		value = $bindable(''),
		id,
		disabled = false,
		trigger,
		align = 'center',
		onValueChange,
	}: Props = $props();

	let open = $state(false);
	let query = $state('');

	const filtered = $derived.by(() => {
		const q = query.trim().toLowerCase();
		if (!q) return CURATED_EMOJIS;
		return CURATED_EMOJIS.filter((e) => e.keywords.includes(q) || e.char === query.trim());
	});

	function select(char: string): void {
		value = char;
		open = false;
		query = '';
		onValueChange?.(char);
	}

	function clear(): void {
		value = '';
		open = false;
		query = '';
		onValueChange?.('');
	}
</script>

<Popover.Root bind:open>
	{#if trigger}
		<Popover.Trigger {id} {disabled}>
			{#snippet child({ props })}
				{@render trigger({ props })}
			{/snippet}
		</Popover.Trigger>
	{:else}
		<Popover.Trigger
			{id}
			{disabled}
			class="emoji-trigger"
			aria-label={m.emoji_picker_button_label()}
		>
			{#if value}
				<span class="emoji-trigger__glyph" aria-hidden="true">{value}</span>
			{:else}
				<span class="emoji-trigger__placeholder">{m.emoji_picker_none()}</span>
			{/if}
			<span class="emoji-trigger__chevron" aria-hidden="true">
				<svg
					width="14"
					height="14"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
				>
					<polyline points="6 9 12 15 18 9" />
				</svg>
			</span>
		</Popover.Trigger>
	{/if}

	<Popover.Portal>
		<Popover.Content
			class="emoji-popover"
			{align}
			sideOffset={6}
			aria-label={m.emoji_picker_title()}
		>
			<div class="emoji-popover__search">
				<input
					type="text"
					class="emoji-popover__input"
					placeholder={m.emoji_picker_search_placeholder()}
					autocomplete="off"
					bind:value={query}
				/>
			</div>
			{#if filtered.length === 0}
				<p class="emoji-popover__empty">{m.emoji_picker_no_results()}</p>
			{:else}
				<div class="emoji-popover__grid" role="listbox" aria-label={m.emoji_picker_title()}>
					{#each filtered as entry (entry.char)}
						<button
							type="button"
							class="emoji-cell"
							class:emoji-cell--selected={entry.char === value}
							role="option"
							aria-selected={entry.char === value}
							aria-label={entry.keywords}
							onclick={() => select(entry.char)}
						>
							{entry.char}
						</button>
					{/each}
				</div>
			{/if}
			<div class="emoji-popover__footer">
				<button
					type="button"
					class="emoji-popover__clear"
					onclick={clear}
					disabled={!value}
				>
					{m.emoji_picker_clear()}
				</button>
			</div>
		</Popover.Content>
	</Popover.Portal>
</Popover.Root>

<style>
	:global(.emoji-trigger) {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		min-height: var(--touch-target);
		min-width: 88px;
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-surface-raised, var(--color-surface));
		color: var(--color-text);
		font-family: inherit;
		font-size: var(--text-sm);
		cursor: pointer;
	}

	:global(.emoji-trigger:disabled) {
		opacity: 0.6;
		cursor: not-allowed;
	}

	:global(.emoji-trigger:focus-visible) {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	.emoji-trigger__glyph {
		font-size: var(--text-lg);
		line-height: 1;
	}

	.emoji-trigger__placeholder {
		color: var(--color-text-tertiary);
	}

	.emoji-trigger__chevron {
		display: inline-flex;
		margin-left: auto;
		color: var(--color-text-tertiary);
	}

	:global(.emoji-popover) {
		z-index: var(--z-dropdown, 100);
		width: min(320px, calc(100vw - 24px));
		padding: var(--space-2);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		background: var(--color-surface);
		box-shadow: var(--shadow-md, 0 4px 12px rgb(0 0 0 / 0.12));
	}

	.emoji-popover__search {
		margin-bottom: var(--space-2);
	}

	.emoji-popover__input {
		width: 100%;
		box-sizing: border-box;
		min-height: 40px;
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg, var(--color-surface));
		color: var(--color-text);
		font-family: inherit;
		font-size: var(--text-sm);
	}

	.emoji-popover__grid {
		display: grid;
		grid-template-columns: repeat(8, 1fr);
		gap: 2px;
		max-height: 220px;
		overflow-y: auto;
		-webkit-overflow-scrolling: touch;
	}

	@media (max-width: 479px) {
		.emoji-popover__grid {
			grid-template-columns: repeat(6, 1fr);
		}
	}

	.emoji-cell {
		display: flex;
		align-items: center;
		justify-content: center;
		aspect-ratio: 1;
		min-width: 36px;
		min-height: 36px;
		border: none;
		border-radius: var(--radius-md);
		background: transparent;
		font-size: var(--text-lg);
		line-height: 1;
		cursor: pointer;
	}

	.emoji-cell:hover {
		background: var(--color-sidebar-item-hover, var(--color-surface-muted));
	}

	.emoji-cell:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: -2px;
	}

	.emoji-cell--selected {
		background: var(--color-accent-subtle);
		outline: 1px solid var(--color-accent);
	}

	.emoji-popover__empty {
		margin: var(--space-3) 0;
		text-align: center;
		font-size: var(--text-sm);
		color: var(--color-text-tertiary);
	}

	.emoji-popover__footer {
		display: flex;
		justify-content: flex-end;
		margin-top: var(--space-2);
		padding-top: var(--space-2);
		border-top: 1px solid var(--color-border);
	}

	.emoji-popover__clear {
		min-height: 36px;
		padding: var(--space-1) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: transparent;
		color: var(--color-text-secondary);
		font-family: inherit;
		font-size: var(--text-xs);
		cursor: pointer;
	}

	.emoji-popover__clear:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
</style>
