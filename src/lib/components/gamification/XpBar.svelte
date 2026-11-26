<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { LEVEL_THRESHOLDS, xpToLevel } from '#lib/shared/gamification-levels.ts';

	// Pure display: renders level + XP progress. The level-up toast lives in the
	// persistent StreakPill (topbar), so this bar can be mounted anywhere
	// (leaderboard, …) without duplicating side-effects.
	interface Props {
		xp: number;
	}

	let { xp }: Props = $props();

	const MAX_LEVEL = LEVEL_THRESHOLDS.length;
	const level = $derived(xpToLevel(xp));

	const currentLevelXp = $derived(LEVEL_THRESHOLDS[level - 1] ?? 0);
	const nextLevelXp = $derived(LEVEL_THRESHOLDS[level] ?? LEVEL_THRESHOLDS[MAX_LEVEL - 1] ?? 0);
	const progress = $derived(
		level >= MAX_LEVEL || nextLevelXp <= currentLevelXp
			? 100
			: Math.min(
					100,
					Math.round(((xp - currentLevelXp) / (nextLevelXp - currentLevelXp)) * 100)
				)
	);
</script>

<div class="xp-bar" title={m.ui_xp_title({ xp, level })}>
	<div class="xp-meta">
		<span class="level-badge" aria-label={m.ui_xp_level_aria({ level })}>
			{m.ui_xp_level_badge({ level })}
		</span>
		<span class="xp-text" aria-label={m.ui_xp_value_aria({ xp })}>
			{xp.toLocaleString()} XP
		</span>
	</div>
	<div
		class="xp-track"
		role="progressbar"
		aria-valuenow={progress}
		aria-valuemin={0}
		aria-valuemax={100}
		aria-label={m.ui_xp_progress_aria()}
	>
		<div class="xp-fill" style="width: {progress}%"></div>
	</div>
</div>

<style>
	.xp-bar {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 6px 12px;
		cursor: default;
	}

	.xp-meta {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.level-badge {
		font-size: 10px;
		font-weight: 700;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		/* Theme tokens, not hardcoded blue — follows the active palette (incl.
		   the Orimora terracotta) and dark mode. */
		color: var(--color-accent);
		background: color-mix(in srgb, var(--color-accent) 12%, transparent);
		padding: 1px 5px;
		border-radius: 99px;
		line-height: 1.5;
	}

	.xp-text {
		font-size: 10px;
		color: var(--color-text-tertiary);
	}

	.xp-track {
		height: 4px;
		background: var(--color-bg-secondary);
		border-radius: 99px;
		overflow: hidden;
	}

	.xp-fill {
		height: 100%;
		background: linear-gradient(
			90deg,
			var(--color-accent),
			color-mix(in srgb, var(--color-accent) 60%, white)
		);
		border-radius: 99px;
		transition: width 0.6s cubic-bezier(0.22, 1, 0.36, 1);
	}
</style>
