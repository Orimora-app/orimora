<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { apiPost } from '#lib/utils/api.ts';
	import { tour } from '#lib/stores/tour.svelte.ts';
	import { createDocumentAndOpen } from './new-document';
	import type {
		GettingStartedStep,
		GettingStartedStepId,
	} from '#lib/server/services/getting-started.ts';

	interface Props {
		steps: GettingStartedStep[];
		/** Collection a first document is created in; `null` when none exists yet. */
		collectionId: string | null;
	}

	interface StepCopy {
		title: () => string;
		description: () => string;
		action: () => string;
		/** Page the step leads to; the document and tour steps act in place. */
		href?: string;
	}

	let { steps, collectionId }: Props = $props();
	let hidden = $state(false);
	let creating = $state(false);

	const COPY: Record<GettingStartedStepId, StepCopy> = {
		structure: {
			title: m.getting_started_structure_title,
			description: m.getting_started_structure_desc,
			action: m.getting_started_structure_action,
			href: '/setup/structure',
		},
		document: {
			title: m.getting_started_document_title,
			description: m.getting_started_document_desc,
			action: m.getting_started_document_action,
		},
		ai: {
			title: m.getting_started_ai_title,
			description: m.getting_started_ai_desc,
			action: m.getting_started_ai_action,
			href: '/settings/ai',
		},
		passkey: {
			title: m.getting_started_passkey_title,
			description: m.getting_started_passkey_desc,
			action: m.getting_started_passkey_action,
			href: '/settings/security',
		},
		connect: {
			title: m.getting_started_connect_title,
			description: m.getting_started_connect_desc,
			action: m.getting_started_connect_action,
			href: '/settings/developers',
		},
		appearance: {
			title: m.getting_started_appearance_title,
			description: m.getting_started_appearance_desc,
			action: m.getting_started_appearance_action,
			href: '/settings/theme',
		},
		invite: {
			title: m.getting_started_invite_title,
			description: m.getting_started_invite_desc,
			action: m.getting_started_invite_action,
			href: '/settings/members',
		},
		tour: {
			title: m.getting_started_tour_title,
			description: m.getting_started_tour_desc,
			action: m.getting_started_tour_action,
		},
	};

	const doneCount = $derived(steps.filter((step) => step.done).length);

	async function hide() {
		hidden = true;
		try {
			await apiPost('/api/users.preferences', { gettingStartedDismissed: true });
		} catch {
			// Offline or a failed write: the list shows again on the next visit.
		}
	}

	async function createDocument() {
		if (!collectionId || creating) return;
		creating = true;
		await createDocumentAndOpen(collectionId);
		creating = false;
	}
</script>

{#if !hidden}
	<section class="getting-started" aria-labelledby="getting-started-title">
		<header class="head">
			<div>
				<h2 id="getting-started-title">{m.getting_started_title()}</h2>
				<p class="intro">{m.getting_started_intro()}</p>
			</div>
			<button
				type="button"
				class="hide"
				onclick={hide}
				aria-label={m.getting_started_hide_label()}
			>
				{m.getting_started_hide()}
			</button>
		</header>

		<div
			class="progress"
			role="progressbar"
			aria-valuemin={0}
			aria-valuemax={steps.length}
			aria-valuenow={doneCount}
			aria-label={m.getting_started_progress({
				done: String(doneCount),
				total: String(steps.length),
			})}
		>
			<span class="progress-bar" style:--progress={doneCount / steps.length}></span>
		</div>
		<p class="progress-label">
			{m.getting_started_progress({ done: String(doneCount), total: String(steps.length) })}
		</p>

		<ul class="steps" role="list">
			{#each steps as step (step.id)}
				{@const copy = COPY[step.id]}
				<li class={['step', step.done && 'step--done']}>
					<span class="check" aria-hidden="true">
						{#if step.done}
							<svg width="12" height="12" viewBox="0 0 16 16" fill="none">
								<path
									d="M3.5 8.5L6.5 11.5L12.5 4.5"
									stroke="currentColor"
									stroke-width="2"
									stroke-linecap="round"
									stroke-linejoin="round"
								/>
							</svg>
						{/if}
					</span>
					<div class="step-text">
						<span class="step-title">
							{copy.title()}
							{#if step.done}<span class="sr-only">
									({m.getting_started_done()})
								</span>{/if}
						</span>
						<span class="step-desc">{copy.description()}</span>
					</div>
					{#if !step.done}
						{#if copy.href}
							<a class="step-action" href={copy.href}>{copy.action()}</a>
						{:else if step.id === 'tour'}
							<button type="button" class="step-action" onclick={() => tour.start()}>
								{copy.action()}
							</button>
						{:else if collectionId}
							<button
								type="button"
								class="step-action"
								onclick={createDocument}
								disabled={creating}
							>
								{copy.action()}
							</button>
						{/if}
					{/if}
				</li>
			{/each}
		</ul>
	</section>
{/if}

<style>
	.getting-started {
		margin-bottom: var(--space-8);
		padding: var(--space-5);
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
	}

	.head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: var(--space-4);
	}

	h2 {
		margin: 0;
		font-size: var(--text-lg);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}

	.intro {
		margin: var(--space-1) 0 0;
		max-width: 56ch;
		font-size: var(--text-sm);
		line-height: 1.5;
		color: var(--color-text-secondary);
	}

	.hide {
		flex-shrink: 0;
		min-height: var(--touch-target);
		margin: calc(var(--space-2) * -1) calc(var(--space-2) * -1) 0 0;
		padding: 0 var(--space-3);
		border: none;
		border-radius: var(--radius-sm);
		background: transparent;
		color: var(--color-text-secondary);
		font: inherit;
		font-size: var(--text-sm);
		cursor: pointer;
	}

	.hide:hover {
		background: var(--color-bg-secondary);
		color: var(--color-text);
	}

	.progress {
		height: 4px;
		margin-top: var(--space-4);
		border-radius: 999px;
		background: var(--color-bg-secondary);
		overflow: clip;
	}

	.progress-bar {
		display: block;
		height: 100%;
		width: calc(var(--progress) * 100%);
		border-radius: inherit;
		background: var(--color-accent);
		transition: width var(--transition-base);
	}

	.progress-label {
		margin: var(--space-2) 0 0;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}

	.steps {
		display: flex;
		flex-direction: column;
		margin: var(--space-3) 0 0;
		padding: 0;
		list-style: none;
	}

	.step {
		display: grid;
		grid-template-columns: auto 1fr;
		align-items: center;
		gap: var(--space-2) var(--space-3);
		padding-block: var(--space-3);
		border-top: 1px solid var(--color-border);
	}

	.check {
		display: grid;
		place-items: center;
		width: 20px;
		height: 20px;
		border: 1.5px solid var(--color-border-strong, var(--color-border));
		border-radius: 50%;
		color: var(--color-text-inverse);
	}

	.step--done .check {
		border-color: var(--color-success);
		background: var(--color-success);
	}

	.step-text {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}

	.step-title {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text);
	}

	.step--done .step-title {
		color: var(--color-text-secondary);
	}

	.step-desc {
		font-size: var(--text-xs);
		line-height: 1.45;
		color: var(--color-text-secondary);
	}

	.step-action {
		grid-column: 2;
		justify-self: start;
		display: inline-flex;
		align-items: center;
		min-height: var(--touch-target);
		padding: 0 var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-sm);
		background: transparent;
		color: var(--color-text);
		font: inherit;
		font-size: var(--text-sm);
		text-decoration: none;
		white-space: nowrap;
		cursor: pointer;
	}

	.step-action:hover:not(:disabled) {
		background: var(--color-bg-secondary);
	}

	.step-action:disabled {
		opacity: 0.6;
		cursor: default;
	}

	.step-action:focus-visible,
	.hide:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}

	@media (min-width: 480px) {
		.step {
			grid-template-columns: auto 1fr auto;
		}

		.step-action {
			grid-column: 3;
			min-height: 36px;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.progress-bar {
			transition: none;
		}
	}
</style>
