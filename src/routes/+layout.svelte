<script lang="ts">
	import '../app.css';
	import Toasts from '$lib/components/ui/Toasts.svelte';
	import type { Snippet } from 'svelte';

	interface Props {
		children: Snippet;
	}

	let { children }: Props = $props();
</script>

{@render children()}
<Toasts />
