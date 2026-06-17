<script lang="ts">
	import { enhance } from '$app/forms';
	import * as m from '$lib/paraglide/messages.js';
	import WebPushSection from '$lib/components/settings/WebPushSection.svelte';
	import type { PageData, ActionData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	const EVENT_LABELS: [string, () => string][] = [
		['document_updated', () => m.settings_notifications_event_document_updated()],
		['document_published', () => m.settings_notifications_event_document_published()],
		['document_mentioned', () => m.settings_notifications_event_document_mentioned()],
		['collection_updated', () => m.settings_notifications_event_collection_updated()],
		['invite_accepted', () => m.settings_notifications_event_invite_accepted()],
		['member_joined', () => m.settings_notifications_event_member_joined()],
	];
</script>

<svelte:head>
	<title>{m.settings_notifications_title()}</title>
</svelte:head>

<div class="notif-page">
	<h1 class="page-title">{m.settings_notifications_heading()}</h1>
	<p class="page-desc">{m.settings_notifications_desc()}</p>

	<div class="card">
		<form method="POST" use:enhance class="notif-form">
			<div class="channels">
				<label class="toggle">
					<!-- No hidden "false" companion: FormData.get() returns the FIRST value,
					     so a preceding hidden field would always win and force the channel
					     off on every save. Checkbox-only → absent when unchecked → false. -->
					<input
						type="checkbox"
						class="toggle-input"
						name="inApp"
						value="true"
						checked={data.notifPrefs.inApp}
					/>
					<span class="toggle-track" aria-hidden="true">
						<span class="toggle-thumb"></span>
					</span>
					<span class="toggle-text">{m.settings_notifications_in_app()}</span>
				</label>

				<label class="toggle">
					<input
						type="checkbox"
						class="toggle-input"
						name="email"
						value="true"
						checked={data.notifPrefs.email}
					/>
					<span class="toggle-track" aria-hidden="true">
						<span class="toggle-thumb"></span>
					</span>
					<span class="toggle-text">{m.settings_notifications_email()}</span>
				</label>

				<label class="toggle">
					<input
						type="checkbox"
						class="toggle-input"
						name="webPush"
						value="true"
						checked={data.notifPrefs.webPush}
					/>
					<span class="toggle-track" aria-hidden="true">
						<span class="toggle-thumb"></span>
					</span>
					<span class="toggle-text">{m.settings_notifications_web_push()}</span>
				</label>
			</div>

			<fieldset class="muted-events">
				<legend class="muted-events__legend"
					>{m.settings_notifications_mute_legend()}</legend
				>
				<div class="muted-events__grid">
					{#each EVENT_LABELS as [type, label]}
						<label class="event-label">
							<input
								type="checkbox"
								name="mutedTypes"
								value={type}
								checked={data.notifPrefs.mutedTypes.includes(type as never)}
							/>
							<span>{label()}</span>
						</label>
					{/each}
				</div>
			</fieldset>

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
		max-width: 640px;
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

	.notif-form {
		display: flex;
		flex-direction: column;
		gap: var(--space-5);
	}

	.channels {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	/* ── Toggle ── */
	.toggle {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: 44px;
		cursor: pointer;
		user-select: none;
	}

	.toggle-input {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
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

	/* ── Muted events ── */
	.muted-events {
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		padding: var(--space-4);
	}

	.muted-events__legend {
		font-size: var(--text-sm);
		font-weight: 600;
		color: var(--color-text-secondary);
		padding: 0 var(--space-1);
	}

	.muted-events__grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 200px), 1fr));
		gap: var(--space-3);
		margin-top: var(--space-3);
	}

	.event-label {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-sm);
		cursor: pointer;
		min-height: 44px;
	}

	/* ── Form ── */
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
