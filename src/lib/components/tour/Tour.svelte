<script lang="ts">
	import { tick } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import { m } from '$lib/paraglide/messages.js';
	import { tour } from '$lib/stores/tour.svelte';
	import { apiPost } from '$lib/utils/api';
	import { TOUR_STEPS } from './tour-steps';
	import { placeTourCard, visibleBox, type Box, type TourPlacement } from './tour-placement';

	const SPOTLIGHT_PADDING = 6;

	let index = $state(0);
	let spotlight = $state<Box | null>(null);
	let placement = $state<TourPlacement>({ mode: 'centered' });
	let cardEl = $state<HTMLDivElement | null>(null);
	let returnFocus: HTMLElement | null = null;

	const step = $derived(TOUR_STEPS[index] ?? TOUR_STEPS[0]);
	const isLast = $derived(index === TOUR_STEPS.length - 1);

	function measure() {
		if (!cardEl || !step) return;
		const viewport = { width: window.innerWidth, height: window.innerHeight };
		const target = step.anchor
			? document.querySelector<HTMLElement>(`[data-tour="${step.anchor}"]`)
			: null;
		const rect = target?.getBoundingClientRect();
		spotlight = rect ? visibleBox(rect, viewport) : null;
		placement = placeTourCard(spotlight, viewport, {
			width: cardEl.offsetWidth,
			height: cardEl.offsetHeight,
		});
	}

	async function show(next: number) {
		index = next;
		const anchor = TOUR_STEPS[next]?.anchor;
		if (anchor) {
			document
				.querySelector(`[data-tour="${anchor}"]`)
				?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
		}
		await tick();
		measure();
		cardEl?.querySelector<HTMLElement>('[data-tour-primary]')?.focus();
	}

	function close() {
		tour.stop();
		returnFocus?.focus();
		returnFocus = null;
		// Fire-and-forget: if the write fails the setup step stays open, which
		// only means the tour is offered again.
		void apiPost('/api/users.preferences', { tourSeen: true })
			.then(() => invalidateAll())
			.catch(() => {});
	}

	function next() {
		if (isLast) close();
		else void show(index + 1);
	}

	function back() {
		if (index > 0) void show(index - 1);
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			close();
		} else if (e.key === 'ArrowRight') {
			next();
		} else if (e.key === 'ArrowLeft') {
			back();
		} else if (e.key === 'Tab' && cardEl) {
			// Keep focus inside the card while the tour is open.
			const focusable = [...cardEl.querySelectorAll<HTMLElement>('button')];
			const first = focusable[0];
			const last = focusable[focusable.length - 1];
			if (e.shiftKey && document.activeElement === first) {
				e.preventDefault();
				last?.focus();
			} else if (!e.shiftKey && document.activeElement === last) {
				e.preventDefault();
				first?.focus();
			}
		}
	}

	$effect(() => {
		if (!tour.active) return;
		returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		void show(0);
		window.addEventListener('resize', measure);
		window.addEventListener('scroll', measure, true);
		return () => {
			window.removeEventListener('resize', measure);
			window.removeEventListener('scroll', measure, true);
		};
	});
</script>

{#if tour.active && step}
	<div class="tour" onkeydown={handleKeydown} role="presentation">
		{#if spotlight}
			<div
				class="spotlight"
				style:top="{spotlight.top - SPOTLIGHT_PADDING}px"
				style:left="{spotlight.left - SPOTLIGHT_PADDING}px"
				style:width="{spotlight.width + SPOTLIGHT_PADDING * 2}px"
				style:height="{spotlight.height + SPOTLIGHT_PADDING * 2}px"
			></div>
		{:else}
			<div class="backdrop"></div>
		{/if}

		<div
			bind:this={cardEl}
			class={['card', `card--${placement.mode}`]}
			style:top={placement.mode === 'anchored' ? `${placement.top}px` : null}
			style:left={placement.mode === 'anchored' ? `${placement.left}px` : null}
			role="dialog"
			aria-modal="true"
			aria-labelledby="tour-title"
			aria-describedby="tour-body"
		>
			<p class="progress">
				{m.tour_progress({ current: String(index + 1), total: String(TOUR_STEPS.length) })}
			</p>
			<h2 id="tour-title">{step.title()}</h2>
			<p id="tour-body" class="body">{step.body()}</p>
			<div class="actions">
				<button type="button" class="ghost" onclick={close}>{m.tour_skip()}</button>
				<span class="spacer"></span>
				{#if index > 0}
					<button type="button" class="secondary" onclick={back}>{m.tour_back()}</button>
				{/if}
				<button type="button" class="primary" data-tour-primary onclick={next}>
					{isLast ? m.tour_done() : m.tour_next()}
				</button>
			</div>
		</div>
	</div>
{/if}

<style>
	.tour {
		position: fixed;
		inset: 0;
		z-index: var(--z-modal);
	}

	.backdrop {
		position: absolute;
		inset: 0;
		background: rgb(0 0 0 / 0.5);
	}

	/* The dimming is the spotlight's own shadow, so the anchor stays lit. */
	.spotlight {
		position: absolute;
		border-radius: var(--radius-md);
		box-shadow: 0 0 0 9999px rgb(0 0 0 / 0.5);
		transition:
			top var(--transition-base),
			left var(--transition-base),
			width var(--transition-base),
			height var(--transition-base);
	}

	.card {
		position: absolute;
		width: min(360px, calc(100vw - 24px));
		padding: var(--space-5);
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-lg);
		box-shadow: var(--shadow-lg);
	}

	.card--centered {
		top: 50%;
		left: 50%;
		transform: translate(-50%, -50%);
	}

	.card--docked {
		left: 12px;
		right: 12px;
		bottom: calc(12px + env(safe-area-inset-bottom, 0px));
		width: auto;
	}

	.progress {
		margin: 0 0 var(--space-1);
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
	}

	h2 {
		margin: 0;
		font-size: var(--text-lg);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}

	.body {
		margin: var(--space-2) 0 var(--space-4);
		font-size: var(--text-sm);
		line-height: 1.5;
		color: var(--color-text-secondary);
	}

	.actions {
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}

	.spacer {
		flex: 1;
	}

	.actions button {
		min-height: 44px;
		padding: 0 var(--space-4);
		border-radius: var(--radius-md);
		font: inherit;
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		cursor: pointer;
	}

	.primary {
		border: none;
		background: var(--color-accent);
		color: var(--color-text-inverse);
	}

	.primary:hover {
		background: var(--color-accent-hover);
	}

	.secondary {
		border: 1px solid var(--color-border);
		background: transparent;
		color: var(--color-text);
	}

	.ghost {
		margin-inline-start: calc(var(--space-4) * -1);
		border: none;
		background: transparent;
		color: var(--color-text-secondary);
	}

	.secondary:hover,
	.ghost:hover {
		background: var(--color-bg-secondary);
		color: var(--color-text);
	}

	@media (prefers-reduced-motion: reduce) {
		.spotlight {
			transition: none;
		}
	}
</style>
