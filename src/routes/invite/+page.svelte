<script lang="ts">
	import type { PageData, ActionData } from './$types';
	import { m } from '#lib/paraglide/messages.js';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	const ROLE_LABELS: Record<string, () => string> = {
		member: () => m.invite_role_member(),
		viewer: () => m.invite_role_viewer(),
		admin: () => m.invite_role_admin(),
	};

	function roleLabel(role: string): string {
		return ROLE_LABELS[role]?.() ?? role;
	}

	let submitting = $state(false);
</script>

<svelte:head>
	<title>{m.invite_title()}</title>
</svelte:head>

<main class="invite-page">
	<div class="invite-card">
		<div class="logo" aria-hidden="true">
			<svg width="32" height="32" viewBox="0 0 32 32" fill="none">
				<rect width="32" height="32" rx="8" fill="var(--color-accent)" />
				<path
					d="M8 10h16M8 16h10M8 22h13"
					stroke="white"
					stroke-width="2.5"
					stroke-linecap="round"
				/>
			</svg>
		</div>

		<h1>{m.invite_heading({ teamName: data.teamName })}</h1>
		<p class="subtitle">
			{m.invite_subtitle({ role: roleLabel(data.role), email: data.email })}
		</p>

		{#if form?.acceptError}
			<p class="msg msg--error" role="alert">{form.acceptError}</p>
		{/if}

		{#if data.accountMismatch}
			<div class="msg msg--warn" role="status">
				<p>
					{m.invite_account_mismatch({
						sessionEmail: data.sessionEmail ?? '',
						inviteEmail: data.email,
					})}
				</p>
				<p class="hint">{m.invite_mismatch_hint()}</p>
				<form method="POST" action="/logout" class="logout-row">
					<button type="submit" class="btn-secondary">{m.invite_sign_out()}</button>
				</form>
			</div>
		{:else}
			<form
				method="POST"
				action="?/accept"
				onsubmit={() => (submitting = true)}
				class="accept-form"
			>
				{#if data.mode === 'signed' && data.inviteId && data.inviteSig}
					<input type="hidden" name="inviteId" value={data.inviteId} />
					<input type="hidden" name="inviteSig" value={data.inviteSig} />
				{:else}
					<input type="hidden" name="token" value={data.token} />
				{/if}
				<button type="submit" class="btn-primary" disabled={submitting}>
					{submitting ? m.invite_accepting() : m.invite_accept()}
				</button>
			</form>
			<p class="fine-print">{m.invite_passwordless_hint()}</p>
			<p class="fine-print">{m.invite_fine_print()}</p>
		{/if}
	</div>
</main>

<style>
	.invite-page {
		display: flex;
		align-items: center;
		justify-content: center;
		min-height: 100dvh;
		padding: var(--space-6);
		padding-bottom: max(var(--space-6), env(safe-area-inset-bottom));
		background: var(--color-bg-secondary);
	}

	.invite-card {
		width: 100%;
		max-width: 420px;
		padding: var(--space-6);
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg, 10px);
		box-shadow: 0 1px 3px rgb(0 0 0 / 0.06);
	}

	.logo {
		margin-bottom: var(--space-4);
	}

	h1 {
		margin: 0 0 var(--space-2);
		font-size: 1.35rem;
		font-weight: 600;
		color: var(--color-text);
	}

	.subtitle {
		margin: 0 0 var(--space-5);
		font-size: var(--text-sm);
		line-height: 1.5;
		color: var(--color-text-secondary);
	}

	.msg {
		margin: 0 0 var(--space-4);
		padding: var(--space-3);
		border-radius: var(--radius-md, 8px);
		font-size: var(--text-sm);
		line-height: 1.45;
	}

	.msg--error {
		background: color-mix(in srgb, var(--color-danger, #ef4444) 10%, transparent);
		color: var(--color-danger, #b91c1c);
		border: 1px solid color-mix(in srgb, var(--color-danger) 25%, transparent);
	}

	.msg--warn {
		background: color-mix(in srgb, var(--color-accent) 8%, transparent);
		border: 1px solid var(--color-border);
		color: var(--color-text);
	}

	.msg--warn .hint {
		margin: var(--space-2) 0 0;
		font-size: 12px;
		color: var(--color-text-tertiary);
	}

	.logout-row {
		margin-top: var(--space-3);
	}

	.accept-form {
		margin: 0 0 var(--space-3);
	}

	.btn-primary {
		width: 100%;
		min-height: var(--touch-target);
		padding: 10px 18px;
		border: none;
		border-radius: var(--radius-sm, 6px);
		background: var(--color-accent);
		color: #fff;
		font-size: var(--text-sm);
		font-weight: 600;
		font-family: inherit;
		cursor: pointer;
		transition: filter var(--transition-fast);
	}

	.btn-primary:hover:not(:disabled) {
		filter: brightness(1.05);
	}

	.btn-primary:disabled {
		opacity: 0.7;
		cursor: not-allowed;
	}

	.btn-secondary {
		min-height: var(--touch-target);
		padding: 10px 18px;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-sm, 6px);
		background: var(--color-bg);
		color: var(--color-text);
		font-size: var(--text-sm);
		font-weight: 500;
		font-family: inherit;
		cursor: pointer;
	}

	.btn-secondary:hover {
		background: var(--color-bg-secondary);
	}

	.fine-print {
		margin: 0;
		font-size: 12px;
		color: var(--color-text-tertiary);
		line-height: 1.4;
	}
</style>
