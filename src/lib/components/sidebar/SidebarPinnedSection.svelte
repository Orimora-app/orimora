<script lang="ts">
	import * as m from '$lib/paraglide/messages.js';

	type PinItem = {
		pinId: string;
		id: string;
		title: string;
		emoji: string | null;
	};

	interface Props {
		pins: PinItem[];
		pinsExpanded: boolean;
		currentDocId?: string | null;
		isPinned: (id: string) => boolean;
		onToggleExpanded: () => void;
		onTogglePin: (id: string, e: MouseEvent) => void;
	}

	let { pins, pinsExpanded, currentDocId, isPinned, onToggleExpanded, onTogglePin }: Props =
		$props();
</script>

{#snippet iconMapPin(size: number)}
	<svg
		width={size}
		height={size}
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		stroke-width="2"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
	>
		<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
		<circle cx="12" cy="10" r="3" />
	</svg>
{/snippet}

<div class="section-accordion">
	<button
		class="section-toggle"
		onclick={onToggleExpanded}
		aria-expanded={pinsExpanded}
		aria-controls="pins-list"
	>
		<span class="section-arrow" class:expanded={pinsExpanded} aria-hidden="true">
			<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
				<path d="M8 5l8 7-8 7z" />
			</svg>
		</span>
		<span class="section-label">
			<span class="section-pin-icon" aria-hidden="true">{@render iconMapPin(12)}</span>
			{m.sidebar_pinned()}
		</span>
		<span class="section-count">{pins.length}</span>
	</button>
	{#if pinsExpanded}
		<ul id="pins-list" class="section-doc-list" role="list">
			{#each pins as pin (pin.pinId)}
				<li>
					<a
						href="/doc/{pin.id}"
						class="doc-link"
						class:active={currentDocId === pin.id}
						aria-current={currentDocId === pin.id ? 'page' : undefined}
					>
						<span class="doc-icon" aria-hidden="true">
							{pin.emoji ?? '📄'}
						</span>
						<span class="doc-title">{pin.title || m.sidebar_untitled()}</span>
						<button
							class="doc-action pin-btn pin-btn--active"
							onclick={(e) => onTogglePin(pin.id, e)}
							title={m.sidebar_unpin_title()}
							aria-label={m.sidebar_unpin_label()}
							type="button"
						>
							{@render iconMapPin(11)}
						</button>
					</a>
				</li>
			{/each}
		</ul>
	{/if}
</div>

<style>
	.section-accordion {
		margin: var(--space-2) 4px 0;
		padding-top: var(--space-1);
		border-top: 1px solid var(--color-border, #e5e7eb);
		padding-bottom: var(--space-1);
		margin-bottom: var(--space-1);
	}

	.section-accordion:first-child {
		margin-top: 0;
		padding-top: 0;
		border-top: none;
	}

	.section-toggle {
		display: flex;
		align-items: center;
		gap: 6px;
		width: 100%;
		height: 28px;
		padding: 0 6px;
		border: none;
		background: transparent;
		font-size: 12px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--color-text-tertiary, #718096);
		border-radius: 6px;
		cursor: pointer;
		text-align: left;
		transition:
			background var(--transition-fast, 100ms ease),
			color var(--transition-fast);
	}

	.section-toggle:hover {
		background: var(--color-sidebar-item-hover);
		color: var(--color-text-secondary);
	}

	.section-arrow {
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 14px;
		height: 14px;
		color: var(--color-text-tertiary);
		transition: transform 0.15s ease;
	}

	.section-arrow.expanded {
		transform: rotate(90deg);
	}

	.section-label {
		flex: 1;
		display: flex;
		align-items: center;
		gap: 5px;
	}

	.section-pin-icon {
		display: inline-flex;
		color: var(--color-accent);
	}

	.section-count {
		font-size: 11px;
		font-weight: 400;
		text-transform: none;
		letter-spacing: 0;
		background: var(--color-bg-tertiary, #f0f1f3);
		padding: 1px 5px;
		border-radius: 9999px;
		color: var(--color-text-tertiary);
	}

	.section-doc-list {
		list-style: none;
		margin: 2px 0 0;
		padding: 0;
	}

	.section-doc-list .doc-link {
		padding-left: 20px;
	}

	.doc-link {
		flex: 1;
		display: flex;
		align-items: center;
		gap: 6px;
		height: 32px;
		padding: 0 4px 0 24px;
		text-decoration: none;
		color: var(--color-sidebar-text);
		border-radius: 6px;
		min-width: 0;
		transition: color 0.1s;
	}

	.doc-link:hover {
		color: var(--color-text);
	}

	.doc-link.active {
		background: var(--color-accent-subtle);
		color: var(--color-accent);
	}

	.doc-icon {
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 14px;
		height: 14px;
		font-size: 13px;
		line-height: 1;
	}

	.doc-title {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.pin-btn--active {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 22px;
		height: 22px;
		border: none;
		border-radius: 4px;
		background: transparent;
		cursor: pointer;
		padding: 0;
		flex-shrink: 0;
		opacity: 0.6;
		transition: opacity 0.1s;
		color: var(--color-accent);
	}

	.pin-btn--active:hover {
		opacity: 1;
		color: var(--color-danger, #ef4444);
		background: transparent;
	}
</style>
