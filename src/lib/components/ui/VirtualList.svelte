<script lang="ts" generics="T">
	import type { Snippet } from 'svelte';

	interface Props<T> {
		/** Full list of items to render */
		items: T[];
		/** Height of each row in pixels (fixed, required for virtual scroll math) */
		itemHeight: number;
		/** Height of the scrollable container (px or CSS string like "100%") */
		height?: number | string;
		/** Number of extra items rendered above and below the viewport (buffer) */
		overscan?: number;
		/** Snippet to render one row */
		renderItem: Snippet<[item: T, index: number]>;
		/** Optional snippet for empty state */
		empty?: Snippet;
	}

	let { items, itemHeight, height = 400, overscan = 5, renderItem, empty }: Props<T> = $props();

	let scrollTop = $state(0);
	let containerEl = $state<HTMLElement | null>(null);

	const containerHeight = $derived(typeof height === 'number' ? height : undefined);
	const totalHeight = $derived(items.length * itemHeight);

	const startIndex = $derived(Math.max(0, Math.floor(scrollTop / itemHeight) - overscan));
	const endIndex = $derived(
		Math.min(
			items.length - 1,
			Math.ceil((scrollTop + (containerHeight ?? 600)) / itemHeight) + overscan
		)
	);

	const visibleItems = $derived(
		items.slice(startIndex, endIndex + 1).map((item, i) => ({
			item,
			index: startIndex + i,
		}))
	);

	const offsetY = $derived(startIndex * itemHeight);

	function onScroll(e: Event) {
		scrollTop = (e.currentTarget as HTMLElement).scrollTop;
	}
</script>

<div
	class="virtual-list"
	style:height={typeof height === 'number' ? `${height}px` : height}
	onscroll={onScroll}
	bind:this={containerEl}
	role="list"
>
	{#if items.length === 0 && empty}
		{@render empty()}
	{:else}
		<div class="virtual-list__spacer" style:height="{totalHeight}px">
			<div style:transform="translateY({offsetY}px)">
				{#each visibleItems as { item, index } (index)}
					{@render renderItem(item, index)}
				{/each}
			</div>
		</div>
	{/if}
</div>

<style>
	.virtual-list {
		overflow-y: auto;
		overflow-x: hidden;
		position: relative;
		will-change: transform;
		-webkit-overflow-scrolling: touch;
	}

	.virtual-list__spacer {
		position: relative;
	}
</style>
