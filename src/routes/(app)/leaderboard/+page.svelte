<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import XpBar from '#lib/components/gamification/XpBar.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const badgesByCategory = $derived(() => {
		const map = new Map<string, typeof data.badgeProgress>();
		for (const b of data.badgeProgress) {
			const list = map.get(b.category) ?? [];
			list.push(b);
			map.set(b.category, list);
		}
		return map;
	});

	function getCategoryLabel(category: string): string {
		const labels: Record<string, () => string> = {
			writing: m.leaderboard_cat_writing,
			exploration: m.leaderboard_cat_exploration,
			milestone: m.leaderboard_cat_milestone,
			streak: m.leaderboard_cat_streak,
			social: m.leaderboard_cat_social,
			kaizen: m.leaderboard_cat_kaizen,
		};
		return labels[category]?.() ?? category;
	}

	function progressPercent(current: number, threshold: number): number {
		if (threshold <= 0) return 100;
		return Math.min(100, Math.round((current / threshold) * 100));
	}

	function formatCondition(badge: (typeof data.badgeProgress)[number]): string {
		if (badge.conditionType === 'count')
			return m.leaderboard_condition_count({
				current: String(badge.current),
				threshold: String(badge.threshold),
			});
		if (badge.conditionType === 'total_points')
			return m.leaderboard_condition_xp({
				current: badge.current.toLocaleString(),
				threshold: badge.threshold.toLocaleString(),
			});
		if (badge.conditionType === 'streak')
			return m.leaderboard_condition_streak({
				current: String(badge.current),
				threshold: String(badge.threshold),
			});
		return '';
	}
</script>

<svelte:head>
	<title>{m.leaderboard_title()}</title>
</svelte:head>

<div class="leaderboard-page">
	<header class="page-header">
		<h1>{m.leaderboard_heading()}</h1>
		<p class="subtitle">{m.leaderboard_subtitle()}</p>
	</header>

	<!-- My XP + Streak -->
	<section class="my-stats" aria-label={m.leaderboard_stats_aria()}>
		<div class="stats-row">
			<div class="my-xp-card">
				<h2 class="section-title caps">{m.leaderboard_your_progress()}</h2>
				<XpBar xp={data.myXp} />
			</div>
			{#if data.streak > 0}
				<div class="streak-card">
					<span class="streak-fire" aria-hidden="true">🔥</span>
					<span class="streak-count">{data.streak}</span>
					<span class="streak-label">{m.leaderboard_streak_label()}</span>
				</div>
			{/if}
		</div>
	</section>

	<!-- Leaderboard table -->
	<section aria-labelledby="board-heading">
		<h2 id="board-heading" class="section-title caps">{m.leaderboard_rankings()}</h2>
		{#if data.board.length === 0}
			<p class="empty-hint">{m.leaderboard_empty()}</p>
		{:else}
			<ol class="board-list" role="list">
				{#each data.board as entry, i (entry.userId)}
					<li class="board-row" class:podium={i < 3}>
						<span class="rank" aria-label={m.leaderboard_rank({ rank: String(i + 1) })}>
							{#if i === 0}🥇{:else if i === 1}🥈{:else if i === 2}🥉{:else}{i +
									1}{/if}
						</span>
						<span class="user-name">{entry.name || m.nav_unnamed_user()}</span>
						<span class="user-xp">
							{Number(entry.totalXp ?? 0).toLocaleString()} XP
						</span>
					</li>
				{/each}
			</ol>
		{/if}
	</section>

	<!-- Badge showcase with progress -->
	<section aria-labelledby="badges-heading">
		<h2 id="badges-heading" class="section-title caps">{m.leaderboard_badges_heading()}</h2>
		<p class="badges-earned-count">
			{m.leaderboard_badges_earned({
				earned: String(data.badgeProgress.filter((b) => b.earned).length),
				total: String(data.badgeProgress.length),
			})}
		</p>

		{#each badgesByCategory() as [category, badges] (category)}
			<div class="badge-category">
				<h3 class="category-label">{getCategoryLabel(category)}</h3>
				<div class="badge-grid">
					{#each badges as badge (badge.badgeId)}
						<div
							class="badge-card"
							class:earned={badge.earned}
							title={badge.earned
								? m.leaderboard_badge_earned_title({ name: badge.name })
								: m.leaderboard_badge_locked_title({
										description: badge.description,
										condition: formatCondition(badge),
									})}
						>
							<span
								class="badge-emoji"
								class:locked={!badge.earned}
								aria-hidden="true"
							>
								{badge.emoji}
							</span>
							<span class="badge-name">{badge.name}</span>
							{#if badge.earned}
								{#if badge.conditionType !== 'manual'}
									<span class="badge-check" aria-hidden="true">✓</span>
								{/if}
							{:else if badge.conditionType !== 'manual'}
								<div class="progress-bar-wrap">
									<div
										class="progress-bar-fill"
										style="width: {progressPercent(
											badge.current,
											badge.threshold
										)}%"
									></div>
								</div>
								<span class="progress-text">{formatCondition(badge)}</span>
							{:else}
								<span class="badge-hint">{badge.description}</span>
							{/if}
						</div>
					{/each}
				</div>
			</div>
		{/each}
	</section>
</div>

<style>
	.leaderboard-page {
		padding: var(--space-10) var(--space-8);
		max-width: 760px;
		display: flex;
		flex-direction: column;
		gap: var(--space-10);
	}

	.page-header h1 {
		font-size: var(--text-3xl);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		margin-bottom: var(--space-2);
	}

	.subtitle {
		color: var(--color-text-secondary);
		font-size: var(--text-base);
	}

	.section-title {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-semibold);
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--color-text-tertiary);
		margin: 0 0 var(--space-3);
	}

	/* ── Stats row ── */
	.stats-row {
		display: flex;
		align-items: stretch;
		gap: var(--space-4);
		flex-wrap: wrap;
	}

	.my-xp-card {
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		padding: var(--space-4) var(--space-2);
		min-width: 240px;
		flex: 1;
	}

	.streak-card {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 2px;
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		padding: var(--space-4) var(--space-6);
		min-width: 100px;
	}

	.streak-fire {
		font-size: 24px;
		line-height: 1;
	}

	.streak-count {
		font-size: 1.75rem;
		font-weight: 800;
		color: var(--color-text);
		line-height: 1;
	}

	.streak-label {
		font-size: 10px;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--color-text-tertiary);
		font-weight: 600;
	}

	/* ── Board ── */
	.board-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.board-row {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-3) var(--space-4);
		border-radius: var(--radius-lg);
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		transition: background var(--transition-fast);

		&.podium {
			background: linear-gradient(90deg, rgba(59, 130, 246, 0.04), transparent);
			border-color: rgba(59, 130, 246, 0.2);
		}
	}

	.rank {
		width: 32px;
		font-size: 18px;
		text-align: center;
		flex-shrink: 0;
	}

	.user-name {
		flex: 1;
		font-size: var(--text-sm);
		font-weight: 500;
		color: var(--color-text);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.user-xp {
		font-size: var(--text-sm);
		font-weight: 600;
		color: var(--color-accent);
		flex-shrink: 0;
	}

	.empty-hint {
		color: var(--color-text-tertiary);
		font-size: var(--text-sm);
		padding: var(--space-4) 0;
	}

	/* ── Badges ── */
	.badges-earned-count {
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		margin-bottom: var(--space-6);

		strong {
			color: var(--color-text);
		}
	}

	.badge-category {
		margin-bottom: var(--space-6);
	}

	.category-label {
		font-size: 12px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--color-text-tertiary);
		margin-bottom: var(--space-3);
	}

	.badge-grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
		gap: var(--space-3);
	}

	.badge-card {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 4px;
		padding: var(--space-3) var(--space-2);
		border-radius: var(--radius-lg);
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		text-align: center;
		transition:
			border-color var(--transition-fast),
			box-shadow var(--transition-fast);

		&.earned {
			border-color: rgba(59, 130, 246, 0.35);
			box-shadow: 0 0 0 1px rgba(59, 130, 246, 0.15);
		}
	}

	.badge-emoji {
		font-size: 26px;
		line-height: 1;
		transition: filter var(--transition-fast);

		&.locked {
			filter: grayscale(1) opacity(0.35);
		}
	}

	.badge-name {
		font-size: 12px;
		font-weight: 500;
		color: var(--color-text);
	}

	.badge-check {
		font-size: 11px;
		font-weight: 700;
		color: var(--color-accent);
		background: rgba(59, 130, 246, 0.1);
		width: 18px;
		height: 18px;
		border-radius: 50%;
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.badge-hint {
		font-size: 10px;
		color: var(--color-text-tertiary);
		line-height: 1.3;
		margin-top: 2px;
	}

	/* ── Progress bar ── */
	.progress-bar-wrap {
		width: 100%;
		height: 4px;
		background: var(--color-bg-secondary, #f3f4f6);
		border-radius: 99px;
		overflow: hidden;
		margin-top: 2px;
	}

	.progress-bar-fill {
		height: 100%;
		background: linear-gradient(90deg, var(--color-accent, #3b82f6), #60a5fa);
		border-radius: 99px;
		transition: width 0.4s ease;
		min-width: 2px;
	}

	.progress-text {
		font-size: 10px;
		color: var(--color-text-tertiary);
		font-variant-numeric: tabular-nums;
	}
</style>
