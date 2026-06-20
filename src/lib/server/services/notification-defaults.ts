/**
 * Notification preference defaults + resolver (N-1, N-2).
 *
 * SINGLE source of truth for "what channels fire for a notification type when the
 * user has not overridden it". Both the SEND path (notify / notifyMany) and the
 * settings UI resolve through here, so the displayed switch state is, by
 * construction, exactly the effective send decision (the core invariant of the
 * redesign — see audit/2026-06-20-notification-redesign.md).
 *
 * Privacy default (decision 2): EMAIL and WEB-PUSH are OFF for every type; the
 * user opts in per (type, channel). IN-APP is on (unobtrusive bell). There is no
 * `?? true` anywhere else — every default lives in {@link DEFAULT_NOTIFICATION_MATRIX}.
 */

import { notificationTypeEnum, type NotificationType } from '$lib/server/db/schema/notifications';

/** The three delivery channels a notification type can fire on. */
export type NotificationChannel = 'inApp' | 'email' | 'webPush';

/** Per-type channel flags (all three resolved/explicit). */
export interface ChannelFlags {
	inApp: boolean;
	email: boolean;
	webPush: boolean;
}

/** Fully-resolved matrix: every type has explicit flags for every channel. */
export type NotificationMatrix = Record<NotificationType, ChannelFlags>;

/**
 * Sparse user overrides as persisted in `notification_preferences.channels`.
 * Only deviations from {@link DEFAULT_NOTIFICATION_MATRIX} are stored, so a
 * future default change is reflected for everyone who never touched that cell.
 */
export type ChannelOverrides = Partial<Record<NotificationType, Partial<ChannelFlags>>>;

/** All notification types (from the DB enum — the canonical list). */
export const ALL_NOTIFICATION_TYPES: readonly NotificationType[] = notificationTypeEnum.enumValues;

/**
 * The default channel matrix. In-app on everywhere; email + web-push off
 * everywhere (opt-in). Grouped by intent in the comments for the settings UI.
 */
export const DEFAULT_NOTIFICATION_MATRIX: NotificationMatrix = (() => {
	const inAppOnly: ChannelFlags = { inApp: true, email: false, webPush: false };
	// Every type starts identical (in-app only). Kept as a builder so adding a
	// type to the enum fails loudly here if we ever want a non-default per type.
	const matrix = {} as NotificationMatrix;
	for (const type of ALL_NOTIFICATION_TYPES) {
		matrix[type] = { ...inAppOnly };
	}
	return matrix;
})();

/** Deep-ish clone of the default matrix (flags are flat objects). */
function cloneDefaults(): NotificationMatrix {
	const out = {} as NotificationMatrix;
	for (const type of ALL_NOTIFICATION_TYPES) {
		out[type] = { ...DEFAULT_NOTIFICATION_MATRIX[type] };
	}
	return out;
}

/**
 * Resolves sparse user overrides into a full matrix by layering them on top of
 * {@link DEFAULT_NOTIFICATION_MATRIX}. Unknown types/channels in the override are
 * ignored (defensive against stale persisted data).
 */
export function resolvePreferences(
	overrides: ChannelOverrides | null | undefined
): NotificationMatrix {
	const resolved = cloneDefaults();
	if (!overrides) return resolved;
	for (const type of ALL_NOTIFICATION_TYPES) {
		const ov = overrides[type];
		if (!ov) continue;
		if (typeof ov.inApp === 'boolean') resolved[type].inApp = ov.inApp;
		if (typeof ov.email === 'boolean') resolved[type].email = ov.email;
		if (typeof ov.webPush === 'boolean') resolved[type].webPush = ov.webPush;
	}
	return resolved;
}

/** Whether a resolved matrix enables a given (type, channel). */
export function isChannelEnabled(
	resolved: NotificationMatrix,
	type: NotificationType,
	channel: NotificationChannel
): boolean {
	return resolved[type][channel];
}

/**
 * Reduces a full matrix back to sparse overrides (only cells differing from the
 * default). Used when persisting from the settings UI so storage stays minimal
 * and future default changes propagate.
 */
export function toSparseOverrides(matrix: NotificationMatrix): ChannelOverrides {
	const out: ChannelOverrides = {};
	for (const type of ALL_NOTIFICATION_TYPES) {
		const def = DEFAULT_NOTIFICATION_MATRIX[type];
		const cur = matrix[type];
		const diff: Partial<ChannelFlags> = {};
		if (cur.inApp !== def.inApp) diff.inApp = cur.inApp;
		if (cur.email !== def.email) diff.email = cur.email;
		if (cur.webPush !== def.webPush) diff.webPush = cur.webPush;
		if (Object.keys(diff).length > 0) out[type] = diff;
	}
	return out;
}

/**
 * Legacy → overrides translation (transitional, N-5 phase boundary). Maps the
 * old global-channel + mute-blocklist model onto the per-type matrix:
 *   - a muted type → all channels off for that type
 *   - otherwise each channel = the old global flag
 * EMAIL and WEB-PUSH are forced off here regardless of the legacy value — this is
 * the migration's privacy reset (decision 2). Used by the backfill and by the
 * interim `updatePreferences` shim until the matrix UI lands (phase 3).
 */
export function legacyToOverrides(legacy: {
	inApp: boolean;
	mutedTypes: NotificationType[];
}): ChannelOverrides {
	const muted = new Set(legacy.mutedTypes);
	const matrix = cloneDefaults();
	for (const type of ALL_NOTIFICATION_TYPES) {
		const on = legacy.inApp && !muted.has(type);
		matrix[type] = { inApp: on, email: false, webPush: false };
	}
	return toSparseOverrides(matrix);
}

/**
 * Resolved matrix → legacy shape, for the interim 3-toggle settings UI + the
 * single `notify()` mute check until phase 3. `inApp` is true if ANY type has
 * in-app on; `mutedTypes` are the types with in-app off; email/webPush reflect
 * whether ANY type has that channel on (so a user who opted into email for one
 * type still sees the legacy email toggle as on). Lossy by design — replaced by
 * the matrix UI in phase 3.
 */
export function resolvedToLegacy(resolved: NotificationMatrix): {
	inApp: boolean;
	email: boolean;
	webPush: boolean;
	mutedTypes: NotificationType[];
} {
	let inAppAny = false;
	let emailAny = false;
	let webPushAny = false;
	const mutedTypes: NotificationType[] = [];
	for (const type of ALL_NOTIFICATION_TYPES) {
		const f = resolved[type];
		if (f.inApp) inAppAny = true;
		else mutedTypes.push(type);
		if (f.email) emailAny = true;
		if (f.webPush) webPushAny = true;
	}
	return { inApp: inAppAny, email: emailAny, webPush: webPushAny, mutedTypes };
}
