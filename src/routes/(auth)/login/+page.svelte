<script lang="ts">
	import type { ActionData, PageData } from './$types';
	import { m } from '$lib/paraglide/messages.js';
	import { goto } from '$app/navigation';
	import FirstStartNotice from '$lib/components/auth/FirstStartNotice.svelte';

	interface Props {
		data: PageData;
		form: ActionData;
	}

	let { data, form }: Props = $props();
	let email = $state(form?.email ?? '');
	let isSubmitting = $state(false);
	let passkeyLoading = $state(false);
	let passkeyError = $state<string | null>(null);

	function oauthHref(path: string): string {
		if (!data.oauthNext) return path;
		return `${path}?next=${encodeURIComponent(data.oauthNext)}`;
	}

	async function loginWithPasskey(): Promise<void> {
		passkeyLoading = true;
		passkeyError = null;
		try {
			const { startAuthentication } = await import('@simplewebauthn/browser');

			const optRes = await fetch('/api/passkeys.authOptions', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({}),
			});
			if (!optRes.ok) throw new Error('Could not start passkey login');
			const { data: optData } = (await optRes.json()) as {
				data: { options: Parameters<typeof startAuthentication>[0]['optionsJSON'] };
			};

			const authResp = await startAuthentication({ optionsJSON: optData.options });

			const verifyRes = await fetch('/api/passkeys.authenticate', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					response: authResp,
					challenge: optData.options.challenge,
				}),
			});
			if (!verifyRes.ok) {
				const err = (await verifyRes.json().catch(() => ({}))) as { error?: string };
				throw new Error(err.error ?? 'Passkey login failed');
			}

			await goto(data.oauthNext ?? '/home');
		} catch (err) {
			if (err instanceof Error && err.name === 'NotAllowedError') {
				passkeyError = null;
			} else {
				passkeyError = err instanceof Error ? err.message : 'Passkey login failed';
			}
		} finally {
			passkeyLoading = false;
		}
	}
</script>

<svelte:head>
	<title>{m.login_title()}</title>
</svelte:head>

<main class="auth-page">
	<div class="auth-card">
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

		<h1>{m.login_heading()}</h1>
		<p class="subtitle">{m.login_subtitle()}</p>

		{#if data.oauthErrorMessage}
			<div class="oauth-error" role="alert">
				{data.oauthErrorCode === 'registration_disabled'
					? m.registration_disabled_message()
					: data.oauthErrorCode === 'first_account_restricted'
						? m.login_first_account_restricted()
						: data.oauthErrorMessage}
			</div>
		{/if}

		<div class="oauth-actions">
			<button
				type="button"
				class="btn-oauth btn-passkey"
				data-testid="login-passkey"
				onclick={loginWithPasskey}
				disabled={passkeyLoading}
			>
				<svg
					width="16"
					height="16"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
					aria-hidden="true"
				>
					<path d="M2 18v3c0 .6.4 1 1 1h4v-3h3v-3h2l1.4-1.4a6.5 6.5 0 1 0-4-4Z" />
					<circle cx="16.5" cy="7.5" r=".5" fill="currentColor" />
				</svg>
				{passkeyLoading ? m.login_passkey_loading() : m.login_passkey()}
			</button>
			{#if passkeyError}
				<p class="oauth-error" role="alert">{passkeyError}</p>
			{/if}
		</div>

		{#if data.oauthGoogle || data.oauthMicrosoft || data.oauthOidc}
			<div class="oauth-actions">
				{#if data.oauthGoogle}
					<a class="btn-oauth" href={oauthHref('/auth/google')}
						>{m.login_continue_google()}</a
					>
				{/if}
				{#if data.oauthMicrosoft}
					<a class="btn-oauth" href={oauthHref('/auth/microsoft')}>
						<svg
							width="16"
							height="16"
							viewBox="0 0 21 21"
							fill="none"
							aria-hidden="true"
						>
							<rect x="1" y="1" width="9" height="9" fill="#f25022" /><rect
								x="11"
								y="1"
								width="9"
								height="9"
								fill="#7fba00"
							/>
							<rect x="1" y="11" width="9" height="9" fill="#00a4ef" /><rect
								x="11"
								y="11"
								width="9"
								height="9"
								fill="#ffb900"
							/>
						</svg>
						{m.login_continue_microsoft()}
					</a>
				{/if}
				{#if data.oauthOidc}
					<a class="btn-oauth btn-oauth-secondary" href={oauthHref('/auth/oidc')}>
						{m.login_continue_sso()}
					</a>
				{/if}
			</div>
			<p class="divider"><span>{m.login_divider_or()}</span></p>
		{/if}

		{#if form?.success}
			<div class="success-message" role="status" data-testid="login-success">
				<svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
					<circle
						cx="10"
						cy="10"
						r="9"
						stroke="var(--color-success)"
						stroke-width="1.5"
					/>
					<path
						d="M6 10l3 3 5-5"
						stroke="var(--color-success)"
						stroke-width="1.5"
						stroke-linecap="round"
						stroke-linejoin="round"
					/>
				</svg>
				<div>
					<strong>{m.login_success_title()}</strong>
					<p>{m.login_success_body({ email: form.email })}</p>
				</div>
			</div>
		{:else}
			{#if data.firstStart}
				<FirstStartNotice
					mode={data.firstStart}
					linkRefused={form?.firstAccountScriptOnly === true}
				/>
			{/if}
			{#if data.mailSignIn !== 'available'}
				<div class="oauth-error" role="alert" data-testid="login-mail-unavailable">
					<strong>
						{data.mailSignIn === 'unconfigured'
							? m.login_mail_unconfigured_title()
							: m.login_mail_unreachable_title()}
					</strong>
					<p>
						{data.mailSignIn === 'unconfigured'
							? m.login_mail_unconfigured_desc()
							: m.login_mail_unreachable_desc()}
					</p>
				</div>
			{/if}
			<form method="POST" action="?/magicLink" onsubmit={() => (isSubmitting = true)}>
				{#if data.oauthNext}
					<!-- action="?/magicLink" drops the page query — carry `next` explicitly. -->
					<input type="hidden" name="next" value={data.oauthNext} />
				{/if}
				<div class="field">
					<label for="email">{m.login_email_label()}</label>
					<input
						id="email"
						type="email"
						name="email"
						data-testid="login-email"
						bind:value={email}
						placeholder={m.login_email_placeholder()}
						autocomplete="email"
						required
						aria-invalid={form?.error || form?.ssoError ? 'true' : undefined}
						aria-describedby={form?.error
							? 'email-error'
							: form?.ssoError
								? 'sso-error'
								: undefined}
					/>
					{#if form?.error}
						<span id="email-error" class="field-error" role="alert">{form.error}</span>
					{/if}
					{#if form?.ssoError}
						<span id="sso-error" class="field-error" role="alert">{form.ssoError}</span>
					{/if}
				</div>

				<button
					type="submit"
					class="btn-primary"
					data-testid="login-submit"
					disabled={isSubmitting || data.mailSignIn === 'unconfigured'}
				>
					{isSubmitting ? m.login_submitting() : m.login_submit()}
				</button>

				{#if data.hasTeamSso}
					<button
						type="submit"
						class="btn-oauth btn-oauth-secondary btn-company-sso"
						formaction="?/checkSso"
						data-testid="login-company-sso"
						disabled={isSubmitting}
					>
						{m.login_continue_company_sso()}
					</button>
				{/if}
			</form>
		{/if}
	</div>
</main>

<style>
	.auth-page {
		display: flex;
		align-items: center;
		justify-content: center;
		min-height: 100dvh;
		padding: var(--space-6);
		background: var(--color-bg-secondary);
	}

	.auth-card {
		width: 100%;
		max-width: 400px;
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-xl);
		padding: var(--space-10) var(--space-8);
		box-shadow: var(--shadow-md);
	}

	.logo {
		margin-bottom: var(--space-6);
	}

	h1 {
		font-size: var(--text-2xl);
		margin-bottom: var(--space-2);
	}

	.subtitle {
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
		margin-bottom: var(--space-6);
	}

	.oauth-error {
		padding: var(--space-3) var(--space-4);
		margin-bottom: var(--space-4);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-danger);
		background: color-mix(in srgb, var(--color-danger) 12%, transparent);
		color: var(--color-danger);
		font-size: var(--text-sm);
	}

	.oauth-actions {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		margin-bottom: var(--space-4);
	}

	.btn-oauth {
		display: flex;
		align-items: center;
		justify-content: center;
		min-height: 44px;
		width: 100%;
		padding: var(--space-3) var(--space-4);
		border-radius: var(--radius-md);
		font-size: var(--text-base);
		font-weight: var(--font-weight-medium);
		text-decoration: none;
		text-align: center;
		background: var(--color-bg);
		color: var(--color-text);
		border: 1px solid var(--color-border-strong);
		transition:
			background var(--transition-fast),
			border-color var(--transition-fast);

		&:hover {
			background: var(--color-bg-secondary);
			border-color: var(--color-accent);
		}

		&:focus-visible {
			outline: none;
			box-shadow: 0 0 0 3px var(--color-accent-subtle);
		}
	}

	.btn-oauth-secondary {
		font-size: var(--text-sm);
	}

	.btn-company-sso {
		margin-top: var(--space-3);
	}

	.divider {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		margin: var(--space-6) 0;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		text-transform: uppercase;
		letter-spacing: 0.04em;

		&::before,
		&::after {
			content: '';
			flex: 1;
			height: 1px;
			background: var(--color-border);
		}

		span {
			flex-shrink: 0;
		}
	}

	.field {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		margin-bottom: var(--space-4);
	}

	label {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
	}

	input[type='email'] {
		width: 100%;
		padding: var(--space-3) var(--space-4);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		background: var(--color-bg);
		color: var(--color-text);
		font-size: var(--text-base);
		transition: border-color var(--transition-fast);

		&:focus {
			outline: none;
			border-color: var(--color-accent);
			box-shadow: 0 0 0 3px var(--color-accent-subtle);
		}

		&[aria-invalid='true'] {
			border-color: var(--color-danger);
		}
	}

	.field-error {
		font-size: var(--text-xs);
		color: var(--color-danger);
	}

	.btn-primary {
		width: 100%;
		padding: var(--space-3) var(--space-4);
		background: var(--color-accent);
		color: var(--color-text-inverse);
		border: none;
		border-radius: var(--radius-md);
		font-size: var(--text-base);
		font-weight: var(--font-weight-medium);
		cursor: pointer;
		transition:
			background var(--transition-fast),
			opacity var(--transition-fast);

		&:hover:not(:disabled) {
			background: var(--color-accent-hover);
		}

		&:disabled {
			opacity: 0.6;
			cursor: not-allowed;
		}
	}

	.success-message {
		display: flex;
		align-items: flex-start;
		gap: var(--space-3);
		padding: var(--space-4);
		background: var(--color-success-subtle);
		border: 1px solid var(--color-success);
		border-radius: var(--radius-md);
		font-size: var(--text-sm);

		p {
			margin-top: var(--space-1);
			color: var(--color-text-secondary);
		}
	}
</style>
