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

import {
	notificationTypeEnum,
	type NotificationType,
} from '#lib/server/db/schema/notifications.ts';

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
 * Legacy 3-toggle form → overrides translation (transitional, N-5 phase boundary).
 * Faithfully maps the old global-channel + mute-blocklist model onto the per-type
 * matrix so the interim 3-toggle settings UI keeps working until the matrix UI
 * lands (phase 3):
 *   - a muted type → all channels off for that type
 *   - otherwise each channel = the old global flag (respected, so a user CAN still
 *     enable email/web-push globally from the interim UI)
 *
 * NOTE: the migration's one-time privacy reset (email/web-push forced off for all
 * existing rows, decision 2) is done in SQL in the backfill, NOT here — this
 * helper must respect the user's live choices.
 */
export function legacyFormToOverrides(legacy: {
	inApp: boolean;
	email: boolean;
	webPush: boolean;
	mutedTypes: NotificationType[];
}): ChannelOverrides {
	const muted = new Set(legacy.mutedTypes);
	const matrix = cloneDefaults();
	for (const type of ALL_NOTIFICATION_TYPES) {
		matrix[type] = muted.has(type)
			? { inApp: false, email: false, webPush: false }
			: { inApp: legacy.inApp, email: legacy.email, webPush: legacy.webPush };
	}
	return toSparseOverrides(matrix);
}

/**
 * Resolved matrix → legacy shape, for the interim 3-toggle settings UI + the
 * single `notify()`/`createNotification()` path until phase 3. `inApp` is true if
 * ANY type has in-app on; email/webPush reflect whether ANY type has that channel
 * on. `mutedTypes` are the per-type in-app opt-outs — but ONLY when in-app is
 * globally on; if in-app is off for EVERY type that is a global-off (legacy
 * `inApp=false`), not "all types muted", so `mutedTypes` is empty. This keeps the
 * legacy round-trip idempotent: `{inApp:false}` → `{inApp:true}` re-enables all
 * types instead of leaving them stuck muted. Lossy by design — replaced by the
 * matrix UI in phase 3.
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
	const inAppOff: NotificationType[] = [];
	for (const type of ALL_NOTIFICATION_TYPES) {
		const f = resolved[type];
		if (f.inApp) inAppAny = true;
		else inAppOff.push(type);
		if (f.email) emailAny = true;
		if (f.webPush) webPushAny = true;
	}
	// Global in-app off → not "every type muted"; keep mutedTypes empty so the
	// 3-toggle round-trip is idempotent.
	const mutedTypes = inAppAny ? inAppOff : [];
	return { inApp: inAppAny, email: emailAny, webPush: webPushAny, mutedTypes };
}
