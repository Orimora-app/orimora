<script lang="ts">
	import { browser } from '$app/env';
	import { embedUrlDialog } from '#lib/stores/embed-url-dialog.svelte.ts';
	import { linkUrlDialog } from '#lib/stores/link-url-dialog.svelte.ts';
	import * as m from '#lib/paraglide/messages.js';

	let embedDlgEl: HTMLDialogElement | undefined = $state();
	let embedField = $state('');
	let linkDlgEl: HTMLDialogElement | undefined = $state();
	let linkField = $state('');
	let linkUnfurlLoading = $state(false);
	let linkDialogOpen = $state(false);
	let linkUnfurl = $state<{
		title: string | null;
		description: string | null;
		image: string | null;
		siteName: string | null;
	} | null>(null);

	// Read dialog flags synchronously so Svelte tracks store state (reads inside queueMicrotask are not tracked).
	$effect(() => {
		if (!browser) return;
		const embedOpen = embedUrlDialog.isOpen;
		void embedDlgEl;
		queueMicrotask(() => {
			const el = embedDlgEl;
			if (!el) return;
			if (embedOpen && !el.open) {
				embedField = '';
				el.showModal();
				requestAnimationFrame(() => {
					const input = el.querySelector<HTMLInputElement>('[data-embed-url-input]');
					input?.focus();
				});
			}
			if (!embedOpen && el.open) {
				el.close();
			}
		});
	});

	$effect(() => {
		if (!browser) return;
		const linkOpen = linkUrlDialog.isOpen;
		const linkInitial = linkUrlDialog.initialHref;
		void linkDlgEl;
		queueMicrotask(() => {
			const el = linkDlgEl;
			if (!el) return;
			if (linkOpen && !el.open) {
				linkField = linkInitial;
				linkUnfurl = null;
				el.showModal();
				requestAnimationFrame(() => {
					const input = el.querySelector<HTMLInputElement>('[data-link-url-input]');
					input?.focus();
				});
			}
			if (!linkOpen && el.open) {
				linkUnfurl = null;
				el.close();
			}
		});
	});

	$effect(() => {
		if (!browser) return;
		const open = linkDialogOpen;
		const url = linkField.trim();
		if (!open) {
			linkUnfurlLoading = false;
			return;
		}
		if (!/^https:\/\//i.test(url)) {
			linkUnfurl = null;
			linkUnfurlLoading = false;
			return;
		}
		let cancelled = false;
		linkUnfurlLoading = true;
		const timer = setTimeout(async () => {
			try {
				const res = await fetch('/api/urls.unfurl', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ url }),
				});
				const j = (await res.json()) as {
					ok?: boolean;
					data?: {
						title: string | null;
						description: string | null;
						image: string | null;
						siteName: string | null;
					};
				};

				if (cancelled) return;
				if (j.ok && j.data) {
					linkUnfurl = {
						title: j.data.title,
						description: j.data.description,
						image: j.data.image,
						siteName: j.data.siteName,
					};
				} else {
					linkUnfurl = null;
				}
			} catch {
				if (!cancelled) linkUnfurl = null;
			} finally {
				if (!cancelled) linkUnfurlLoading = false;
			}
		}, 450);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	});
</script>

<dialog
	bind:this={embedDlgEl}
	class="embed-url-dialog"
	aria-labelledby="embed-url-dialog-title"
	onclose={() => embedUrlDialog.complete(null)}
>
	<form
		class="embed-url-dialog__form"
		onsubmit={(e) => {
			e.preventDefault();
			embedUrlDialog.complete(embedField.trim() || null);
		}}
	>
		<h2 id="embed-url-dialog-title" class="embed-url-dialog__title">
			{m.editor_dialog_embed_title()}
		</h2>
		<p class="embed-url-dialog__hint">{m.editor_dialog_embed_hint()}</p>
		<label class="embed-url-dialog__label" for="embed-url-field">
			{m.editor_dialog_url_label()}
		</label>
		<input
			id="embed-url-field"
			type="url"
			class="embed-url-dialog__input"
			placeholder={m.editor_dialog_url_placeholder()}
			autocomplete="off"
			data-embed-url-input
			bind:value={embedField}
		/>
		<div class="embed-url-dialog__actions">
			<button
				type="button"
				class="embed-url-dialog__btn embed-url-dialog__btn--ghost"
				onclick={() => embedUrlDialog.complete(null)}
			>
				{m.cancel()}
			</button>
			<button type="submit" class="embed-url-dialog__btn embed-url-dialog__btn--primary">
				{m.editor_dialog_insert()}
			</button>
		</div>
	</form>
</dialog>

<dialog
	bind:this={linkDlgEl}
	class="embed-url-dialog"
	aria-labelledby="link-url-dialog-title"
	ontoggle={(e) => {
		linkDialogOpen = (e.currentTarget as HTMLDialogElement).open;
	}}
	onclose={() => linkUrlDialog.complete(null)}
>
	<form
		class="embed-url-dialog__form"
		onsubmit={(e) => {
			e.preventDefault();
			const t = linkField.trim();
			linkUrlDialog.complete(t);
		}}
	>
		<h2 id="link-url-dialog-title" class="embed-url-dialog__title">
			{m.editor_dialog_link_title()}
		</h2>
		<p class="embed-url-dialog__hint">{m.editor_dialog_link_hint()}</p>
		<label class="embed-url-dialog__label" for="link-url-field">
			{m.editor_dialog_url_label()}
		</label>
		<input
			id="link-url-field"
			type="text"
			class="embed-url-dialog__input"
			placeholder={m.editor_dialog_url_placeholder()}
			autocomplete="off"
			spellcheck="false"
			data-link-url-input
			bind:value={linkField}
		/>
		{#if linkUnfurlLoading}
			<p class="link-unfurl link-unfurl--muted" aria-live="polite">
				{m.editor_dialog_link_preview_loading()}
			</p>
		{:else if linkUnfurl && (linkUnfurl.title || linkUnfurl.description)}
			<div class="link-unfurl" aria-live="polite">
				{#if linkUnfurl.image}
					<img
						class="link-unfurl__img"
						src={linkUnfurl.image}
						alt=""
						width="120"
						height="63"
						loading="lazy"
					/>
				{/if}
				<div class="link-unfurl__text">
					{#if linkUnfurl.siteName}
						<span class="link-unfurl__site">{linkUnfurl.siteName}</span>
					{/if}
					{#if linkUnfurl.title}
						<strong class="link-unfurl__title">{linkUnfurl.title}</strong>
					{/if}
					{#if linkUnfurl.description}
						<p class="link-unfurl__desc">{linkUnfurl.description}</p>
					{/if}
				</div>
			</div>
		{/if}
		<div class="embed-url-dialog__actions">
			<button
				type="button"
				class="embed-url-dialog__btn embed-url-dialog__btn--ghost"
				onclick={() => linkUrlDialog.complete(null)}
			>
				{m.cancel()}
			</button>
			<button type="submit" class="embed-url-dialog__btn embed-url-dialog__btn--primary">
				{m.editor_dialog_apply()}
			</button>
		</div>
	</form>
</dialog>

<style>
	.embed-url-dialog {
		max-width: calc(100vw - 2rem);
		width: min(420px, 100%);
		padding: 0;
		border: 1px solid var(--border, #e5e7eb);
		border-radius: var(--radius-lg, 8px);
		background: var(--bg-surface, #fff);
		color: var(--text-primary, #1a1a1a);
		box-shadow: var(--shadow-lg, 0 8px 24px rgba(0, 0, 0, 0.12));
	}

	.embed-url-dialog::backdrop {
		background: rgba(0, 0, 0, 0.45);
	}

	.embed-url-dialog__form {
		padding: var(--space-5, 20px);
		display: flex;
		flex-direction: column;
		gap: var(--space-3, 12px);
	}

	.embed-url-dialog__title {
		margin: 0;
		font-size: var(--text-lg, 1.05rem);
		font-weight: var(--font-weight-semibold, 600);
	}

	.embed-url-dialog__hint {
		margin: 0;
		font-size: var(--text-sm, 14px);
		color: var(--text-secondary, #6b7280);
	}

	.embed-url-dialog__label {
		font-size: var(--text-sm, 14px);
		font-weight: var(--font-weight-medium, 500);
	}

	.embed-url-dialog__input {
		width: 100%;
		min-height: var(--touch-target);
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--border, #e5e7eb);
		border-radius: var(--radius-md, 6px);
		font-size: var(--text-base, 15px);
		font-family: inherit;
		background: var(--bg-surface, #fff);
		color: var(--text-primary, #1a1a1a);
		box-sizing: border-box;
	}

	.link-unfurl {
		display: flex;
		gap: var(--space-3);
		margin-top: var(--space-3);
		padding: var(--space-3);
		border: 1px solid var(--border, #e5e7eb);
		border-radius: var(--radius-md, 6px);
		background: var(--color-bg-secondary, #f6f7f8);
		max-width: 100%;
	}

	.link-unfurl--muted {
		margin-top: var(--space-2);
		font-size: var(--text-sm, 13px);
		color: var(--color-text-tertiary, #6b7280);
	}

	.link-unfurl__img {
		flex-shrink: 0;
		width: 120px;
		height: auto;
		max-height: 72px;
		object-fit: cover;
		border-radius: var(--radius-sm, 4px);
	}

	.link-unfurl__text {
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.link-unfurl__site {
		font-size: 11px;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--color-text-tertiary, #6b7280);
	}

	.link-unfurl__title {
		font-size: var(--text-sm, 14px);
		font-weight: var(--font-weight-semibold, 600);
	}

	.link-unfurl__desc {
		margin: 0;
		font-size: 12px;
		color: var(--color-text-secondary, #4b5563);
		line-height: 1.4;
		display: -webkit-box;
		-webkit-line-clamp: 3;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}

	.embed-url-dialog__actions {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: var(--space-2);
		margin-top: var(--space-2);
	}

	.embed-url-dialog__btn {
		min-height: var(--touch-target);
		min-width: var(--touch-target);
		padding: 0 var(--space-4);
		border-radius: var(--radius-md, 6px);
		font-size: var(--text-sm, 14px);
		font-weight: var(--font-weight-medium, 500);
		cursor: pointer;
		border: 1px solid transparent;
		font-family: inherit;
	}

	.embed-url-dialog__btn--ghost {
		background: transparent;
		border-color: var(--border, #e5e7eb);
		color: var(--text-primary, #1a1a1a);
	}

	.embed-url-dialog__btn--primary {
		background: var(--accent, #3b82f6);
		color: var(--color-text-inverse, #fff);
		border-color: var(--accent, #3b82f6);
	}

	@media (max-width: 767px) {
		.embed-url-dialog {
			width: 100%;
			max-width: none;
			margin: auto 0 0;
			border-radius: var(--radius-lg, 8px) var(--radius-lg, 8px) 0 0;
			padding-bottom: env(safe-area-inset-bottom, 0);
		}
	}
</style>
