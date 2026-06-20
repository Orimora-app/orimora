<script lang="ts">
	import { enhance } from '$app/forms';
	import * as m from '$lib/paraglide/messages.js';
	import WebPushSection from '$lib/components/settings/WebPushSection.svelte';
	import type { PageData, ActionData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	type Channel = 'inApp' | 'email' | 'webPush';
	const CHANNELS: { key: Channel; label: () => string }[] = [
		{ key: 'inApp', label: () => m.settings_notifications_col_inapp() },
		{ key: 'email', label: () => m.settings_notifications_col_email() },
		{ key: 'webPush', label: () => m.settings_notifications_col_push() },
	];

	// Grouped event rows. Labels reuse existing event keys + the new ones.
	const GROUPS: { label: () => string; types: { type: string; label: () => string }[] }[] = [
		{
			label: () => m.settings_notifications_group_mentions(),
			types: [
				{
					type: 'document_mentioned',
					label: () => m.settings_notifications_event_document_mentioned(),
				},
				{
					type: 'comment_reply',
					label: () => m.settings_notifications_event_comment_reply(),
				},
				{ type: 'comment_new', label: () => m.settings_notifications_event_comment_new() },
			],
		},
		{
			label: () => m.settings_notifications_group_required(),
			types: [
				{
					type: 'required_document_assigned',
					label: () => m.settings_notifications_event_required_document_assigned(),
				},
			],
		},
		{
			label: () => m.settings_notifications_group_activity(),
			types: [
				{
					type: 'document_updated',
					label: () => m.settings_notifications_event_document_updated(),
				},
				{
					type: 'document_published',
					label: () => m.settings_notifications_event_document_published(),
				},
				{
					type: 'collection_updated',
					label: () => m.settings_notifications_event_collection_updated(),
				},
			],
		},
		{
			label: () => m.settings_notifications_group_team(),
			types: [
				{
					type: 'invite_accepted',
					label: () => m.settings_notifications_event_invite_accepted(),
				},
				{
					type: 'member_joined',
					label: () => m.settings_notifications_event_member_joined(),
				},
			],
		},
		{
			label: () => m.settings_notifications_group_achievements(),
			types: [
				{
					type: 'badge_earned',
					label: () => m.settings_notifications_event_badge_earned(),
				},
				{ type: 'level_up', label: () => m.settings_notifications_event_level_up() },
				{
					type: 'streak_milestone',
					label: () => m.settings_notifications_event_streak_milestone(),
				},
			],
		},
	];

	type Flags = { inApp: boolean; email: boolean; webPush: boolean };
	const matrix = data.matrix as Record<string, Flags>;
</script>

<svelte:head>
	<title>{m.settings_notifications_title()}</title>
</svelte:head>

<div class="notif-page">
	<h1 class="page-title">{m.settings_notifications_heading()}</h1>
	<p class="page-desc">{m.settings_notifications_matrix_desc()}</p>

	<div class="card">
		<p class="email-hint">{m.settings_notifications_email_off_hint()}</p>

		<form method="POST" use:enhance class="notif-form">
			<div class="matrix-scroll">
				<table class="matrix">
					<thead>
						<tr>
							<th scope="col" class="ev-col"
								>{m.settings_notifications_col_event()}</th
							>
							{#each CHANNELS as ch (ch.key)}
								<th scope="col" class="ch-col">{ch.label()}</th>
							{/each}
						</tr>
					</thead>
					<tbody>
						{#each GROUPS as group (group.label())}
							<tr class="group-row">
								<th scope="rowgroup" colspan={CHANNELS.length + 1}
									>{group.label()}</th
								>
							</tr>
							{#each group.types as ev (ev.type)}
								<tr>
									<th scope="row" class="ev-name">{ev.label()}</th>
									{#each CHANNELS as ch (ch.key)}
										<td class="cell">
											<label class="cell-label">
												<input
													type="checkbox"
													name={`ch:${ev.type}:${ch.key}`}
													value="true"
													checked={matrix[ev.type]?.[ch.key] ?? false}
												/>
												<span class="box" aria-hidden="true"></span>
												<span class="sr-only"
													>{ev.label()} — {ch.label()}</span
												>
											</label>
										</td>
									{/each}
								</tr>
							{/each}
						{/each}
					</tbody>
				</table>
			</div>

			<p class="push-hint">{m.settings_notifications_push_needs_subscription()}</p>

			{#if form?.success}
				<p class="form-msg form-msg--success" role="status">
					{m.settings_notifications_saved()}
				</p>
			{/if}
			{#if form?.error}
				<p class="form-msg form-msg--error" role="alert">{form.error}</p>
			{/if}

			<div class="form-actions">
				<button type="submit" class="btn-primary">{m.settings_notifications_save()}</button>
			</div>
		</form>
	</div>

	<WebPushSection />
</div>

<style>
	.notif-page {
		max-width: 720px;
	}

	.page-title {
		margin: 0 0 var(--space-2);
		font-size: var(--text-xl);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		line-height: var(--line-height-tight);
	}

	.page-desc {
		margin: 0 0 var(--space-6);
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}

	.card {
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		padding: var(--space-6) var(--space-8);
	}

	.email-hint {
		margin: 0 0 var(--space-5);
		padding: var(--space-3) var(--space-4);
		border-radius: var(--radius-md);
		background: color-mix(in srgb, var(--color-accent) 8%, transparent);
		color: var(--color-text);
		font-size: var(--text-sm);
	}

	.notif-form {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}

	.matrix-scroll {
		overflow-x: auto;
	}

	.matrix {
		width: 100%;
		border-collapse: collapse;
		font-size: var(--text-sm);
	}

	.matrix th,
	.matrix td {
		padding: var(--space-2) var(--space-3);
		text-align: start;
	}

	.matrix thead th {
		color: var(--color-text-secondary);
		font-weight: var(--font-weight-semibold);
		border-block-end: 1px solid var(--color-border);
	}

	.ch-col {
		text-align: center;
		min-width: 64px;
	}

	.ev-col {
		min-width: 180px;
	}

	.group-row th {
		padding-block: var(--space-3) var(--space-1);
		color: var(--color-text);
		font-weight: var(--font-weight-semibold);
		font-size: var(--text-xs);
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}

	.ev-name {
		font-weight: var(--font-weight-medium);
		color: var(--color-text);
	}

	.cell {
		text-align: center;
	}

	/* Accessible checkbox styled as a compact switch, 44px touch target. */
	.cell-label {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 44px;
		min-height: 44px;
		cursor: pointer;
	}

	.cell-label input {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border: 0;
	}

	.box {
		width: 22px;
		height: 22px;
		border: 2px solid var(--color-border);
		border-radius: var(--radius-sm);
		transition:
			background var(--transition-fast),
			border-color var(--transition-fast);
	}

	.cell-label input:checked + .box {
		background: var(--color-accent);
		border-color: var(--color-accent);
		background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='white' stroke-width='3' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='20 6 9 17 4 12'/%3E%3C/svg%3E");
		background-size: 16px;
		background-position: center;
		background-repeat: no-repeat;
	}

	.cell-label input:focus-visible + .box {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border: 0;
	}

	.push-hint {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}

	.form-msg {
		margin: 0;
		font-size: var(--text-sm);
	}

	.form-msg--success {
		color: var(--color-success);
	}

	.form-msg--error {
		color: var(--color-danger);
	}

	.form-actions {
		display: flex;
		justify-content: flex-end;
	}

	.btn-primary {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-height: 44px;
		padding: var(--space-2) var(--space-5);
		border: none;
		border-radius: var(--radius-md);
		background: var(--color-accent);
		color: var(--color-text-inverse);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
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
</style>
