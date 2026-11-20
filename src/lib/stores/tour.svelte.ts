/**
 * Whether the product tour is running. The tour itself is rendered by
 * `components/tour/Tour.svelte` in the app layout; the setup list and the
 * account menu only flip this flag.
 */
import { goto } from '$app/navigation';

let active = $state(false);

export const tour = {
	get active() {
		return active;
	},
	/** Starts the tour on the home page, where all of its anchors live. */
	async start() {
		if (window.location.pathname !== '/home') await goto('/home');
		// A navigation guard may have kept the user where they were.
		if (window.location.pathname === '/home') active = true;
	},
	stop() {
		active = false;
	},
};
