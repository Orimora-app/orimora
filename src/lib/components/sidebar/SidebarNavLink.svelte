<script lang="ts">
	/**
	 * One entry of the app's main navigation (above and below the document
	 * tree). Marks itself as the current page and reports a click, so the
	 * mobile drawer can close.
	 */
	import { page } from '$app/state';

	interface Props {
		href: string;
		label: string;
		icon: 'home' | 'maintenance' | 'trash';
		onnavigate?: () => void;
	}

	let { href, label, icon, onnavigate }: Props = $props();
</script>

<a
	{href}
	class="nav-item"
	aria-current={page.url.pathname === href ? 'page' : undefined}
	onclick={onnavigate}
>
	<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
		{#if icon === 'home'}
			<path
				d="M2 6.5L8 2l6 4.5V14H10v-3H6v3H2V6.5z"
				stroke="currentColor"
				stroke-width="1.25"
				stroke-linejoin="round"
			></path>
		{:else if icon === 'maintenance'}
			<circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.25"></circle>
			<polyline
				points="8 4.5 8 8 10.5 9.5"
				stroke="currentColor"
				stroke-width="1.25"
				stroke-linecap="round"
				stroke-linejoin="round"
			></polyline>
		{:else}
			<polyline
				points="2 4 3.5 4 14 4"
				stroke="currentColor"
				stroke-width="1.25"
				stroke-linecap="round"
			></polyline>
			<path
				d="M12.5 4L11.75 13a1 1 0 0 1-1 .93H5.25a1 1 0 0 1-1-.93L3.5 4"
				stroke="currentColor"
				stroke-width="1.25"
				stroke-linecap="round"
				stroke-linejoin="round"
			></path>
			<path
				d="M6 4V2.5a.5.5 0 0 1 .5-.5h3a.5.5 0 0 1 .5.5V4"
				stroke="currentColor"
				stroke-width="1.25"
			></path>
		{/if}
	</svg>
	{label}
</a>

<style>
	.nav-item {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3);
		min-height: var(--touch-target);
		border-radius: var(--radius-md);
		font-size: var(--text-sm);
		color: var(--color-sidebar-text);
		text-decoration: none;
		transition:
			background var(--transition-fast),
			color var(--transition-fast);
		white-space: nowrap;

		&:hover {
			background: var(--color-sidebar-item-hover);
			text-decoration: none;
		}

		&[aria-current='page'] {
			background: var(--color-sidebar-item-active);
			font-weight: var(--font-weight-medium);
		}
	}
</style>
