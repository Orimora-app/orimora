<script lang="ts">
	/**
	 * Members page: the recovery actions an admin has on a member's sign-in.
	 * Which ones apply is decided on the server and passed in.
	 */
	import MemberMfaReset from './MemberMfaReset.svelte';
	import MemberSignInUnlink from './MemberSignInUnlink.svelte';

	interface Props {
		userId: string;
		/** Name or address shown in the confirmations. */
		name: string;
		canResetMfa: boolean;
		canUnlinkSignIn: boolean;
	}

	let { userId, name, canResetMfa, canUnlinkSignIn }: Props = $props();
</script>

{#if canResetMfa}
	<MemberMfaReset {userId} {name} />
{/if}
{#if canUnlinkSignIn}
	<MemberSignInUnlink {userId} {name} />
{/if}
