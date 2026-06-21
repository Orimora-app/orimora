<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import * as m from '$lib/paraglide/messages.js';
	import type { PageData, ActionData } from './$types';
	import type { SystemGroupName } from '$lib/server/policies/capabilities';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	const ROLE_LABELS: Record<string, () => string> = {
		admin: () => m.settings_members_role_admin(),
		member: () => m.settings_members_role_member(),
		viewer: () => m.settings_members_role_viewer(),
	};

	import { canClient } from '$lib/utils/can';
	import { fetchWithStepUp } from '$lib/client/step-up';
	const isAdmin = $derived(canClient(data.capabilities ?? [], 'member.invite'));

	function roleColor(role: string | null | undefined): string {
		if (role === 'admin') return 'var(--color-accent)';
		if (role === 'viewer') return 'var(--color-text-tertiary)';
		return 'var(--color-text-secondary)';
	}

	/**
	 * F-03-018 — the legacy `member.role` DB column is no longer written
	 * on role-change (see `updateUserSystemGroup`). The authoritative
	 * label is now derived live from the user's *system*-group
	 * membership and projected back into the legacy 3-state UI token.
	 *
	 * `Editors` collapses to `member` because the Members page UI is
	 * the legacy 3-state surface; fine-grained Editor management lives
	 * in `/settings/groups`. `null` means the user has no system-group
	 * membership at all (legacy data anomaly — bootstrap should have
	 * caught this).
	 */
	function systemGroupToLegacyRole(
		sg: SystemGroupName | null
	): 'admin' | 'member' | 'viewer' | null {
		if (sg === 'Admins') return 'admin';
		if (sg === 'Viewers') return 'viewer';
		if (sg === 'Members' || sg === 'Editors') return 'member';
		return null;
	}

	function formatDate(date: Date | string | null): string {
		if (!date) return m.settings_members_never();
		const d = typeof date === 'string' ? new Date(date) : date;
		return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
	}

	// Promoting to Admin grants full workspace access — confirm before submitting
	// (you don't create an admin directly; you promote a member here).
	function handleRoleChange(e: Event, currentRole: 'admin' | 'member' | 'viewer' | null) {
		const select = e.currentTarget as HTMLSelectElement;
		if (
			select.value === 'admin' &&
			!window.confirm(m.settings_members_promote_admin_confirm())
		) {
			select.value = currentRole ?? 'member';
			return;
		}
		select.closest('form')?.requestSubmit();
	}

	// ── Group management state ──
	let managingGroupsMember = $state<string | null>(null);
	let groupsBeingUpdated = $state(new Set<string>());
	let groupError = $state<string | null>(null);

	function toggleManageGroups(userId: string) {
		managingGroupsMember = managingGroupsMember === userId ? null : userId;
		groupError = null;
	}

	// ── Email recovery (EC-3, system admin only) ──
	const isSystemAdmin = $derived(data.user.isSystemAdmin ?? false);
	let recoveringMember = $state<string | null>(null);
	let recoverEmailInput = $state('');
	let recoverBusy = $state(false);
	let recoverMsg = $state<{ type: 'success' | 'error'; text: string } | null>(null);

	function toggleRecoverEmail(userId: string) {
		recoveringMember = recoveringMember === userId ? null : userId;
		recoverEmailInput = '';
		recoverMsg = null;
	}

	async function submitRecoverEmail(userId: string) {
		if (!recoverEmailInput.trim()) return;
		recoverBusy = true;
		recoverMsg = null;
		try {
			const res = await fetchWithStepUp('/api/users.adminSetEmail', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ userId, email: recoverEmailInput.trim() }),
			});
			const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
			if (!res.ok || !json.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
			recoverMsg = { type: 'success', text: m.settings_members_recover_email_done() };
			await invalidateAll();
		} catch (err) {
			recoverMsg = {
				type: 'error',
				text:
					err instanceof Error ? err.message : m.settings_members_recover_email_failed(),
			};
		} finally {
			recoverBusy = false;
		}
	}

	async function toggleGroupMembership(userId: string, groupId: string, currentlyIn: boolean) {
		groupsBeingUpdated = new Set([...groupsBeingUpdated, groupId]);
		groupError = null;
		const endpoint = currentlyIn ? '/api/groups.removeMember' : '/api/groups.addMember';
		try {
			// fetchWithStepUp: adding to a system group (Admins) triggers a step-up
			// 403; the helper prompts for a code and retries. No-op for normal groups.
			const res = await fetchWithStepUp(endpoint, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ groupId, userId }),
			});
			const json = await res.json();
			if (!json.ok) groupError = json.error;
			else await invalidateAll();
		} catch {
			groupError = 'Failed to update group membership';
		} finally {
			groupsBeingUpdated = new Set([...groupsBeingUpdated].filter((id) => id !== groupId));
		}
	}
</script>

<svelte:head>
	<title>{m.settings_members_title()}</title>
</svelte:head>

<div class="members-page">
	<h1 class="page-title">{m.settings_members_heading()}</h1>
	{#if isAdmin}
		<p class="admin-hint">
			{m.settings_members_admin_hint()}
			<a href="/settings/team">{m.settings_members_admin_link()}</a>
		</p>
	{/if}

	<!-- ── Member list ── -->
	<section class="card">
		<h2 class="card-title">
			{m.settings_members_team_title()} <span class="count">({data.members.length})</span>
		</h2>

		<ul class="member-list" role="list">
			{#each data.members as member (member.id)}
				{@const memberRole = systemGroupToLegacyRole(member.systemGroup)}
				<li class="member-item">
					<div class="member-row">
						<div class="member-avatar" aria-hidden="true">
							{member.name
								? member.name[0]?.toUpperCase()
								: member.email[0]?.toUpperCase()}
						</div>
						<div class="member-info">
							<span class="member-name">
								{member.name || m.settings_members_unnamed()}
								{#if member.id === data.user.id}
									<span class="you-badge">{m.settings_members_you()}</span>
								{/if}
								{#if member.id === data.ownerUserId}
									<span
										class="owner-badge"
										title={m.settings_members_owner_hint()}
										>{m.settings_members_owner_badge()}</span
									>
								{/if}
							</span>
							<span class="member-email">{member.email}</span>
							{#if (data.memberGroupsMap?.[member.id]?.length ?? 0) > 0}
								<div class="member-groups">
									{#each data.memberGroupsMap[member.id] as grp (grp.groupId)}
										<span
											class="group-badge"
											style:background-color={grp.groupColor ??
												'var(--color-bg-secondary)'}
										>
											{grp.groupName}
										</span>
									{/each}
								</div>
							{/if}
						</div>
						<div class="member-meta">
							{#if isAdmin && member.id !== data.user.id && member.id !== data.ownerUserId}
								<form
									method="POST"
									action="?/updateMemberRole"
									use:enhance
									class="role-form"
								>
									<input type="hidden" name="userId" value={member.id} />
									<select
										name="role"
										class="role-select"
										value={memberRole ?? 'member'}
										onchange={(e) => handleRoleChange(e, memberRole)}
										aria-label={m.settings_members_role_aria({
											name: member.name || member.email,
										})}
									>
										<option value="admin"
											>{m.settings_members_role_admin()}</option
										>
										<option value="member"
											>{m.settings_members_role_member()}</option
										>
										<option value="viewer"
											>{m.settings_members_role_viewer()}</option
										>
									</select>
								</form>
							{:else}
								<span class="role-badge" style="color: {roleColor(memberRole)}">
									{memberRole ? ROLE_LABELS[memberRole]?.() : '—'}
								</span>
							{/if}
							<span class="member-joined"
								>{m.settings_members_joined({
									date: formatDate(member.createdAt),
								})}</span
							>
							{#if data.canManageGroups && member.id !== data.user.id}
								<button
									type="button"
									class="btn-sm btn-manage-groups"
									onclick={() => toggleManageGroups(member.id)}
									aria-expanded={managingGroupsMember === member.id}
									aria-label="{m.settings_members_manage_groups_for()} {member.name ||
										member.email}"
								>
									{m.settings_members_manage_groups_btn()}
								</button>
							{/if}
							{#if isSystemAdmin && member.id !== data.user.id}
								<button
									type="button"
									class="btn-sm btn-recover-email"
									onclick={() => toggleRecoverEmail(member.id)}
									aria-expanded={recoveringMember === member.id}
								>
									{m.settings_members_recover_email_btn()}
								</button>
							{/if}
						</div>
					</div>

					{#if recoveringMember === member.id}
						<div class="recover-email-panel" role="region">
							<p class="recover-email-title">
								{m.settings_members_recover_email_title({
									name: member.name || member.email,
								})}
							</p>
							<p class="recover-email-hint">
								{m.settings_members_recover_email_hint()}
							</p>
							<div class="recover-email-row">
								<input
									type="email"
									class="field-input"
									placeholder={m.settings_members_recover_email_placeholder()}
									bind:value={recoverEmailInput}
									disabled={recoverBusy}
									autocomplete="off"
								/>
								<button
									type="button"
									class="btn-sm btn-done"
									onclick={() => submitRecoverEmail(member.id)}
									disabled={recoverBusy || !recoverEmailInput.trim()}
								>
									{m.settings_members_recover_email_submit()}
								</button>
							</div>
							{#if recoverMsg}
								<p
									class="form-msg"
									class:form-msg--success={recoverMsg.type === 'success'}
									class:form-msg--error={recoverMsg.type === 'error'}
									role={recoverMsg.type === 'error' ? 'alert' : 'status'}
								>
									{recoverMsg.text}
								</p>
							{/if}
						</div>
					{/if}

					{#if managingGroupsMember === member.id}
						<div
							class="manage-groups-panel"
							role="region"
							aria-label={m.settings_members_manage_groups_btn()}
						>
							<p class="manage-groups-heading">
								{m.settings_members_manage_groups_for()}
								<strong>{member.name || member.email}</strong>
							</p>
							{#if (data.allGroups?.length ?? 0) === 0}
								<p class="manage-groups-empty">{m.settings_members_no_groups()}</p>
							{:else}
								<ul class="group-checklist" role="list">
									{#each data.allGroups as group (group.id)}
										{@const memberGroups =
											data.memberGroupsMap?.[member.id] ?? []}
										{@const currentlyIn = memberGroups.some(
											(g) => g.groupId === group.id
										)}
										{@const isUpdating = groupsBeingUpdated.has(group.id)}
										<li class="group-checklist-item">
											<label class="group-check-label">
												<input
													type="checkbox"
													class="group-checkbox"
													checked={currentlyIn}
													disabled={isUpdating}
													onchange={() =>
														toggleGroupMembership(
															member.id,
															group.id,
															currentlyIn
														)}
													aria-label="{currentlyIn
														? 'Remove from'
														: 'Add to'} {group.name}"
												/>
												{#if group.color}
													<span
														class="group-color-dot"
														style:background-color={group.color}
														aria-hidden="true"
													></span>
												{/if}
												<span class="group-check-name">{group.name}</span>
												{#if group.isSystem}
													<span class="system-badge"
														>{m.groups_badge_system()}</span
													>
												{/if}
												{#if isUpdating}
													<span
														class="updating-spinner"
														aria-label="Updating…"
													></span>
												{/if}
											</label>
										</li>
									{/each}
								</ul>
							{/if}
							{#if groupError}
								<p class="form-msg form-msg--error" role="alert">{groupError}</p>
							{/if}
							<button
								type="button"
								class="btn-sm btn-done"
								onclick={() => (managingGroupsMember = null)}
							>
								{m.settings_members_done()}
							</button>
						</div>
					{/if}
				</li>
			{/each}
		</ul>

		{#if form?.roleError}
			<p class="form-msg form-msg--error" role="alert">{form.roleError}</p>
		{/if}
		{#if form?.roleSuccess}
			<p class="form-msg form-msg--success" role="status">
				{m.settings_members_role_updated()}
			</p>
		{/if}
	</section>

	<!-- ── Invite (admin) ── -->
	{#if isAdmin}
		<section class="card">
			<h2 class="card-title">{m.settings_members_invite_title()}</h2>

			{#if !data.smtpConfigured}
				<p class="form-msg form-msg--warning" role="note">
					{m.email_smtp_not_configured()}
				</p>
			{/if}
			<form method="POST" action="?/inviteMember" use:enhance class="invite-form">
				<div class="invite-row">
					<input
						name="email"
						type="email"
						class="field-input invite-email"
						placeholder={m.settings_members_invite_placeholder()}
						required
						disabled={!data.smtpConfigured}
					/>
					<select name="role" class="role-select" disabled={!data.smtpConfigured}>
						<option value="member">{m.settings_members_role_member()}</option>
						<option value="viewer">{m.settings_members_role_viewer()}</option>
					</select>
					<button type="submit" class="btn-primary" disabled={!data.smtpConfigured}
						>{m.settings_members_invite_send()}</button
					>
				</div>
				{#if form?.inviteError}
					<p class="form-msg form-msg--error" role="alert">{form.inviteError}</p>
				{/if}
				{#if form?.inviteSuccess}
					<p class="form-msg form-msg--success" role="status">
						{m.settings_members_invite_sent({ email: form.invitedEmail })}
					</p>
				{/if}
				{#if form?.resendSuccess}
					<p class="form-msg form-msg--success" role="status">
						{m.settings_members_invite_resent({ email: form.resentEmail })}
					</p>
				{/if}
			</form>

			{#if data.pendingInvites.length > 0}
				<div class="pending">
					<h3 class="pending-title">
						{m.settings_members_pending_title({
							count: String(data.pendingInvites.length),
						})}
					</h3>
					<ul class="pending-list" role="list">
						{#each data.pendingInvites as invite (invite.id)}
							<li class="pending-row">
								<div class="pending-info">
									<span class="pending-email">{invite.email}</span>
									<span
										class="role-badge small"
										style="color: {roleColor(invite.role)}"
									>
										{ROLE_LABELS[invite.role]?.() ?? invite.role}
									</span>
								</div>
								<div class="pending-meta">
									{#if invite.invitedByName}
										<span
											>{m.settings_members_pending_by({
												name: invite.invitedByName,
											})}</span
										>
									{/if}
									<span
										>{m.settings_members_pending_expires({
											date: formatDate(invite.expiresAt),
										})}</span
									>
								</div>
								<div class="pending-actions">
									<form method="POST" action="?/resendInvite" use:enhance>
										<input type="hidden" name="id" value={invite.id} />
										<button
											type="submit"
											class="btn-sm"
											aria-label={m.settings_members_resend_aria({
												email: invite.email,
											})}
										>
											{m.settings_members_resend()}
										</button>
									</form>
									<form method="POST" action="?/revokeInvite" use:enhance>
										<input type="hidden" name="id" value={invite.id} />
										<button
											type="submit"
											class="btn-danger"
											aria-label={m.settings_members_revoke_aria({
												email: invite.email,
											})}
										>
											{m.settings_members_revoke()}
										</button>
									</form>
								</div>
							</li>
						{/each}
					</ul>
				</div>
			{/if}
		</section>
	{/if}
</div>

<style>
	.members-page {
		max-width: 720px;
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

	.admin-hint {
		margin: calc(var(--space-2) * -1) 0 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		line-height: 1.5;
	}

	.admin-hint a {
		color: var(--color-accent);
		text-underline-offset: 2px;
	}

	.card {
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		padding: var(--space-6) var(--space-8);
	}

	.card-title {
		margin: 0 0 var(--space-4);
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		line-height: var(--line-height-tight);
	}

	.count {
		font-weight: 400;
		color: var(--color-text-tertiary);
		font-size: 0.9em;
	}

	/* ── Forms ── */
	.field-input {
		box-sizing: border-box;
		min-height: 44px;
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
	}

	.form-msg {
		font-size: var(--text-sm);
		margin: 4px 0 0;
	}

	.form-msg--error {
		color: var(--color-danger);
	}

	.form-msg--success {
		color: var(--color-success);
	}

	.form-msg--warning {
		color: var(--color-warning, #b45309);
	}

	/* ── Buttons ── */
	.btn-primary {
		padding: var(--space-2) var(--space-5);
		border: none;
		border-radius: var(--radius-md);
		background: var(--color-accent);
		color: var(--color-text-inverse);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		font-family: inherit;
		cursor: pointer;
		min-height: 44px;
		transition: filter var(--transition-fast);

		&:hover {
			filter: brightness(1.05);
		}

		&:focus-visible {
			outline: 2px solid var(--color-accent);
			outline-offset: 2px;
		}
	}

	.btn-danger {
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: transparent;
		font-size: var(--text-sm);
		color: var(--color-danger);
		cursor: pointer;
		font-family: inherit;
		min-height: 44px;
		transition:
			background var(--transition-fast),
			border-color var(--transition-fast);

		&:hover {
			background: color-mix(in srgb, var(--color-danger) 8%, transparent);
			border-color: var(--color-danger);
		}

		&:focus-visible {
			outline: 2px solid var(--color-danger);
			outline-offset: 2px;
		}
	}

	/* ── Role ── */
	.role-select {
		box-sizing: border-box;
		min-height: 44px;
		padding: 0 var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-surface);
		color: var(--color-text);
		font-size: var(--text-sm);
		font-family: inherit;
		cursor: pointer;
		transition:
			border-color var(--transition-fast),
			box-shadow var(--transition-fast);
	}

	.role-select:focus-visible {
		outline: none;
		border-color: var(--color-accent);
		box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-accent) 25%, transparent);
	}

	.role-form {
		display: flex;
		align-items: center;
	}

	.role-badge {
		display: inline-flex;
		align-items: center;
		padding: 2px 8px;
		border-radius: 999px;
		font-size: 12px;
		font-weight: 500;
		background: color-mix(in srgb, currentColor 10%, transparent);
		border: 1px solid color-mix(in srgb, currentColor 25%, transparent);

		&.small {
			font-size: 11px;
			padding: 1px 6px;
		}
	}

	/* ── Member list ── */
	.member-list {
		list-style: none;
		margin: 0;
		padding: 0;
	}

	.member-item {
		border-radius: var(--radius-md);
		transition: background var(--transition-fast);

		&:hover {
			background: var(--color-bg-secondary);
		}
	}

	.member-row {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-3) var(--space-2);
	}

	.member-avatar {
		width: 36px;
		height: 36px;
		border-radius: var(--radius-full);
		background: var(--color-accent);
		color: var(--color-text-inverse);
		display: flex;
		align-items: center;
		justify-content: center;
		font-size: 13px;
		font-weight: 600;
		flex-shrink: 0;
	}

	.member-info {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 1px;
	}

	.member-name {
		font-size: var(--text-sm);
		font-weight: 500;
		color: var(--color-text);
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.member-email {
		font-size: 12px;
		color: var(--color-text-tertiary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.member-meta {
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: 3px;
		flex-shrink: 0;
	}

	.member-joined {
		font-size: 11px;
		color: var(--color-text-tertiary);
	}

	.you-badge {
		font-size: 10px;
		font-weight: 500;
		padding: 1px 5px;
		border-radius: 3px;
		background: color-mix(in srgb, var(--color-accent) 10%, transparent);
		color: var(--color-accent);
	}

	.owner-badge {
		font-size: 10px;
		font-weight: 600;
		padding: 1px 5px;
		border-radius: 3px;
		background: color-mix(in srgb, var(--color-warning, #b45309) 14%, transparent);
		color: var(--color-warning, #b45309);
		cursor: help;
	}

	/* ── Invite ── */
	.invite-form {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.invite-row {
		display: flex;
		gap: var(--space-2);
		align-items: stretch;
		flex-wrap: wrap;
	}

	.invite-email {
		flex: 1;
		min-width: min(100%, 200px);
	}

	/* ── Pending ── */
	.pending {
		margin-top: var(--space-5);
		border-top: 1px solid var(--color-border);
		padding-top: var(--space-4);
	}

	.pending-title {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text-secondary);
		margin: 0 0 var(--space-3);
	}

	.pending-list {
		list-style: none;
		margin: 0;
		padding: 0;
	}

	.pending-row {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-3) 0;
		border-bottom: 1px solid var(--color-border);

		&:last-child {
			border-bottom: none;
		}
	}

	.pending-info {
		display: flex;
		align-items: center;
		gap: 8px;
		flex: 1;
	}

	.pending-email {
		font-size: 13.5px;
		font-weight: 500;
	}

	.pending-meta {
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		font-size: 12px;
		color: var(--color-text-tertiary);
		gap: 2px;
	}

	.pending-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		flex-shrink: 0;
	}

	.btn-sm {
		box-sizing: border-box;
		min-height: 44px;
		min-width: 44px;
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: transparent;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		font-family: inherit;
		cursor: pointer;
		transition: background var(--transition-fast);
	}

	.btn-sm:hover {
		background: var(--color-bg-secondary);
	}

	.btn-sm:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	.pending-actions .btn-danger {
		min-height: 44px;
		padding: var(--space-2) var(--space-3);
	}

	/* ── Group badges ── */
	.member-groups {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
		margin-top: 4px;
	}

	.group-badge {
		display: inline-flex;
		align-items: center;
		padding: 2px 8px;
		border-radius: 999px;
		font-size: 0.72rem;
		font-weight: 500;
		color: var(--color-text);
		border: 1px solid rgba(0, 0, 0, 0.1);
		white-space: nowrap;
	}

	/* ── Manage Groups button ── */
	.btn-manage-groups {
		font-size: 11px;
		padding: var(--space-1) var(--space-2);
		min-height: 44px;
		min-width: 44px;
		color: var(--color-accent);
		border-color: color-mix(in srgb, var(--color-accent) 40%, transparent);

		&:hover {
			background: color-mix(in srgb, var(--color-accent) 6%, transparent);
		}

		&[aria-expanded='true'] {
			background: color-mix(in srgb, var(--color-accent) 10%, transparent);
			border-color: var(--color-accent);
		}
	}

	/* ── Manage Groups panel ── */
	.manage-groups-panel {
		padding: var(--space-3) var(--space-4) var(--space-4);
		background: var(--color-bg-secondary);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		margin: 0 var(--space-2) var(--space-2);
	}

	.manage-groups-heading {
		margin: 0 0 var(--space-3);
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}

	.manage-groups-empty {
		margin: 0 0 var(--space-3);
		font-size: var(--text-sm);
		color: var(--color-text-tertiary);
	}

	.recover-email-panel {
		padding: var(--space-3) var(--space-4) var(--space-4);
		background: var(--color-bg-secondary);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		margin: 0 var(--space-2) var(--space-2);
	}

	.recover-email-title {
		margin: 0 0 var(--space-1);
		font-size: var(--text-sm);
		font-weight: 600;
		color: var(--color-text-secondary);
	}

	.recover-email-hint {
		margin: 0 0 var(--space-3);
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
	}

	.recover-email-row {
		display: flex;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.recover-email-row .field-input {
		flex: 1 1 200px;
	}

	.group-checklist {
		list-style: none;
		margin: 0 0 var(--space-3);
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.group-checklist-item {
		border-radius: var(--radius-sm);
	}

	.group-check-label {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-1);
		cursor: pointer;
		border-radius: var(--radius-sm);
		font-size: var(--text-sm);
		min-height: 44px;
		transition: background var(--transition-fast);

		&:hover {
			background: var(--color-surface);
		}
	}

	.group-checkbox {
		width: 16px;
		height: 16px;
		flex-shrink: 0;
		cursor: pointer;
		accent-color: var(--color-accent);

		&:disabled {
			opacity: 0.5;
			cursor: not-allowed;
		}
	}

	.group-color-dot {
		width: 10px;
		height: 10px;
		border-radius: 50%;
		flex-shrink: 0;
		border: 1px solid rgba(0, 0, 0, 0.1);
	}

	.group-check-name {
		flex: 1;
		color: var(--color-text);
	}

	.system-badge {
		font-size: 10px;
		padding: 1px 5px;
		border-radius: 3px;
		background: color-mix(in srgb, var(--color-text-tertiary) 15%, transparent);
		color: var(--color-text-tertiary);
		font-weight: 500;
	}

	.updating-spinner {
		width: 14px;
		height: 14px;
		border: 2px solid var(--color-border);
		border-top-color: var(--color-accent);
		border-radius: 50%;
		animation: spin 0.6s linear infinite;
		flex-shrink: 0;
	}

	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}

	.btn-done {
		min-height: 44px;
		min-width: 44px;
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
	}
</style>
