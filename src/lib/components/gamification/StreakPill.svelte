<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { toast } from '#lib/stores/toast.svelte.ts';
	import { xpToLevel } from '#lib/shared/gamification-levels.ts';

	interface Props {
		xp: number;
		streak: number;
	}

	let { xp, streak }: Props = $props();

	const level = $derived(xpToLevel(xp));
	// Streak drives the daily-return habit, so it leads when present.
	const label = $derived(
		streak > 0 ? m.nav_streak_title({ count: String(streak) }) : m.ui_xp_level_aria({ level })
	);

	// This pill is the single persistent gamification chrome (replacing the old
	// sidebar XpBar), so the level-up toast lives here — fired exactly once when
	// the level increases.
	let _prevLevel: number | undefined;
	$effect(() => {
		if (_prevLevel === undefined) {
			_prevLevel = level;
			return;
		}
		if (level > _prevLevel) {
			toast.success(m.gamification_level_up({ level: String(level) }), 5000);
		}
		_prevLevel = level;
	});
</script>

<a class="streak-pill" href="/leaderboard" aria-label={label} title={label}>
	{#if streak > 0}
		<span class="flame" aria-hidden="true">🔥 {streak}</span>
	{/if}
	<span class="lvl">{m.ui_xp_level_badge({ level })}</span>
	<span class="xp">{xp.toLocaleString()} XP</span>
</a>

<style>
	.streak-pill {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		/* WCAG 2.5.5: ≥44px tap target via min-height + padding. */
		min-height: var(--touch-target);
		padding-inline: var(--space-2);
		border-radius: var(--radius-full, 999px);
		text-decoration: none;
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
		font-weight: 600;
		line-height: 1;
		white-space: nowrap;
		transition: background var(--transition-fast);
	}

	.streak-pill:hover {
		background: var(--color-bg-overlay);
	}

	.streak-pill:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	.flame {
		color: var(--color-text);
	}

	/* Three figures in a row read as one number without a divider between them. */
	.streak-pill > span + span {
		padding-inline-start: var(--space-2);
		border-inline-start: 1px solid var(--color-border);
	}

	.lvl {
		color: var(--color-accent);
		font-weight: 700;
	}

	.xp {
		color: var(--color-text-tertiary);
		font-weight: 600;
		font-variant-numeric: tabular-nums;
	}

	/* Tight viewports (≈375px): drop the level + XP so the topbar never overflows;
	   keep only the streak flame (full breakdown is one tap away on
	   /leaderboard). If there is no streak yet, fall back to the level so the
	   pill is never empty. */
	@media (max-width: 480px) {
		.lvl,
		.xp {
			display: none;
		}
		.streak-pill:not(:has(.flame)) .lvl {
			display: inline;
		}
	}
</style>
