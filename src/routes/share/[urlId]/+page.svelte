<script lang="ts">
	import Editor from '#lib/components/editor/Editor.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<div class="shared-doc">
	<header class="shared-doc__header">
		<h1 class="shared-doc__title">
			{#if data.document.emoji}
				<span class="shared-doc__emoji">{data.document.emoji}</span>
			{/if}
			{data.document.title ?? 'Untitled'}
		</h1>
	</header>

	<div class="shared-doc__content">
		<Editor content={data.document.content as object | null} editable={false} />
	</div>
</div>

<style>
	.shared-doc {
		max-width: var(--content-max-width, 616px);
		margin: 0 auto;
		padding: 40px 24px;
		min-height: 100dvh;
	}

	.shared-doc__header {
		margin-bottom: 24px;
	}

	.shared-doc__title {
		font-size: 2.2rem;
		font-weight: 700;
		line-height: 1.2;
		margin: 0;
		color: var(--text-primary, #1a1a1a);
	}

	.shared-doc__emoji {
		margin-right: 8px;
	}

	.shared-doc__content {
		min-height: 400px;
	}

	@media (max-width: 767px) {
		.shared-doc {
			padding: 24px 16px;
		}

		.shared-doc__title {
			font-size: 1.6rem;
		}
	}
</style>
