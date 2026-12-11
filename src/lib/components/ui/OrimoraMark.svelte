<script lang="ts">
	/**
	 * The Orimora mark: five leaves inside a circle, in one colour. It takes the
	 * text colour of its surroundings, so it follows light and dark mode without
	 * a variant of its own. Decorative by default; pass `label` where the mark
	 * stands alone without the name next to it.
	 */
	let { size = 24, label }: { size?: number; label?: string } = $props();
</script>

<svg
	width={size}
	height={size}
	viewBox="2 2 60 60"
	fill="currentColor"
	role={label ? 'img' : undefined}
	aria-label={label}
	aria-hidden={label ? undefined : 'true'}
>
	<path
		d="M29.915 4.06A17.305 17.305 0 0 1 31.237 23.33A7 7 0 0 1 26.986 26.592A17.305 17.305 0 0 0 15.384 36.916A12.25 12.25 0 0 1 6.856 44.303A28 28 0 0 1 29.915 4.06Z"
	></path>
	<path
		d="M30.802 28.093A14 14 0 0 0 36.22 43.451A14 14 0 0 1 41.797 58.214A28 28 0 0 1 24.227 58.883A17.305 17.305 0 0 0 27.535 43.462A17.305 17.305 0 0 1 30.802 28.093Z"
	></path>
	<path
		d="M29.522 27.316A18.667 18.667 0 0 0 24.015 43.331A17.305 17.305 0 0 1 19.84 57.205A28 28 0 0 1 7.975 46.363A12.25 12.25 0 0 0 17.051 39.045A21 21 0 0 1 29.522 27.316Z"
	></path>
	<path
		d="M33.382 4.017A28 28 0 0 1 58.82 40.028A14 14 0 0 0 46.517 32.708A10.5 10.5 0 0 1 36.409 19.365A17.305 17.305 0 0 0 33.382 4.017Z"
	></path>
	<path
		d="M33.03 25.965A14 14 0 0 0 46.517 36.209A12.25 12.25 0 0 1 57.62 43.283A28 28 0 0 1 47.534 55.279A17.305 17.305 0 0 0 40.916 42.509A28 28 0 0 1 33.923 34.458A10.5 10.5 0 0 1 33.03 25.965Z"
	></path>
</svg>
