<script lang="ts">
	import { enhance } from '$app/forms';
	import * as m from '#lib/paraglide/messages.js';
	import type { PageData, ActionData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	let awardFormUserId = $state<string | null>(null);

	// ── Points expiry state ─────────────────────────────────────────────────
	let expiryEnabled = $state<boolean>(data.pointsExpiryDays != null);
	let expiryDays = $state<number>(data.pointsExpiryDays ?? 365);

	$effect(() => {
		expiryEnabled = data.pointsExpiryDays != null;
		expiryDays = data.pointsExpiryDays ?? 365;
	});

	// ── Badge form state ────────────────────────────────────────────────────
	let badgeFormOpen = $state(false);
	let badgeFormId = $state('');
	let badgeFormEmoji = $state('');
	let badgeFormName = $state('');
	let badgeFormCategory = $state('general');
	let badgeFormDesc = $state('');
	let badgeFormConditionType = $state('manual');
	let badgeFormConditionEvent = $state('document_created');
	let badgeFormThreshold = $state(1);
	let badgeFormBonus = $state(0);
	let badgeFormIsEdit = $state(false);

	function openNewBadge() {
		badgeFormId = '';
		badgeFormEmoji = '';
		badgeFormName = '';
		badgeFormCategory = 'general';
		badgeFormDesc = '';
		badgeFormConditionType = 'manual';
		badgeFormConditionEvent = 'document_created';
		badgeFormThreshold = 1;
		badgeFormBonus = 0;
		badgeFormIsEdit = false;
		badgeFormOpen = true;
	}

	function openEditBadge(badge: (typeof data.badges)[number]) {
		badgeFormId = badge.id;
		badgeFormEmoji = badge.emoji;
		badgeFormName = badge.name;
		badgeFormCategory = badge.category;
		badgeFormDesc = badge.description;
		badgeFormConditionType = badge.conditionType;
		badgeFormConditionEvent = badge.conditionEvent ?? 'document_created';
		badgeFormThreshold = badge.conditionThreshold;
		badgeFormBonus = badge.bonusPoints;
		badgeFormIsEdit = true;
		badgeFormOpen = true;
	}

	function closeBadgeForm() {
		badgeFormOpen = false;
	}

	// ── Rule form state ─────────────────────────────────────────────────────
	let ruleFormOpen = $state(false);
	let ruleFormAction = $state('');
	let ruleFormPoints = $state(10);
	let ruleFormCooldown = $state(0);
	let ruleFormMaxPerDay = $state(0);
	let ruleFormDesc = $state('');
	let ruleFormIsEdit = $state(false);

	function openNewRule() {
		ruleFormAction = '';
		ruleFormPoints = 10;
		ruleFormCooldown = 0;
		ruleFormMaxPerDay = 0;
		ruleFormDesc = '';
		ruleFormIsEdit = false;
		ruleFormOpen = true;
	}

	function openEditRule(rule: (typeof data.pointRules)[number]) {
		ruleFormAction = rule.action;
		ruleFormPoints = rule.points;
		ruleFormCooldown = rule.cooldownMinutes;
		ruleFormMaxPerDay = rule.maxPerDay;
		ruleFormDesc = rule.description ?? '';
		ruleFormIsEdit = true;
		ruleFormOpen = true;
	}

	function closeRuleForm() {
		ruleFormOpen = false;
	}

	// ── Helpers ──────────────────────────────────────────────────────────────

	const EVENT_LABELS: Record<string, () => string> = {
		document_created: m.settings_admin_gami_event_document_created,
		document_published: m.settings_admin_gami_event_document_published,
		document_updated: m.settings_admin_gami_event_document_updated,
		document_archived: m.settings_admin_gami_event_document_archived,
		document_duplicated: m.settings_admin_gami_event_document_duplicated,
		document_imported: m.settings_admin_gami_event_document_imported,
		document_tagged: m.settings_admin_gami_event_document_tagged,
		document_starred: m.settings_admin_gami_event_document_starred,
		comment_created: m.settings_admin_gami_event_comment_created,
		document_updated_other: m.settings_admin_gami_event_document_updated_other,
		knowledge_maintained: m.settings_admin_gami_event_knowledge_maintained,
		required_document_completed: () => 'Required Document Completed',
	};

	function eventLabel(event: string | null): string {
		if (!event) return '';
		return EVENT_LABELS[event]?.() ?? event;
	}

	const CONDITION_HELP: Record<string, () => string> = {
		manual: m.settings_admin_gami_condition_manual_help,
		count: m.settings_admin_gami_condition_count_help,
		total_points: m.settings_admin_gami_condition_total_points_help,
		streak: m.settings_admin_gami_condition_streak_help,
	};

	function formatXp(xp: unknown): string {
		const n = Number(xp ?? 0);
		return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
	}

	function confirmReset(name: string): boolean {
		return confirm(m.settings_admin_gami_reset_confirm({ name }));
	}

	function confirmDeleteRule(action: string): boolean {
		return confirm(m.settings_admin_gami_rule_delete_confirm({ action }));
	}

	let badgePreviewText = $derived.by(() => {
		const emoji = badgeFormEmoji || '?';
		const name = badgeFormName || '…';
		let condition: string;
		if (badgeFormConditionType === 'count') {
			condition = m.settings_admin_gami_preview_condition_count({
				event: eventLabel(badgeFormConditionEvent),
				threshold: badgeFormThreshold,
			});
		} else if (badgeFormConditionType === 'total_points') {
			condition = m.settings_admin_gami_preview_condition_xp({
				threshold: badgeFormThreshold,
			});
		} else if (badgeFormConditionType === 'streak') {
			condition = m.settings_admin_gami_preview_condition_streak({
				threshold: badgeFormThreshold,
			});
		} else {
			condition = m.settings_admin_gami_preview_condition_manual();
		}
		const bonus = badgeFormBonus > 0 ? `, +${badgeFormBonus} XP` : '';
		return `${emoji} ${name} — ${condition}${bonus}`;
	});
</script>

<svelte:head>
	<title>{m.settings_admin_gami_title()}</title>
</svelte:head>

<div class="gami-page">
	<h1 class="page-title">{m.settings_admin_gami_heading()}</h1>

	<!-- ── System Toggle ── -->
	<section class="card">
		<h2 class="card-title">{m.settings_admin_gami_system_status()}</h2>
		{#if !data.gamificationEnabled}
			<div class="warning-banner">
				{m.settings_admin_gami_disabled_warning()}
			</div>
		{/if}
		<form method="POST" action="?/toggleTeamGamification" use:enhance>
			<label class="toggle" for="team-gami-toggle">
				<input type="hidden" name="enabled" value={String(data.gamificationEnabled)} />
				<input
					id="team-gami-toggle"
					type="checkbox"
					class="toggle-input"
					checked={data.gamificationEnabled}
					onchange={(e) => {
						const enabled = (e.currentTarget as HTMLInputElement).checked;
						const hiddenInput = (e.currentTarget as HTMLInputElement)
							.closest('form')
							?.querySelector('input[name="enabled"]') as HTMLInputElement | null;
						if (hiddenInput) hiddenInput.value = String(enabled);
						(e.currentTarget as HTMLInputElement).closest('form')?.requestSubmit();
					}}
				/>
				<span class="toggle-track" aria-hidden="true">
					<span class="toggle-thumb"></span>
				</span>
				<span class="toggle-text">{m.settings_admin_gami_toggle()}</span>
			</label>
		</form>
		{#if form?.adminGamificationSuccess}
			<p class="form-msg form-msg--success" role="status">
				{m.settings_admin_gami_toggle_saved()}
			</p>
		{/if}
	</section>

	<!-- ── Points expiry ── -->
	<section class="card">
		<h2 class="card-title">{m.settings_admin_gami_expiry_title()}</h2>
		<p class="section-hint">{m.settings_admin_gami_expiry_intro()}</p>
		<form method="POST" action="?/updatePointsExpiry" use:enhance class="expiry-form">
			<label class="toggle" for="expiry-toggle">
				<input
					id="expiry-toggle"
					type="checkbox"
					class="toggle-input"
					name="enabled"
					value="true"
					bind:checked={expiryEnabled}
				/>
				<span class="toggle-track" aria-hidden="true">
					<span class="toggle-thumb"></span>
				</span>
				<span class="toggle-text">{m.settings_admin_gami_expiry_toggle()}</span>
			</label>
			<div class="expiry-days-row">
				<label for="expiry-days" class="expiry-days-label">
					{m.settings_admin_gami_expiry_days_label()}
				</label>
				<input
					id="expiry-days"
					type="number"
					name="days"
					min="1"
					max="36500"
					step="1"
					class="expiry-days-input"
					bind:value={expiryDays}
					disabled={!expiryEnabled}
					required={expiryEnabled}
				/>
				<button type="submit" class="btn-primary expiry-save">
					{m.settings_admin_gami_expiry_save()}
				</button>
			</div>
			<p class="section-note">{m.settings_admin_gami_expiry_note()}</p>
		</form>
		{#if form?.expirySuccess}
			<p class="form-msg form-msg--success" role="status">
				{m.settings_admin_gami_expiry_saved()}
			</p>
		{/if}
		{#if form?.expiryError}
			<p class="form-msg form-msg--error" role="alert">{form.expiryError}</p>
		{/if}
	</section>

	<!-- ── Stats ── -->
	<section class="card">
		<h2 class="card-title">{m.settings_admin_gami_statistics()}</h2>
		<div class="stat-grid">
			<div class="stat-box">
				<span class="stat-value">{data.stats.totalPoints.toLocaleString()}</span>
				<span class="stat-label">{m.settings_admin_gami_total_points()}</span>
			</div>
			<div class="stat-box">
				<span class="stat-value">{data.stats.badgesEarned}</span>
				<span class="stat-label">{m.settings_admin_gami_badges_earned()}</span>
			</div>
			<div class="stat-box">
				<span class="stat-value">{data.stats.activeUsers}</span>
				<span class="stat-label">{m.settings_admin_gami_active_users()}</span>
			</div>
			<div class="stat-box">
				<span class="stat-value">{data.stats.optedOutUsers}</span>
				<span class="stat-label">{m.settings_admin_gami_opted_out()}</span>
			</div>
		</div>
	</section>

	<!-- ── Badges ── -->
	<section class="card">
		<div class="section-header">
			<h2 class="card-title">{m.settings_admin_gami_badges()} ({data.badges.length})</h2>
			<div class="section-header-actions">
				<button
					type="button"
					class="btn-secondary"
					onclick={badgeFormOpen ? closeBadgeForm : openNewBadge}
				>
					{badgeFormOpen
						? m.settings_admin_gami_cancel()
						: m.settings_admin_gami_new_badge()}
				</button>
			</div>
		</div>

		{#if badgeFormOpen}
			<form
				method="POST"
				action="?/upsertBadge"
				use:enhance={() => () => {
					closeBadgeForm();
				}}
				class="inline-form"
			>
				<div class="form-row">
					<div class="field">
						<label class="field-label" for="badge-id">ID (slug)</label>
						<input
							id="badge-id"
							name="id"
							class="field-input"
							placeholder="z.b. first_doc"
							required
							pattern="[a-z0-9_]+"
							readonly={badgeFormIsEdit}
							bind:value={badgeFormId}
						/>
					</div>
					<div class="field">
						<label class="field-label" for="badge-emoji">Emoji</label>
						<input
							id="badge-emoji"
							name="emoji"
							class="field-input field-input--short"
							placeholder="?"
							required
							maxlength="8"
							bind:value={badgeFormEmoji}
						/>
					</div>
				</div>
				<div class="form-row">
					<div class="field">
						<label class="field-label" for="badge-name">
							{m.settings_admin_gami_badge_name()}
						</label>
						<input
							id="badge-name"
							name="name"
							class="field-input"
							placeholder={m.settings_admin_gami_badge_name_placeholder()}
							required
							bind:value={badgeFormName}
						/>
					</div>
					<div class="field">
						<label class="field-label" for="badge-category">
							{m.settings_admin_gami_badge_category()}
						</label>
						<input
							id="badge-category"
							name="category"
							class="field-input"
							bind:value={badgeFormCategory}
						/>
					</div>
				</div>
				<div class="field">
					<label class="field-label" for="badge-desc">
						{m.settings_admin_gami_badge_desc()}
					</label>
					<input
						id="badge-desc"
						name="description"
						class="field-input"
						placeholder={m.settings_admin_gami_badge_desc_placeholder()}
						required
						bind:value={badgeFormDesc}
					/>
				</div>
				<div class="form-row form-row--3col">
					<div class="field">
						<label class="field-label" for="badge-condition-type">
							{m.settings_admin_gami_condition()}
						</label>
						<select
							id="badge-condition-type"
							name="conditionType"
							class="field-input"
							bind:value={badgeFormConditionType}
						>
							<option value="manual">
								{m.settings_admin_gami_condition_manual()}
							</option>
							<option value="count">{m.settings_admin_gami_condition_count()}</option>
							<option value="total_points">
								{m.settings_admin_gami_condition_total_points()}
							</option>
							<option value="streak">
								{m.settings_admin_gami_condition_streak()}
							</option>
						</select>
						<span class="field-hint">
							{CONDITION_HELP[badgeFormConditionType]?.() ?? ''}
						</span>
					</div>
					{#if badgeFormConditionType === 'count'}
						<div class="field">
							<label class="field-label" for="badge-condition-event">
								{m.settings_admin_gami_condition_event()}
							</label>
							<select
								id="badge-condition-event"
								name="conditionEvent"
								class="field-input"
								bind:value={badgeFormConditionEvent}
							>
								{#each Object.entries(EVENT_LABELS) as [value, labelFn]}
									<option {value}>{labelFn()} ({value})</option>
								{/each}
							</select>
						</div>
					{:else}
						<input type="hidden" name="conditionEvent" value="" />
					{/if}
					<div class="field">
						<label class="field-label" for="badge-threshold">
							{m.settings_admin_gami_threshold()}
						</label>
						<input
							id="badge-threshold"
							name="conditionThreshold"
							type="number"
							min="0"
							max="1000000"
							class="field-input field-input--short"
							bind:value={badgeFormThreshold}
						/>
					</div>
				</div>
				<div class="form-row">
					<div class="field">
						<label class="field-label" for="badge-points">
							{m.settings_admin_gami_bonus_points()}
						</label>
						<input
							id="badge-points"
							name="bonusPoints"
							type="number"
							min="0"
							max="10000"
							class="field-input field-input--short"
							bind:value={badgeFormBonus}
						/>
					</div>
				</div>

				<!-- D4: Live preview -->
				<div class="badge-preview">
					<span class="field-label">{m.settings_admin_gami_preview_label()}</span>
					<span class="badge-preview-text">{badgePreviewText}</span>
				</div>

				{#if form?.badgeError}
					<p class="form-msg form-msg--error" role="alert">{form.badgeError}</p>
				{/if}
				<div class="form-actions">
					<button type="button" class="btn-secondary" onclick={closeBadgeForm}>
						{m.settings_admin_gami_cancel()}
					</button>
					<button type="submit" class="btn-primary">
						{m.settings_admin_gami_save_badge()}
					</button>
				</div>
			</form>
		{/if}

		{#if form?.badgeSuccess}
			<p class="form-msg form-msg--success" role="status">
				{m.settings_admin_gami_badge_saved()}
			</p>
		{/if}

		<div class="table-wrap">
			<table class="data-table">
				<thead>
					<tr>
						<th></th><th>{m.settings_admin_gami_col_id()}</th><th>
							{m.settings_admin_gami_col_name()}
						</th><th>{m.settings_admin_gami_col_condition()}</th><th class="text-right">
							{m.settings_admin_gami_col_bonus()}
						</th><th></th>
					</tr>
				</thead>
				<tbody>
					{#each data.badges as badge (badge.id)}
						<tr
							class="clickable-row"
							onclick={() => openEditBadge(badge)}
							role="button"
							tabindex="0"
							onkeydown={(e) => {
								if (e.key === 'Enter' || e.key === ' ') {
									e.preventDefault();
									openEditBadge(badge);
								}
							}}
						>
							<td class="emoji-cell">{badge.emoji}</td>
							<td><code class="mono">{badge.id}</code></td>
							<td>
								<span class="cell-primary">{badge.name}</span>
								<span class="cell-secondary">{badge.description}</span>
							</td>
							<td>
								{#if badge.conditionType === 'count'}
									<span class="chip">
										{eventLabel(badge.conditionEvent)} &ge; {badge.conditionThreshold}
									</span>
								{:else if badge.conditionType === 'total_points'}
									<span class="chip">
										XP &ge; {badge.conditionThreshold.toLocaleString()}
									</span>
								{:else if badge.conditionType === 'streak'}
									<span class="chip">
										{m.settings_admin_gami_streak_chip({
											days: badge.conditionThreshold,
										})}
									</span>
								{:else}
									<span class="muted">{m.settings_admin_gami_manual()}</span>
								{/if}
							</td>
							<td class="text-right">
								{#if badge.bonusPoints > 0}
									<span class="accent">+{badge.bonusPoints}</span>
								{:else}
									<span class="muted">&mdash;</span>
								{/if}
							</td>
							<td>
								<!-- svelte-ignore a11y_click_events_have_key_events -->
								<form
									method="POST"
									action="?/deleteBadge"
									use:enhance
									onclick={(e) => e.stopPropagation()}
								>
									<input type="hidden" name="id" value={badge.id} />
									<button
										type="submit"
										class="btn-icon-danger"
										aria-label={m.settings_admin_gami_delete_badge_aria()}
									>
										&#x2715;
									</button>
								</form>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</section>

	<!-- ── Point Rules ── -->
	<section class="card">
		<div class="section-header">
			<h2 class="card-title">{m.settings_admin_gami_point_rules()}</h2>
			<button
				type="button"
				class="btn-secondary"
				onclick={ruleFormOpen ? closeRuleForm : openNewRule}
			>
				{ruleFormOpen ? m.settings_admin_gami_close() : m.settings_admin_gami_new_rule()}
			</button>
		</div>
		<p class="card-desc">{m.settings_admin_gami_rules_desc()}</p>

		{#if ruleFormOpen}
			<form
				method="POST"
				action="?/upsertPointRule"
				use:enhance={() => () => {
					closeRuleForm();
				}}
				class="inline-form"
			>
				<div class="form-row">
					<div class="field">
						<label class="field-label" for="rule-action">
							{m.settings_admin_gami_rule_action()}
						</label>
						<input
							id="rule-action"
							name="action"
							class="field-input"
							placeholder={m.settings_admin_gami_rule_action_placeholder()}
							required
							pattern="[a-z0-9_.]+"
							readonly={ruleFormIsEdit}
							bind:value={ruleFormAction}
						/>
					</div>
					<div class="field">
						<label class="field-label" for="rule-points">
							{m.settings_admin_gami_rule_points()}
						</label>
						<input
							id="rule-points"
							name="points"
							type="number"
							min="0"
							max="10000"
							class="field-input field-input--short"
							required
							bind:value={ruleFormPoints}
						/>
					</div>
				</div>
				<div class="form-row">
					<div class="field">
						<label class="field-label" for="rule-cooldown">
							{m.settings_admin_gami_rule_cooldown()}
						</label>
						<input
							id="rule-cooldown"
							name="cooldownMinutes"
							type="number"
							min="0"
							max="525600"
							class="field-input field-input--short"
							bind:value={ruleFormCooldown}
						/>
					</div>
					<div class="field">
						<label class="field-label" for="rule-max">
							{m.settings_admin_gami_rule_max_day()}
						</label>
						<input
							id="rule-max"
							name="maxPerDay"
							type="number"
							min="0"
							max="10000"
							class="field-input field-input--short"
							bind:value={ruleFormMaxPerDay}
						/>
					</div>
				</div>
				<div class="field">
					<label class="field-label" for="rule-desc">
						{m.settings_admin_gami_rule_desc()}
					</label>
					<input
						id="rule-desc"
						name="description"
						class="field-input"
						placeholder={m.settings_admin_gami_rule_desc_placeholder()}
						bind:value={ruleFormDesc}
					/>
				</div>
				{#if form?.ruleError}
					<p class="form-msg form-msg--error" role="alert">{form.ruleError}</p>
				{/if}
				{#if form?.ruleSuccess}
					<p class="form-msg form-msg--success" role="status">
						{m.settings_admin_gami_rule_saved()}
					</p>
				{/if}
				<div class="form-actions">
					<button type="button" class="btn-secondary" onclick={closeRuleForm}>
						{m.settings_admin_gami_cancel()}
					</button>
					<button type="submit" class="btn-primary">{m.save()}</button>
				</div>
			</form>
		{/if}

		<div class="table-wrap">
			<table class="data-table">
				<thead>
					<tr>
						<th>{m.settings_admin_gami_col_action()}</th><th class="text-right">
							{m.settings_admin_gami_col_points()}
						</th><th class="text-right">{m.settings_admin_gami_col_cooldown()}</th><th
							class="text-right"
						>
							{m.settings_admin_gami_col_max_day()}
						</th><th>{m.settings_admin_gami_col_desc()}</th><th></th>
					</tr>
				</thead>
				<tbody>
					{#each data.pointRules as rule (rule.action)}
						<tr
							class="clickable-row"
							onclick={() => openEditRule(rule)}
							role="button"
							tabindex="0"
							onkeydown={(e) => {
								if (e.key === 'Enter' || e.key === ' ') {
									e.preventDefault();
									openEditRule(rule);
								}
							}}
						>
							<td><code class="mono">{rule.action}</code></td>
							<td class="text-right"><strong>{rule.points}</strong></td>
							<td class="text-right">
								{#if rule.cooldownMinutes > 0}
									{rule.cooldownMinutes >= 60
										? `${Math.round(rule.cooldownMinutes / 60)}h`
										: `${rule.cooldownMinutes}m`}
								{:else}
									<span class="muted">&mdash;</span>
								{/if}
							</td>
							<td class="text-right">
								{#if rule.maxPerDay > 0}
									{rule.maxPerDay}
								{:else}
									<span class="muted">&infin;</span>
								{/if}
							</td>
							<td class="desc-cell">{rule.description ?? ''}</td>
							<td>
								<!-- svelte-ignore a11y_click_events_have_key_events -->
								<form
									method="POST"
									action="?/deletePointRule"
									use:enhance
									onclick={(e) => e.stopPropagation()}
								>
									<input type="hidden" name="action" value={rule.action} />
									<button
										type="submit"
										class="btn-icon-danger"
										aria-label={m.settings_admin_gami_delete_rule_aria()}
										onclick={(e) => {
											if (!confirmDeleteRule(rule.action)) e.preventDefault();
										}}
									>
										&#x2715;
									</button>
								</form>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</section>

	<!-- ── Points Management ── -->
	<section class="card">
		<h2 class="card-title">{m.settings_admin_gami_points_mgmt()}</h2>
		{#if form?.pointsError}
			<p class="form-msg form-msg--error" role="alert">{form.pointsError}</p>
		{/if}
		{#if form?.pointsSuccess}
			<p class="form-msg form-msg--success" role="status">
				{m.settings_admin_gami_action_success()}
			</p>
		{/if}

		<div class="table-wrap">
			<table class="data-table">
				<thead>
					<tr>
						<th>{m.settings_admin_gami_col_user()}</th><th class="text-right">
							{m.settings_admin_gami_col_xp()}
						</th><th></th>
					</tr>
				</thead>
				<tbody>
					{#each data.leaderboard as entry (entry.userId)}
						<tr>
							<td>
								<span class="cell-primary">
									{entry.name || m.settings_members_unnamed()}
								</span>
								<span class="cell-secondary">{entry.email}</span>
							</td>
							<td class="text-right"><strong>{formatXp(entry.totalXp)}</strong></td>
							<td>
								<div class="action-buttons">
									<button
										type="button"
										class="btn-sm"
										onclick={() =>
											(awardFormUserId =
												awardFormUserId === entry.userId
													? null
													: entry.userId)}
									>
										{m.settings_admin_gami_add_points()}
									</button>
									<form method="POST" action="?/resetUserPoints" use:enhance>
										<input type="hidden" name="userId" value={entry.userId} />
										<button
											type="submit"
											class="btn-icon-danger"
											onclick={(e) => {
												if (!confirmReset(entry.name ?? entry.email))
													e.preventDefault();
											}}
										>
											{m.settings_admin_gami_reset()}
										</button>
									</form>
								</div>
								{#if awardFormUserId === entry.userId}
									<form
										method="POST"
										action="?/awardPoints"
										use:enhance={() => () => {
											awardFormUserId = null;
										}}
										class="award-form"
									>
										<input type="hidden" name="userId" value={entry.userId} />
										<input
											name="points"
											type="number"
											min="1"
											max="10000"
											class="field-input award-input"
											placeholder={m.settings_admin_gami_xp_placeholder()}
											required
										/>
										<input
											name="reason"
											type="text"
											class="field-input award-input award-input--wide"
											placeholder={m.settings_admin_gami_reason_placeholder()}
											required
											maxlength="128"
										/>
										<button type="submit" class="btn-primary award-submit">
											&#x2713;
										</button>
									</form>
								{/if}
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</section>
</div>

<style>
	.gami-page {
		max-width: 800px;
		display: flex;
		flex-direction: column;
		gap: var(--space-6);
	}

	.page-title {
		margin: 0;
		font-size: var(--text-xl);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		line-height: var(--line-height-tight);
	}

	.card {
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		padding: var(--space-6) var(--space-8);
	}

	@media (max-width: 767px) {
		.card {
			padding: var(--space-4) var(--space-4);
		}
	}

	.card-title {
		margin: 0 0 var(--space-3);
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		line-height: var(--line-height-tight);
	}

	.card-desc {
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		margin: -4px 0 var(--space-4);
	}

	.section-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		margin-bottom: var(--space-3);
		flex-wrap: wrap;
	}

	.section-header .card-title {
		margin: 0;
	}

	.section-header-actions {
		display: flex;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	/* ── Toggle ── */
	.toggle {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: var(--touch-target);
		cursor: pointer;
	}

	.toggle-input {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		border: 0;
	}

	.toggle-track {
		position: relative;
		flex-shrink: 0;
		width: 44px;
		height: 24px;
		border-radius: 999px;
		background: var(--color-border);
		transition: background var(--transition-fast);
	}

	.toggle-input:checked + .toggle-track {
		background: var(--color-accent);
	}

	.toggle-thumb {
		position: absolute;
		top: 2px;
		left: 2px;
		width: 20px;
		height: 20px;
		border-radius: 50%;
		background: var(--color-text-inverse);
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.15);
		transition: transform var(--transition-fast);
	}

	.toggle-input:checked + .toggle-track .toggle-thumb {
		transform: translateX(20px);
	}

	.toggle-input:focus-visible + .toggle-track {
		box-shadow:
			0 0 0 2px var(--color-bg),
			0 0 0 4px var(--color-accent);
	}

	.toggle-text {
		font-size: var(--text-sm);
		font-weight: 500;
		color: var(--color-text);
	}

	/* ── Expiry form ── */
	.expiry-form {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	.section-hint {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-muted);
		line-height: 1.5;
	}

	.section-note {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-subtle);
		line-height: 1.5;
	}

	.expiry-days-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-3);
	}

	.expiry-days-label {
		font-size: var(--text-sm);
		color: var(--color-text);
	}

	.expiry-days-input {
		width: 110px;
		min-height: var(--touch-target);
		padding: var(--space-2) var(--space-3);
		font-size: var(--text-sm);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg);
		color: var(--color-text);
	}

	.expiry-days-input:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.expiry-save {
		min-height: var(--touch-target);
	}

	/* ── Warning ── */
	.warning-banner {
		padding: var(--space-3) var(--space-4);
		background: var(--color-warning-subtle);
		border: 1px solid color-mix(in srgb, var(--color-warning) 35%, transparent);
		border-radius: var(--radius-md);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-warning);
		margin-bottom: var(--space-3);
	}

	/* ── Stats ── */
	.stat-grid {
		display: grid;
		grid-template-columns: repeat(2, 1fr);
		gap: var(--space-3);
	}

	@media (min-width: 480px) {
		.stat-grid {
			grid-template-columns: repeat(4, 1fr);
		}
	}

	.stat-box {
		background: var(--color-bg-secondary);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		padding: var(--space-3) var(--space-4);
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.stat-value {
		font-size: 1.5rem;
		font-weight: 700;
		color: var(--color-text);
		line-height: 1;
	}

	.stat-label {
		font-size: 11px;
		color: var(--color-text-tertiary);
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}

	/* ── Forms ── */
	.inline-form {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		padding: var(--space-4);
		background: var(--color-bg-secondary);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		margin-bottom: var(--space-3);
	}

	.form-row {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: var(--space-3);
	}

	.form-row--3col {
		grid-template-columns: 1fr 1fr minmax(88px, 120px);
	}

	@media (max-width: 767px) {
		.form-row,
		.form-row--3col {
			grid-template-columns: 1fr;
		}
	}

	.field {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.field-label {
		font-size: var(--text-sm);
		font-weight: 500;
		color: var(--color-text-secondary);
	}

	.field-hint {
		font-size: 12px;
		color: var(--color-text-tertiary);
		font-style: italic;
		line-height: var(--line-height-tight);
	}

	.field-input {
		box-sizing: border-box;
		min-height: var(--touch-target);
		padding: 0 var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg);
		color: var(--color-text);
		font-size: var(--text-sm);
		font-family: inherit;
		transition:
			border-color var(--transition-fast),
			box-shadow var(--transition-fast);

		&:focus-visible {
			outline: none;
			border-color: var(--color-accent);
			box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-accent) 25%, transparent);
		}

		&[readonly] {
			background: var(--color-bg-secondary);
			color: var(--color-text-tertiary);
			cursor: not-allowed;
		}
	}

	.field-input--short {
		width: 80px;
	}

	.form-msg {
		font-size: var(--text-sm);
		margin: 4px 0;
	}

	.form-msg--error {
		color: var(--color-danger);
	}

	.form-msg--success {
		color: var(--color-success);
	}

	.form-actions {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-2);
	}

	/* ── Badge preview ── */
	.badge-preview {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		padding: var(--space-3) var(--space-4);
		background: var(--color-bg);
		border: 1px dashed var(--color-border);
		border-radius: var(--radius-md);
	}

	.badge-preview-text {
		font-size: var(--text-sm);
		color: var(--color-text);
		font-weight: 500;
	}

	/* ── Buttons ── */
	.btn-primary {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-height: var(--touch-target);
		padding: var(--space-2) var(--space-5);
		border: none;
		border-radius: var(--radius-md);
		background: var(--color-accent);
		color: var(--color-text-inverse);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		font-family: inherit;
		cursor: pointer;
		transition: filter var(--transition-fast);

		&:hover {
			filter: brightness(1.05);
		}

		&:focus-visible {
			outline: 2px solid var(--color-accent);
			outline-offset: 2px;
		}
	}

	.btn-secondary {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-height: var(--touch-target);
		padding: var(--space-2) var(--space-4);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: transparent;
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		font-family: inherit;
		cursor: pointer;
		transition: background var(--transition-fast);

		&:hover {
			background: var(--color-bg-secondary);
		}

		&:focus-visible {
			outline: 2px solid var(--color-accent);
			outline-offset: 2px;
		}
	}

	.btn-sm {
		box-sizing: border-box;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-height: var(--touch-target);
		min-width: var(--touch-target);
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: transparent;
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
		font-family: inherit;
		cursor: pointer;
		white-space: nowrap;
		transition: background var(--transition-fast);

		&:hover {
			background: var(--color-bg-secondary);
		}

		&:focus-visible {
			outline: 2px solid var(--color-accent);
			outline-offset: 2px;
		}
	}

	.btn-icon-danger {
		box-sizing: border-box;
		min-width: var(--touch-target);
		min-height: var(--touch-target);
		padding: var(--space-2) var(--space-3);
		border: 1px solid color-mix(in srgb, var(--color-danger) 40%, transparent);
		border-radius: var(--radius-md);
		background: transparent;
		color: var(--color-danger);
		font-size: var(--text-sm);
		font-family: inherit;
		cursor: pointer;
		transition: background var(--transition-fast);

		&:hover {
			background: color-mix(in srgb, var(--color-danger) 8%, transparent);
		}

		&:focus-visible {
			outline: 2px solid var(--color-danger);
			outline-offset: 2px;
		}
	}

	/* ── Data table ── */
	.table-wrap {
		overflow-x: auto;
		-webkit-overflow-scrolling: touch;
		margin-top: var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
	}

	.data-table {
		width: 100%;
		border-collapse: collapse;
		font-size: var(--text-sm);
	}

	.data-table th {
		padding: 8px 12px;
		text-align: left;
		font-size: 11px;
		font-weight: 600;
		color: var(--color-text-tertiary);
		text-transform: uppercase;
		letter-spacing: 0.04em;
		background: var(--color-bg-secondary);
		border-bottom: 1px solid var(--color-border);
	}

	.data-table td {
		padding: 8px 12px;
		border-bottom: 1px solid var(--color-border);
		vertical-align: top;
	}

	.data-table tr:last-child td {
		border-bottom: none;
	}

	.data-table tr:hover td {
		background: var(--color-bg-secondary);
	}

	.clickable-row {
		cursor: pointer;
	}

	.clickable-row:focus-visible td {
		outline: 2px solid var(--color-accent);
		outline-offset: -2px;
	}

	.text-right {
		text-align: right;
	}

	.emoji-cell {
		font-size: 1.2rem;
		width: 32px;
		text-align: center;
	}

	.mono {
		font-family: monospace;
		font-size: 12px;
		background: var(--color-bg-secondary);
		padding: 1px 5px;
		border-radius: 3px;
		color: var(--color-text-secondary);
	}

	.cell-primary {
		display: block;
		font-weight: 500;
		color: var(--color-text);
	}

	.cell-secondary {
		display: block;
		font-size: 12px;
		color: var(--color-text-tertiary);
		margin-top: 1px;
	}

	.chip {
		display: inline-block;
		font-size: 11px;
		padding: 2px 7px;
		border-radius: 999px;
		background: color-mix(in srgb, var(--color-accent) 10%, transparent);
		color: var(--color-accent);
		font-family: monospace;
		white-space: nowrap;
	}

	.accent {
		font-size: 12px;
		font-weight: 600;
		color: var(--color-accent);
	}

	.muted {
		color: var(--color-text-tertiary);
	}

	.desc-cell {
		font-size: 12px;
		color: var(--color-text-tertiary);
		max-width: 200px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* ── Award form ── */
	.action-buttons {
		display: flex;
		gap: var(--space-2);
		flex-wrap: wrap;
		align-items: center;
	}

	.award-form {
		display: flex;
		gap: var(--space-2);
		align-items: center;
		margin-top: var(--space-2);
		flex-wrap: wrap;
	}

	.award-input {
		width: 80px;
		min-height: var(--touch-target);
	}

	.award-input--wide {
		width: min(100%, 200px);
		flex: 1;
		min-width: 0;
	}

	.award-submit {
		min-height: var(--touch-target);
		min-width: var(--touch-target);
		padding: var(--space-2) var(--space-3);
		font-size: var(--text-sm);
	}
</style>
