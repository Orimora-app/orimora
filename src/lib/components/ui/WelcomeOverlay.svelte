<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { apiPost } from '#lib/utils/api.ts';

	interface Props {
		/** Render gate — false renders nothing (lets the parent stay a one-liner). */
		show: boolean;
		teamName: string;
	}

	let { show, teamName }: Props = $props();
	let visible = $state(true);
	let dialogEl = $state<HTMLDivElement | null>(null);

	// Move focus into the dialog once it renders (no autofocus attribute — a11y).
	$effect(() => {
		if (show && visible) dialogEl?.focus();
	});

	function dismiss() {
		visible = false;
		// Fire-and-forget: the overlay is gone either way; if the write fails the
		// user sees it once more on the next visit, which is harmless.
		void apiPost('/api/users.preferences', { showWelcome: false }).catch(() => {});
	}

	function onKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') dismiss();
	}
</script>

{#if show && visible}
	<div class="backdrop" onclick={dismiss} role="presentation">
		<div
			class="dialog"
			role="dialog"
			aria-modal="true"
			aria-labelledby="welcome-title"
			tabindex="-1"
			bind:this={dialogEl}
			onclick={(e) => e.stopPropagation()}
			onkeydown={onKeydown}
		>
			<h1 id="welcome-title">{m.welcome_title({ teamName })}</h1>
			<p class="subtitle">{m.welcome_subtitle()}</p>

			<div class="cards">
				<section class="card">
					<h2>{m.welcome_card_login_title()}</h2>
					<p>{m.welcome_card_login_body()}</p>
				</section>
				<section class="card">
					<h2>{m.welcome_card_collab_title()}</h2>
					<p>{m.welcome_card_collab_body()}</p>
				</section>
				<section class="card">
					<h2>{m.welcome_card_start_title()}</h2>
					<p>{m.welcome_card_start_body()}</p>
				</section>
			</div>

			<button type="button" class="cta" onclick={dismiss}>{m.welcome_cta()}</button>
		</div>
	</div>
{/if}

<style>
	.backdrop {
		position: fixed;
		inset: 0;
		z-index: 1000;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: var(--space-4, 16px);
		background: color-mix(in srgb, var(--color-bg, #0f172a) 55%, transparent);
		backdrop-filter: blur(2px);
	}

	.dialog {
		width: 100%;
		max-width: 520px;
		max-height: 90dvh;
		overflow-y: auto;
		background: var(--color-surface, #fff);
		color: var(--color-text, #1a202c);
		border: 1px solid var(--color-border, #e2e8f0);
		border-radius: var(--radius-lg, 12px);
		box-shadow: var(--shadow-lg, 0 20px 50px rgb(0 0 0 / 0.25));
		padding: clamp(20px, 4vw, 32px);
	}

	.dialog:focus-visible {
		outline: 2px solid var(--color-accent, #6366f1);
		outline-offset: 2px;
	}

	h1 {
		margin: 0 0 4px;
		font-size: clamp(1.25rem, 3vw, 1.5rem);
		font-weight: 650;
	}

	.subtitle {
		margin: 0 0 20px;
		color: var(--color-text-secondary, #64748b);
	}

	.cards {
		display: grid;
		gap: 12px;
	}

	.card {
		border: 1px solid var(--color-border, #e2e8f0);
		border-radius: var(--radius-md, 8px);
		padding: 14px 16px;
		background: var(--color-bg-secondary, #f8fafc);
	}

	.card h2 {
		margin: 0 0 4px;
		font-size: 0.95rem;
		font-weight: 600;
	}

	.card p {
		margin: 0;
		font-size: 0.9rem;
		line-height: 1.55;
		color: var(--color-text-secondary, #475569);
	}

	.cta {
		display: block;
		width: 100%;
		margin-top: 20px;
		min-height: var(--touch-target);
		border: none;
		border-radius: var(--radius-md, 8px);
		background: var(--color-accent, #6366f1);
		color: var(--color-on-accent, #fff);
		font-size: 0.95rem;
		font-weight: 600;
		cursor: pointer;
	}

	.cta:hover {
		filter: brightness(1.05);
	}

	.cta:focus-visible {
		outline: 2px solid var(--color-accent, #6366f1);
		outline-offset: 2px;
	}
</style>
