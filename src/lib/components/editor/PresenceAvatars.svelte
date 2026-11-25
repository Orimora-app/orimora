<script lang="ts">
	import { onMount } from 'svelte';
	import * as m from '#lib/paraglide/messages.js';

	interface PresenceUser {
		clientId: number;
		name: string;
		color: string;
	}

	interface Props {
		/** HocuspocusProvider instance (typed loosely to avoid SSR import issues). */
		provider: {
			awareness?: {
				clientID: number;
				getStates: () => Map<number, Record<string, unknown>>;
				on: (event: string, fn: () => void) => void;
				off: (event: string, fn: () => void) => void;
			} | null;
		} | null;
	}

	let { provider }: Props = $props();
	let users = $state<PresenceUser[]>([]);

	onMount(() => {
		if (!provider?.awareness) return;

		const awareness = provider.awareness;

		function update() {
			const states = awareness.getStates();
			const list: PresenceUser[] = [];
			states.forEach((state, clientId) => {
				if (clientId === awareness.clientID) return;
				const u = state.user as { name?: string; color?: string } | undefined;
				if (u?.name) {
					list.push({
						clientId,
						name: u.name,
						color: u.color ?? '#888',
					});
				}
			});
			users = list;
		}

		awareness.on('change', update);
		update();

		return () => {
			awareness.off('change', update);
		};
	});

	function initials(name: string): string {
		return name
			.split(/\s+/)
			.slice(0, 2)
			.map((w) => w[0]?.toUpperCase() ?? '')
			.join('');
	}
</script>

{#if users.length > 0}
	<div class="presence-avatars" aria-label={m.presence_users_editing({ count: users.length })}>
		{#each users.slice(0, 5) as user (user.clientId)}
			<span
				class="presence-avatar"
				style:background-color={user.color}
				title={user.name}
				aria-label={user.name}
			>
				{initials(user.name)}
			</span>
		{/each}
		{#if users.length > 5}
			<span
				class="presence-avatar presence-avatar--more"
				title={m.presence_more({ count: users.length - 5 })}
			>
				+{users.length - 5}
			</span>
		{/if}
	</div>
{/if}

<style>
	.presence-avatars {
		display: flex;
		align-items: center;
		gap: 0;
	}

	.presence-avatar {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		border-radius: 50%;
		font-size: 11px;
		font-weight: 600;
		color: #fff;
		border: 2px solid var(--bg-surface, #fff);
		margin-left: -6px;
		flex-shrink: 0;
		user-select: none;
		line-height: 1;
	}

	.presence-avatar:first-child {
		margin-left: 0;
	}

	.presence-avatar--more {
		background: var(--text-secondary, #6b7280);
		font-size: 10px;
	}
</style>
