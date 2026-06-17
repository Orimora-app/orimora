/**
 * Lightweight reactive store for focus/zen mode.
 * Shared between the app layout (hides sidebar) and the doc page (controls UI).
 */

let active = $state(false);

export const zen = {
	get active() {
		return active;
	},
	enter() {
		active = true;
	},
	exit() {
		active = false;
	},
	toggle() {
		active = !active;
	},
};
