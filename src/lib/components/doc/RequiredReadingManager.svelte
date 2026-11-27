<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { invalidate } from '$app/navigation';
	import { toast } from '#lib/stores/toast.svelte.ts';
	import { showGamificationToasts } from '#lib/utils/api.ts';
	import Modal from '#lib/components/ui/Modal.svelte';

	// Shapes mirror the loader payload (data.requiredDocStatus / .requiredDocAssignment).
	interface RequiredDocStatus {
		isRequired?: boolean;
		completed?: boolean;
		requiredDocumentId?: string | null;
		dueDate?: string | Date | null;
	}
	interface RequiredDocAssignment {
		scope: string;
		groups: { name: string }[];
		dueDate?: string | Date | null;
	}
	interface Group {
		id: string;
		name: string;
	}

	interface Props {
		documentId: string;
		/** Viewer's own required-reading status for this document (drives the banner). */
		status?: RequiredDocStatus | null;
		/** Admin-facing record that this document IS required reading (drives the badge). */
		assignment?: RequiredDocAssignment | null;
		/** Groups available when scoping an assignment to specific groups. */
		groups?: Group[];
		/** Holds the `settings.required_reading` capability (gates badge + assign modal). */
		isAdmin: boolean;
		/** Two-way: the actions-menu trigger opens the assign modal. */
		assignOpen?: boolean;
	}

	let {
		documentId,
		status = null,
		assignment = null,
		groups = [],
		isAdmin,
		assignOpen = $bindable(false),
	}: Props = $props();

	let scope = $state<'team' | 'group'>('team');
	let groupIds = $state<string[]>([]);
	let deadline = $state('');
	let note = $state('');
	let submitting = $state(false);
	// Optimistic override so the acknowledge banner disappears immediately on
	// completion, before the loader refreshes.
	let bannerCompleted = $state(false);
	let bannerSubmitting = $state(false);

	const showBanner = $derived(status?.isRequired && !status?.completed && !bannerCompleted);

	const assignmentScopeLabel = $derived.by(() => {
		if (!assignment) return null;
		if (assignment.scope === 'group' && assignment.groups.length > 0)
			return m.req_read_scope_group({
				name: assignment.groups.map((g) => g.name).join(', '),
			});
		return m.req_read_scope_team();
	});

	// The optimistic `bannerCompleted` flag is reset on document switch by a
	// `{#key data.document.id}` wrapper in the page (fresh mount → fresh state),
	// which keeps this component free of a documentId-change effect.

	async function complete() {
		if (!status?.requiredDocumentId) return;
		bannerSubmitting = true;
		try {
			const res = await fetch('/api/requiredDocuments.complete', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ requiredDocumentId: status.requiredDocumentId }),
			});
			const json = await res.json();
			if (json.ok) {
				bannerCompleted = true;
				toast.success(m.req_read_banner_done());
				showGamificationToasts(json);
			}
		} finally {
			bannerSubmitting = false;
		}
	}

	async function assign() {
		submitting = true;
		try {
			const res = await fetch('/api/requiredDocuments.create', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				// `<input type="datetime-local">` yields a naive local-time string
				// (e.g. "2026-05-30T14:30"); the server's Zod schema needs strict ISO
				// 8601 UTC, so convert via Date to resolve the local timezone first.
				body: JSON.stringify({
					documentId,
					scope,
					groupIds: scope === 'group' ? groupIds : [],
					dueDate: deadline ? new Date(deadline).toISOString() : null,
					note: note || null,
				}),
			});
			const json = await res.json();
			if (json.ok) {
				toast.success(m.req_read_assign_success());
				assignOpen = false;
				// Refresh the loader so requiredDocStatus reflects the new assignment
				// immediately — otherwise the acknowledge banner never appears and a
				// re-submit hits the unique constraint (409 already-required).
				bannerCompleted = false;
				await invalidate('app:document');
			} else {
				toast.error(json.error ?? m.req_read_assign_error());
			}
		} catch {
			toast.error(m.req_read_assign_error());
		} finally {
			submitting = false;
		}
	}
</script>

{#if showBanner}
	<div class="req-banner" role="alert">
		<svg
			width="16"
			height="16"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			aria-hidden="true"
		>
			<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" /><path
				d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"
			/>
		</svg>
		<span class="req-banner-text">{m.req_read_banner_text()}</span>
		{#if status?.dueDate}
			{@const due = new Date(status.dueDate)}
			{@const isOverdue = due.getTime() < Date.now()}
			<span class="req-banner-due" class:req-banner-due--overdue={isOverdue}>
				{isOverdue ? m.req_read_overdue() : due.toLocaleDateString()}
			</span>
		{/if}
		<button class="req-banner-btn" disabled={bannerSubmitting} onclick={complete}>
			{m.req_read_banner_button()}
		</button>
	</div>
{/if}

{#if isAdmin && assignment && !showBanner}
	<div class="req-admin-badge">
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			aria-hidden="true"
		>
			<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" /><path
				d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"
			/>
		</svg>
		<span>{m.req_read_doc_badge_for({ scope: assignmentScopeLabel ?? '' })}</span>
		{#if assignment.dueDate}
			{@const due = new Date(assignment.dueDate)}
			<span class="req-admin-badge-due">{due.toLocaleDateString()}</span>
		{/if}
	</div>
{/if}

<Modal open={assignOpen} title={m.req_read_assign_title()} onclose={() => (assignOpen = false)}>
	{#snippet children()}
		<div class="req-read-form">
			<div class="form-field">
				<label for="rr-scope" class="form-label">{m.req_read_assign_scope()}</label>
				<select id="rr-scope" class="form-select" bind:value={scope}>
					<option value="team">{m.req_read_assign_scope_team()}</option>
					<option value="group">{m.req_read_assign_scope_group()}</option>
				</select>
			</div>
			{#if scope === 'group'}
				<div class="form-field">
					<span class="form-label">{m.req_read_assign_group()}</span>
					<div class="req-read-group-list">
						{#each groups as g (g.id)}
							<label class="req-read-group-option">
								<input type="checkbox" bind:group={groupIds} value={g.id} />
								<span>{g.name}</span>
							</label>
						{/each}
					</div>
				</div>
			{/if}
			<div class="form-field">
				<label for="rr-deadline" class="form-label">{m.req_read_assign_deadline()}</label>
				<input
					id="rr-deadline"
					type="datetime-local"
					class="form-input"
					bind:value={deadline}
				/>
			</div>
			<div class="form-field">
				<label for="rr-note" class="form-label">{m.req_read_assign_note()}</label>
				<input
					id="rr-note"
					type="text"
					class="form-input"
					maxlength="500"
					placeholder={m.req_read_assign_note_placeholder()}
					bind:value={note}
				/>
			</div>
		</div>
	{/snippet}
	{#snippet actions()}
		<button class="btn-cancel" onclick={() => (assignOpen = false)}>
			{m.req_read_assign_cancel()}
		</button>
		<button
			class="btn-confirm"
			disabled={submitting || (scope === 'group' && groupIds.length === 0)}
			onclick={assign}
		>
			{m.req_read_assign_save()}
		</button>
	{/snippet}
</Modal>

<style>
	/* Required-reading banner + badge */
	.req-banner {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: var(--space-3);
		padding: var(--space-3) var(--space-4);
		background: color-mix(in srgb, var(--color-accent) 8%, transparent);
		border: 1px solid color-mix(in srgb, var(--color-accent) 30%, transparent);
		border-radius: var(--radius-md);
		/* Horizontal gutter comes from the .doc-required-reading wrapper (page);
		   a touch more breathing room above + below than the rest. */
		margin: var(--space-5) 0;
		color: var(--color-accent);
	}

	.req-banner-text {
		font-size: var(--text-sm);
		font-weight: 500;
		flex: 1;
		min-width: 0;
	}

	.req-admin-badge {
		/* Full-width bar (not a pill) so it spans the same width as the
		   subdocuments container; horizontal gutter comes from the wrapper. */
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3);
		margin: var(--space-5) 0;
		background: var(--color-surface-2, color-mix(in srgb, var(--color-text) 5%, transparent));
		border: 1px solid color-mix(in srgb, var(--color-text) 12%, transparent);
		border-radius: var(--radius-md);
		color: var(--color-text-secondary, var(--color-text));
		font-size: var(--text-xs);
		font-weight: 500;
	}

	.req-admin-badge-due {
		color: var(--color-text-tertiary, var(--color-text-secondary));
		font-weight: 400;
	}

	.req-banner-due {
		font-size: 11px;
		font-weight: 600;
		padding: 2px 8px;
		border-radius: 999px;
		background: color-mix(in srgb, var(--color-accent) 12%, transparent);
		white-space: nowrap;
	}

	.req-banner-due--overdue {
		background: color-mix(in srgb, var(--color-danger) 12%, transparent);
		color: var(--color-danger);
	}

	.req-banner-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-height: var(--touch-target);
		padding: var(--space-2) var(--space-4);
		border: none;
		border-radius: var(--radius-md);
		background: var(--color-accent);
		color: #fff;
		font-size: var(--text-sm);
		font-weight: var(--font-weight-semibold);
		font-family: inherit;
		cursor: pointer;
		white-space: nowrap;
		transition: opacity var(--transition-fast);

		&:hover {
			opacity: 0.9;
		}
		&:disabled {
			opacity: 0.5;
			cursor: not-allowed;
		}
	}

	@media (max-width: 767px) {
		.req-banner {
			margin: 0 var(--space-2) var(--space-2);
		}
	}

	/* Assign-modal form */
	.req-read-form {
		display: flex;
		flex-direction: column;
		gap: var(--space-4, 16px);
	}

	.req-read-group-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-1, 4px);
		max-height: 180px;
		overflow-y: auto;
		padding: var(--space-2, 8px);
		border: 1px solid
			var(--color-border, color-mix(in srgb, var(--color-text) 12%, transparent));
		border-radius: var(--radius-md, 8px);
	}

	.req-read-group-option {
		display: flex;
		align-items: center;
		gap: var(--space-2, 8px);
		font-size: var(--text-sm);
		cursor: pointer;
	}

	/* Generic form styles — duplicated from the page's move modal (scoped styles
	   can't be shared). Consolidate into a shared forms stylesheet when the move
	   modal is also extracted. */
	.form-field {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.form-label {
		font-size: 13px;
		font-weight: 500;
		color: var(--color-text-secondary, #6b7280);
	}

	.form-input {
		height: 36px;
		padding: 0 10px;
		border: 1px solid var(--color-border, #e5e7eb);
		border-radius: var(--radius-sm, 6px);
		background: var(--color-bg, #fff);
		color: var(--color-text, #1a1a1a);
		font-size: 14px;
		font-family: inherit;
		outline: none;

		&:focus {
			border-color: var(--color-accent);
		}
	}
</style>
