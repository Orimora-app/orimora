<script lang="ts">
	import { onMount } from 'svelte';
	import * as m from '$lib/paraglide/messages.js';

	interface CommentRow {
		id: string;
		documentId: string;
		parentCommentId: string | null;
		content: string;
		resolvedAt: Date | string | null;
		/** F-05-003: tombstone marker for root comments whose author deleted them while replies still exist. */
		deletedAt: Date | string | null;
		createdAt: Date | string;
		updatedAt: Date | string;
		createdById: string;
		authorName: string | null;
		authorEmail: string | null;
	}

	interface Thread {
		root: CommentRow;
		replies: CommentRow[];
	}

	interface Props {
		documentId: string;
		currentUserId: string;
		/** Set when a comment mark was applied in the editor but not yet persisted. */
		pendingComment?: { commentId: string; anchorText: string } | null;
		onCancelPending?: () => void;
		/** When set, the panel scrolls to this comment thread and highlights it briefly. */
		scrollToCommentId?: string | null;
		/** Called after a root comment is deleted so the parent can remove the editor mark. */
		onDeleteMark?: (commentId: string) => void;
	}

	let {
		documentId,
		currentUserId,
		pendingComment = null,
		onCancelPending,
		scrollToCommentId = null,
		onDeleteMark,
	}: Props = $props();

	let rows = $state<CommentRow[]>([]);
	let loading = $state(true);
	let error = $state<string | null>(null);

	// New comment / reply drafts
	let pendingDraft = $state('');
	let pendingSubmitting = $state(false);

	// Reply state: commentId of the thread being replied to
	let replyingTo = $state<string | null>(null);
	let replyDrafts = $state<Record<string, string>>({});
	let replySubmitting = $state<Record<string, boolean>>({});

	// Edit state
	let editingId = $state<string | null>(null);
	let editDraft = $state('');
	let editSubmitting = $state(false);

	// Open context menus
	let openMenuId = $state<string | null>(null);

	// Show resolved threads toggle
	let showResolved = $state(false);

	const threads = $derived.by(() => {
		const roots = rows.filter((r) => !r.parentCommentId);
		return roots.map((root) => ({
			root,
			replies: rows.filter((r) => r.parentCommentId === root.id),
		})) satisfies Thread[];
	});

	const visibleThreads = $derived(
		showResolved ? threads : threads.filter((t) => !t.root.resolvedAt)
	);

	const resolvedCount = $derived(threads.filter((t) => t.root.resolvedAt).length);

	async function loadComments() {
		loading = true;
		error = null;
		try {
			const res = await fetch('/api/comments.list', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ documentId }),
			});
			const json = await res.json();
			if (!res.ok) throw new Error(json.error ?? m.comment_error_load());
			rows = json.data ?? json;
		} catch (e) {
			error = e instanceof Error ? e.message : m.comment_unknown_error();
		} finally {
			loading = false;
		}
	}

	async function submitPending() {
		if (!pendingComment || !pendingDraft.trim()) return;
		pendingSubmitting = true;
		try {
			const res = await fetch('/api/comments.create', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					documentId,
					content: pendingDraft.trim(),
					commentId: pendingComment.commentId,
				}),
			});
			const json = await res.json();
			if (!res.ok) throw new Error(json.error ?? m.comment_error_create());
			pendingDraft = '';
			await loadComments();
		} catch (e) {
			error = e instanceof Error ? e.message : m.comment_unknown_error();
		} finally {
			pendingSubmitting = false;
		}
	}

	async function submitReply(parentId: string) {
		const content = replyDrafts[parentId]?.trim();
		if (!content) return;
		replySubmitting = { ...replySubmitting, [parentId]: true };
		try {
			const res = await fetch('/api/comments.create', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ documentId, content, parentCommentId: parentId }),
			});
			const json = await res.json();
			if (!res.ok) throw new Error(json.error ?? m.comment_error_reply());
			replyDrafts = { ...replyDrafts, [parentId]: '' };
			replyingTo = null;
			await loadComments();
		} catch (e) {
			error = e instanceof Error ? e.message : m.comment_unknown_error();
		} finally {
			replySubmitting = { ...replySubmitting, [parentId]: false };
		}
	}

	async function saveEdit() {
		if (!editingId || !editDraft.trim()) return;
		editSubmitting = true;
		try {
			const res = await fetch('/api/comments.update', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ id: editingId, content: editDraft.trim() }),
			});
			const json = await res.json();
			if (!res.ok) throw new Error(json.error ?? m.comment_error_update());
			editingId = null;
			editDraft = '';
			await loadComments();
		} catch (e) {
			error = e instanceof Error ? e.message : m.comment_unknown_error();
		} finally {
			editSubmitting = false;
		}
	}

	async function deleteComment(id: string, isRoot: boolean) {
		openMenuId = null;
		try {
			const res = await fetch('/api/comments.delete', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ id }),
			});
			if (res.ok) {
				if (isRoot) onDeleteMark?.(id);
				await loadComments();
			} else {
				error = m.comment_unknown_error();
			}
		} catch {
			error = m.comment_unknown_error();
		}
	}

	async function toggleResolve(thread: Thread) {
		openMenuId = null;
		const isResolved = !!thread.root.resolvedAt;
		try {
			const res = await fetch('/api/comments.resolve', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ id: thread.root.id, resolved: !isResolved }),
			});
			if (res.ok) {
				await loadComments();
			} else {
				error = m.comment_unknown_error();
			}
		} catch {
			error = m.comment_unknown_error();
		}
	}

	function startEdit(comment: CommentRow) {
		openMenuId = null;
		editingId = comment.id;
		editDraft = comment.content;
	}

	function cancelEdit() {
		editingId = null;
		editDraft = '';
	}

	function cancelPending() {
		pendingDraft = '';
		onCancelPending?.();
	}

	function formatRelativeTime(date: Date | string): string {
		const d = typeof date === 'string' ? new Date(date) : date;
		const diffMs = Date.now() - d.getTime();
		const diffSec = Math.floor(diffMs / 1000);
		if (diffSec < 60) return 'just now';
		const diffMin = Math.floor(diffSec / 60);
		if (diffMin < 60) return `${diffMin}m ago`;
		const diffHr = Math.floor(diffMin / 60);
		if (diffHr < 24) return `${diffHr}h ago`;
		const diffDay = Math.floor(diffHr / 24);
		if (diffDay < 30) return `${diffDay}d ago`;
		return d.toLocaleDateString();
	}

	function getInitial(name: string | null, email: string | null): string {
		const str = name ?? email ?? '?';
		return str.charAt(0).toUpperCase();
	}

	function getDisplayName(name: string | null, email: string | null): string {
		return name ?? email ?? m.comment_unknown_user();
	}

	/**
	 * Keyboard handler for any compose textarea (new comment, edit, reply).
	 *
	 * F-07-005: pre-fix the Escape branch always called `cancelEdit()` which
	 * resets the *edit* state, even when the user was inside a Reply or
	 * Pending-New compose. That leaked draft content silently and confused
	 * the keyboard workflow for screen-reader users. The optional `cancel`
	 * callback lets each call-site supply its own cancel semantics; if
	 * omitted the handler falls back to `cancelEdit` to preserve the
	 * pre-fix behaviour for any caller not yet migrated.
	 */
	function handleKeydown(e: KeyboardEvent, submit: () => void, cancel: () => void = cancelEdit) {
		if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
			e.preventDefault();
			submit();
		}
		if (e.key === 'Escape') {
			e.preventDefault();
			cancel();
		}
	}

	function handleMenuToggle(id: string, e: MouseEvent) {
		e.stopPropagation();
		openMenuId = openMenuId === id ? null : id;
	}

	function handleGlobalClick() {
		openMenuId = null;
	}

	onMount(() => {
		loadComments();
	});

	$effect(() => {
		if (!scrollToCommentId || loading) return;
		const el = document.getElementById(`comment-thread-${scrollToCommentId}`);
		if (!el) return;

		requestAnimationFrame(() => {
			el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
			el.classList.add('comment-thread--flash');
			setTimeout(() => el.classList.remove('comment-thread--flash'), 1500);
		});
	});
</script>

<svelte:window onclick={handleGlobalClick} />

<div class="comment-panel">
	<div class="comment-panel__header">
		<span class="comment-panel__title">{m.comment_title()}</span>
		{#if resolvedCount > 0}
			<button
				class="comment-panel__toggle-resolved"
				onclick={() => (showResolved = !showResolved)}
				type="button"
			>
				{showResolved
					? m.comment_hide_resolved()
					: m.comment_show_resolved({ count: resolvedCount })}
			</button>
		{/if}
	</div>

	{#if loading}
		<div class="comment-panel__state">
			<div class="comment-spinner" aria-label={m.comment_loading()}></div>
		</div>
	{:else if error}
		<div class="comment-panel__state comment-panel__state--error">
			<p>{error}</p>
			<button onclick={loadComments} type="button" class="comment-retry-btn">Retry</button>
		</div>
	{:else}
		<!-- Pending new comment form -->
		{#if pendingComment}
			<div class="comment-thread comment-thread--pending">
				{#if pendingComment.anchorText}
					<blockquote class="comment-anchor-text">{pendingComment.anchorText}</blockquote>
				{/if}
				<div class="comment-compose">
					<textarea
						class="comment-textarea"
						placeholder={m.comment_placeholder_new()}
						aria-label={m.comment_placeholder_new()}
						rows="3"
						bind:value={pendingDraft}
						onkeydown={(e) => handleKeydown(e, submitPending, cancelPending)}
						autofocus
					></textarea>
					<div class="comment-compose__actions">
						<button
							class="comment-btn comment-btn--primary"
							onclick={submitPending}
							disabled={pendingSubmitting || !pendingDraft.trim()}
							type="button"
						>
							{pendingSubmitting ? m.comment_saving() : m.comment_submit()}
						</button>
						<button
							class="comment-btn comment-btn--ghost"
							onclick={cancelPending}
							type="button"
						>
							{m.cancel()}
						</button>
					</div>
				</div>
			</div>
		{/if}

		<!-- Threads -->
		{#each visibleThreads as thread (thread.root.id)}
			<div
				class="comment-thread"
				class:comment-thread--resolved={!!thread.root.resolvedAt}
				id="comment-thread-{thread.root.id}"
			>
				<!-- Root comment -->
				<div class="comment-item">
					<div class="comment-item__meta">
						<div class="comment-avatar" aria-hidden="true">
							{getInitial(thread.root.authorName, thread.root.authorEmail)}
						</div>
						<span class="comment-author"
							>{getDisplayName(thread.root.authorName, thread.root.authorEmail)}</span
						>
						<span
							class="comment-time"
							title={new Date(thread.root.createdAt).toLocaleString()}
						>
							{formatRelativeTime(thread.root.createdAt)}
						</span>
						{#if thread.root.resolvedAt}
							<span class="comment-resolved-badge">{m.comment_resolved_badge()}</span>
						{/if}
						<div class="comment-item__actions">
							<button
								class="comment-action-btn"
								onclick={() => toggleResolve(thread)}
								title={thread.root.resolvedAt
									? m.comment_unresolve()
									: m.comment_mark_resolved()}
								type="button"
								aria-label={thread.root.resolvedAt
									? m.comment_unresolve()
									: m.comment_mark_resolved()}
							>
								<svg
									width="14"
									height="14"
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									stroke-linecap="round"
									aria-hidden="true"
								>
									<polyline points="20 6 9 17 4 12" />
								</svg>
							</button>
							<div class="comment-menu-wrapper">
								<button
									class="comment-action-btn"
									onclick={(e) => handleMenuToggle(thread.root.id, e)}
									title={m.comment_more_options()}
									type="button"
									aria-label={m.comment_more_options()}
									aria-haspopup="menu"
									aria-expanded={openMenuId === thread.root.id}
								>
									<svg
										width="14"
										height="14"
										viewBox="0 0 24 24"
										fill="currentColor"
										aria-hidden="true"
									>
										<circle cx="5" cy="12" r="1.5" /><circle
											cx="12"
											cy="12"
											r="1.5"
										/><circle cx="19" cy="12" r="1.5" />
									</svg>
								</button>
								{#if openMenuId === thread.root.id}
									<div class="comment-menu" role="menu">
										{#if thread.root.createdById === currentUserId && !thread.root.deletedAt}
											<button
												class="comment-menu__item"
												role="menuitem"
												onclick={() => startEdit(thread.root)}
												type="button"
											>
												<svg
													width="12"
													height="12"
													viewBox="0 0 24 24"
													fill="none"
													stroke="currentColor"
													stroke-width="2"
													aria-hidden="true"
													><path
														d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"
													/><path
														d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"
													/></svg
												>
												{m.comment_edit()}
											</button>
										{/if}
										<button
											class="comment-menu__item"
											role="menuitem"
											onclick={() => toggleResolve(thread)}
											type="button"
										>
											<svg
												width="12"
												height="12"
												viewBox="0 0 24 24"
												fill="none"
												stroke="currentColor"
												stroke-width="2"
												aria-hidden="true"
												><polyline points="20 6 9 17 4 12" /></svg
											>
											{thread.root.resolvedAt
												? m.comment_unresolve()
												: m.comment_mark_resolved_menu()}
										</button>
										{#if thread.root.createdById === currentUserId && !thread.root.deletedAt}
											<div class="comment-menu__sep" role="separator"></div>
											<button
												class="comment-menu__item comment-menu__item--danger"
												role="menuitem"
												onclick={() => deleteComment(thread.root.id, true)}
												type="button"
											>
												<svg
													width="12"
													height="12"
													viewBox="0 0 24 24"
													fill="none"
													stroke="currentColor"
													stroke-width="2"
													aria-hidden="true"
													><polyline points="3 6 5 6 21 6" /><path
														d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"
													/></svg
												>
												{m.comment_delete()}
											</button>
										{/if}
									</div>
								{/if}
							</div>
						</div>
					</div>

					{#if editingId === thread.root.id}
						<div class="comment-compose">
							<textarea
								class="comment-textarea"
								aria-label={m.comment_edit()}
								rows="3"
								bind:value={editDraft}
								onkeydown={(e) => handleKeydown(e, saveEdit)}
							></textarea>
							<div class="comment-compose__actions">
								<button
									class="comment-btn comment-btn--primary"
									onclick={saveEdit}
									disabled={editSubmitting || !editDraft.trim()}
									type="button"
								>
									{editSubmitting ? m.comment_saving() : m.comment_save()}
								</button>
								<button
									class="comment-btn comment-btn--ghost"
									onclick={cancelEdit}
									type="button">{m.cancel()}</button
								>
							</div>
						</div>
					{:else if thread.root.deletedAt}
						<p class="comment-body comment-body--deleted" aria-label="deleted comment">
							{m.comment_deleted_placeholder()}
						</p>
					{:else}
						<p class="comment-body">{thread.root.content}</p>
					{/if}
				</div>

				<!-- Replies -->
				{#each thread.replies as reply (reply.id)}
					<div class="comment-item comment-item--reply">
						<div class="comment-item__meta">
							<div class="comment-avatar comment-avatar--sm" aria-hidden="true">
								{getInitial(reply.authorName, reply.authorEmail)}
							</div>
							<span class="comment-author"
								>{getDisplayName(reply.authorName, reply.authorEmail)}</span
							>
							<span
								class="comment-time"
								title={new Date(reply.createdAt).toLocaleString()}
							>
								{formatRelativeTime(reply.createdAt)}
							</span>
							<div class="comment-item__actions">
								<div class="comment-menu-wrapper">
									<button
										class="comment-action-btn"
										onclick={(e) => handleMenuToggle(reply.id, e)}
										title={m.comment_more_options()}
										type="button"
										aria-label={m.comment_more_options()}
										aria-haspopup="menu"
										aria-expanded={openMenuId === reply.id}
									>
										<svg
											width="14"
											height="14"
											viewBox="0 0 24 24"
											fill="currentColor"
											aria-hidden="true"
										>
											<circle cx="5" cy="12" r="1.5" /><circle
												cx="12"
												cy="12"
												r="1.5"
											/><circle cx="19" cy="12" r="1.5" />
										</svg>
									</button>
									{#if openMenuId === reply.id}
										<div class="comment-menu" role="menu">
											{#if reply.createdById === currentUserId}
												<button
													class="comment-menu__item"
													role="menuitem"
													onclick={() => startEdit(reply)}
													type="button"
												>
													<svg
														width="12"
														height="12"
														viewBox="0 0 24 24"
														fill="none"
														stroke="currentColor"
														stroke-width="2"
														aria-hidden="true"
														><path
															d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"
														/><path
															d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"
														/></svg
													>
													{m.comment_edit()}
												</button>
												<div
													class="comment-menu__sep"
													role="separator"
												></div>
												<button
													class="comment-menu__item comment-menu__item--danger"
													role="menuitem"
													onclick={() => deleteComment(reply.id, false)}
													type="button"
												>
													<svg
														width="12"
														height="12"
														viewBox="0 0 24 24"
														fill="none"
														stroke="currentColor"
														stroke-width="2"
														aria-hidden="true"
														><polyline points="3 6 5 6 21 6" /><path
															d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"
														/></svg
													>
													{m.comment_delete()}
												</button>
											{/if}
										</div>
									{/if}
								</div>
							</div>
						</div>

						{#if editingId === reply.id}
							<div class="comment-compose">
								<textarea
									class="comment-textarea"
									aria-label={m.comment_edit()}
									rows="2"
									bind:value={editDraft}
									onkeydown={(e) => handleKeydown(e, saveEdit)}
								></textarea>
								<div class="comment-compose__actions">
									<button
										class="comment-btn comment-btn--primary"
										onclick={saveEdit}
										disabled={editSubmitting || !editDraft.trim()}
										type="button"
									>
										{editSubmitting ? m.comment_saving() : m.comment_save()}
									</button>
									<button
										class="comment-btn comment-btn--ghost"
										onclick={cancelEdit}
										type="button">{m.cancel()}</button
									>
								</div>
							</div>
						{:else}
							<p class="comment-body">{reply.content}</p>
						{/if}
					</div>
				{/each}

				<!-- Reply form -->
				{#if !thread.root.resolvedAt}
					{#if replyingTo === thread.root.id}
						<div class="comment-compose comment-compose--reply">
							<textarea
								class="comment-textarea"
								placeholder={m.comment_placeholder_reply()}
								aria-label={m.comment_placeholder_reply()}
								rows="2"
								bind:value={replyDrafts[thread.root.id]}
								onkeydown={(e) =>
									handleKeydown(
										e,
										() => submitReply(thread.root.id),
										() => {
											replyingTo = null;
										}
									)}
								autofocus
							></textarea>
							<div class="comment-compose__actions">
								<button
									class="comment-btn comment-btn--primary"
									onclick={() => submitReply(thread.root.id)}
									disabled={replySubmitting[thread.root.id] ||
										!replyDrafts[thread.root.id]?.trim()}
									type="button"
								>
									{replySubmitting[thread.root.id]
										? m.comment_sending()
										: m.comment_reply()}
								</button>
								<button
									class="comment-btn comment-btn--ghost"
									onclick={() => {
										replyingTo = null;
									}}
									type="button"
								>
									{m.cancel()}
								</button>
							</div>
						</div>
					{:else}
						<button
							class="comment-reply-trigger"
							onclick={() => {
								replyingTo = thread.root.id;
								replyDrafts[thread.root.id] ??= '';
							}}
							type="button"
						>
							{m.comment_reply()}
						</button>
					{/if}
				{/if}
			</div>
		{/each}

		{#if visibleThreads.length === 0 && !pendingComment}
			<div class="comment-panel__empty">
				<svg
					width="32"
					height="32"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="1.5"
					stroke-linecap="round"
					stroke-linejoin="round"
					aria-hidden="true"
				>
					<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
				</svg>
				<p>{m.comment_empty_title()}</p>
				<p class="comment-panel__empty-hint">{m.comment_empty_hint()}</p>
			</div>
		{/if}
	{/if}
</div>

<style>
	.comment-panel {
		display: flex;
		flex-direction: column;
		gap: 0;
		padding: 0;
	}

	.comment-panel__header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 12px 16px 8px;
		border-bottom: 1px solid var(--border, #e5e7eb);
	}

	.comment-panel__title {
		font-size: 12px;
		font-weight: 600;
		color: var(--text-secondary, #6b7280);
		text-transform: uppercase;
		letter-spacing: 0.05em;
	}

	.comment-panel__toggle-resolved {
		font-size: 11px;
		color: var(--accent, #3b82f6);
		background: none;
		border: none;
		cursor: pointer;
		padding: 2px 4px;
		border-radius: 3px;
	}

	.comment-panel__toggle-resolved:hover {
		background: var(--bg-hover, rgba(0, 0, 0, 0.05));
	}

	.comment-panel__state {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		padding: 32px 16px;
		gap: 8px;
		color: var(--text-secondary, #6b7280);
		font-size: 13px;
	}

	.comment-panel__state--error {
		color: var(--red, #ef4444);
	}

	.comment-panel__empty {
		display: flex;
		flex-direction: column;
		align-items: center;
		padding: 40px 20px 24px;
		gap: 8px;
		color: var(--text-tertiary, #9ca3af);
		text-align: center;
	}

	.comment-panel__empty p {
		margin: 0;
		font-size: 13px;
		font-weight: 500;
		color: var(--text-secondary, #6b7280);
	}

	.comment-panel__empty-hint {
		font-size: 12px !important;
		font-weight: 400 !important;
		color: var(--text-tertiary, #9ca3af) !important;
		line-height: 1.5;
	}

	.comment-spinner {
		width: 20px;
		height: 20px;
		border: 2px solid var(--border, #e5e7eb);
		border-top-color: var(--accent, #3b82f6);
		border-radius: 50%;
		animation: spin 0.7s linear infinite;
	}

	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}

	.comment-retry-btn {
		font-size: 12px;
		padding: 4px 12px;
		border: 1px solid currentColor;
		border-radius: 4px;
		background: none;
		cursor: pointer;
		color: inherit;
	}

	/* Thread */
	.comment-thread {
		border-bottom: 1px solid var(--border, #e5e7eb);
		padding: 12px 16px;
	}

	.comment-thread--resolved {
		opacity: 0.6;
	}

	:global(.comment-thread--flash) {
		animation: comment-flash 1.5s ease-out;
	}

	@keyframes comment-flash {
		0% {
			background: var(--accent-tint, rgba(59, 130, 246, 0.15));
		}
		100% {
			background: transparent;
		}
	}

	.comment-thread--pending {
		background: var(--accent-tint, rgba(59, 130, 246, 0.05));
		border-left: 3px solid var(--accent, #3b82f6);
	}

	.comment-anchor-text {
		font-size: 12px;
		color: var(--text-secondary, #6b7280);
		border-left: 2px solid var(--accent, #3b82f6);
		padding: 2px 8px;
		margin: 0 0 8px;
		line-height: 1.5;
		font-style: italic;
		overflow: hidden;
		display: -webkit-box;
		-webkit-line-clamp: 2;
		-webkit-box-orient: vertical;
	}

	/* Comment item */
	.comment-item {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.comment-item--reply {
		margin-top: 10px;
		padding-left: 20px;
		border-left: 2px solid var(--border, #e5e7eb);
	}

	.comment-item__meta {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 24px;
	}

	.comment-item__actions {
		margin-left: auto;
		display: flex;
		align-items: center;
		gap: 2px;
		opacity: 0;
		transition: opacity 0.1s;
	}

	.comment-item:hover .comment-item__actions,
	.comment-item:focus-within .comment-item__actions {
		opacity: 1;
	}

	/* Avatar */
	.comment-avatar {
		width: 24px;
		height: 24px;
		min-width: 24px;
		border-radius: 50%;
		background: var(--accent, #3b82f6);
		color: #fff;
		font-size: 11px;
		font-weight: 600;
		display: flex;
		align-items: center;
		justify-content: center;
		line-height: 1;
	}

	.comment-avatar--sm {
		width: 20px;
		height: 20px;
		min-width: 20px;
		font-size: 10px;
	}

	.comment-author {
		font-size: 12px;
		font-weight: 600;
		color: var(--text-primary, #1a1a1a);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		max-width: 100px;
	}

	.comment-time {
		font-size: 11px;
		color: var(--text-tertiary, #9ca3af);
		white-space: nowrap;
		flex-shrink: 0;
	}

	.comment-resolved-badge {
		font-size: 10px;
		font-weight: 500;
		color: var(--green, #10b981);
		background: rgba(16, 185, 129, 0.1);
		padding: 1px 6px;
		border-radius: 10px;
		white-space: nowrap;
		flex-shrink: 0;
	}

	/* Action buttons */
	.comment-action-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 36px;
		height: 36px;
		min-width: 36px;
		border: none;
		border-radius: 4px;
		background: none;
		color: var(--text-secondary, #6b7280);
		cursor: pointer;
		padding: 0;
	}

	.comment-action-btn:hover {
		background: var(--bg-hover, rgba(0, 0, 0, 0.06));
		color: var(--text-primary, #1a1a1a);
	}

	/* Context menu */
	.comment-menu-wrapper {
		position: relative;
	}

	.comment-menu {
		position: absolute;
		right: 0;
		top: calc(100% + 4px);
		background: var(--bg-elevated, #fff);
		border: 1px solid var(--border, #e5e7eb);
		border-radius: 6px;
		box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1);
		min-width: 140px;
		z-index: 100;
		padding: 4px;
	}

	.comment-menu__item {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		padding: 6px 8px;
		border: none;
		border-radius: 4px;
		background: none;
		font-size: 12px;
		color: var(--text-primary, #1a1a1a);
		cursor: pointer;
		text-align: left;
		min-height: 32px;
	}

	.comment-menu__item:hover {
		background: var(--bg-hover, rgba(0, 0, 0, 0.05));
	}

	.comment-menu__item--danger {
		color: var(--red, #ef4444);
	}

	.comment-menu__sep {
		height: 1px;
		background: var(--border, #e5e7eb);
		margin: 4px 0;
	}

	/* Comment body */
	.comment-body {
		margin: 0;
		font-size: 13px;
		line-height: 1.55;
		color: var(--text-primary, #1a1a1a);
		white-space: pre-wrap;
		word-break: break-word;
	}

	/* F-05-003: tombstoned root comment whose author removed it but whose
	 * replies (from other users) we preserved. Visually distinct so reply
	 * authors can still see the thread structure without being misled into
	 * thinking the placeholder is real content. */
	.comment-body--deleted {
		color: var(--text-tertiary, #999);
		font-style: italic;
	}

	/* Reply trigger */
	.comment-reply-trigger {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-size: 11px;
		font-weight: 500;
		color: var(--text-secondary, #6b7280);
		background: none;
		border: none;
		cursor: pointer;
		padding: 4px 0;
		margin-top: 4px;
		border-radius: 3px;
		min-height: 28px;
	}

	.comment-reply-trigger:hover {
		color: var(--text-primary, #1a1a1a);
	}

	/* Compose */
	.comment-compose {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin-top: 4px;
	}

	.comment-compose--reply {
		margin-top: 8px;
		padding-left: 20px;
	}

	.comment-textarea {
		width: 100%;
		padding: 8px 10px;
		border: 1px solid var(--border, #e5e7eb);
		border-radius: 6px;
		font-size: 13px;
		font-family: inherit;
		line-height: 1.5;
		resize: vertical;
		background: var(--bg-base, #fff);
		color: var(--text-primary, #1a1a1a);
		box-sizing: border-box;
	}

	.comment-textarea:focus {
		outline: none;
		border-color: var(--accent, #3b82f6);
		box-shadow: 0 0 0 2px rgba(59, 130, 246, 0.15);
	}

	.comment-compose__actions {
		display: flex;
		gap: 6px;
		align-items: center;
	}

	/* Buttons */
	.comment-btn {
		display: inline-flex;
		align-items: center;
		padding: 5px 12px;
		border-radius: 5px;
		font-size: 12px;
		font-weight: 500;
		font-family: inherit;
		cursor: pointer;
		border: 1px solid transparent;
		min-height: 30px;
		transition: background 0.1s;
	}

	.comment-btn--primary {
		background: var(--accent, #3b82f6);
		color: #fff;
		border-color: var(--accent, #3b82f6);
	}

	.comment-btn--primary:hover:not(:disabled) {
		background: var(--accent-hover, #2563eb);
	}

	.comment-btn--primary:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.comment-btn--ghost {
		background: none;
		color: var(--text-secondary, #6b7280);
		border-color: var(--border, #e5e7eb);
	}

	.comment-btn--ghost:hover {
		background: var(--bg-hover, rgba(0, 0, 0, 0.05));
		color: var(--text-primary, #1a1a1a);
	}

	@media (prefers-reduced-motion: reduce) {
		:global(.comment-thread--flash) {
			animation: none;
		}
	}
</style>
