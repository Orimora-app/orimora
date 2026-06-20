import { describe, it, expect } from 'vitest';
import {
	ALL_NOTIFICATION_TYPES,
	DEFAULT_NOTIFICATION_MATRIX,
	resolvePreferences,
	isChannelEnabled,
	toSparseOverrides,
	legacyFormToOverrides,
	resolvedToLegacy,
} from './notification-defaults';

describe('notification-defaults — resolver (N-1, N-2)', () => {
	it('defaults every type to in-app on, email + web-push off (privacy opt-in)', () => {
		for (const type of ALL_NOTIFICATION_TYPES) {
			expect(DEFAULT_NOTIFICATION_MATRIX[type]).toEqual({
				inApp: true,
				email: false,
				webPush: false,
			});
		}
	});

	it('resolves null/empty overrides to the full default matrix', () => {
		const resolved = resolvePreferences(null);
		expect(Object.keys(resolved).sort()).toEqual([...ALL_NOTIFICATION_TYPES].sort());
		expect(isChannelEnabled(resolved, 'document_mentioned', 'inApp')).toBe(true);
		expect(isChannelEnabled(resolved, 'document_mentioned', 'email')).toBe(false);
	});

	it('layers sparse overrides on top of defaults without touching other cells', () => {
		const resolved = resolvePreferences({ document_mentioned: { email: true } });
		// Overridden cell:
		expect(isChannelEnabled(resolved, 'document_mentioned', 'email')).toBe(true);
		// Same type, untouched channel keeps default:
		expect(isChannelEnabled(resolved, 'document_mentioned', 'inApp')).toBe(true);
		// Other type untouched:
		expect(isChannelEnabled(resolved, 'document_updated', 'email')).toBe(false);
	});

	it('ignores unknown types/channels in persisted overrides (defensive)', () => {
		const resolved = resolvePreferences({
			// @ts-expect-error — stale persisted type no longer in the enum
			ghost_type: { email: true },
		});
		expect(resolved).toEqual(resolvePreferences(null));
	});

	it('round-trips matrix → sparse → resolved (only deviations stored)', () => {
		const overrides = {
			document_mentioned: { email: true },
			document_updated: { inApp: false },
		};
		const resolved = resolvePreferences(overrides);
		const sparse = toSparseOverrides(resolved);
		expect(sparse).toEqual(overrides);
		expect(resolvePreferences(sparse)).toEqual(resolved);
	});

	it('legacyFormToOverrides maps globals per type and mutes muted types', () => {
		const overrides = legacyFormToOverrides({
			inApp: true,
			email: true,
			webPush: false,
			mutedTypes: ['document_updated'],
		});
		const resolved = resolvePreferences(overrides);
		// non-muted type takes the global flags faithfully (email respected):
		expect(isChannelEnabled(resolved, 'document_mentioned', 'inApp')).toBe(true);
		expect(isChannelEnabled(resolved, 'document_mentioned', 'email')).toBe(true);
		expect(isChannelEnabled(resolved, 'document_mentioned', 'webPush')).toBe(false);
		// muted type → all channels off:
		expect(isChannelEnabled(resolved, 'document_updated', 'inApp')).toBe(false);
		expect(isChannelEnabled(resolved, 'document_updated', 'email')).toBe(false);
	});

	it('legacy form with all channels off globally silences every type/channel', () => {
		const resolved = resolvePreferences(
			legacyFormToOverrides({ inApp: false, email: false, webPush: false, mutedTypes: [] })
		);
		for (const type of ALL_NOTIFICATION_TYPES) {
			expect(isChannelEnabled(resolved, type, 'inApp')).toBe(false);
			expect(isChannelEnabled(resolved, type, 'email')).toBe(false);
		}
	});

	it('resolvedToLegacy derives the 3-toggle shape (any-channel-on) + muted list', () => {
		const resolved = resolvePreferences({
			document_mentioned: { email: true },
			document_updated: { inApp: false },
		});
		const legacy = resolvedToLegacy(resolved);
		expect(legacy.email).toBe(true); // at least one type has email on
		expect(legacy.webPush).toBe(false);
		expect(legacy.inApp).toBe(true); // most types still in-app on
		expect(legacy.mutedTypes).toContain('document_updated');
		expect(legacy.mutedTypes).not.toContain('document_mentioned');
	});

	it('resolvedToLegacy is idempotent for a global in-app-off (no phantom mutes)', () => {
		// Every type in-app off → legacy {inApp:false, mutedTypes:[]}, NOT "all muted".
		const allOff = resolvePreferences(
			legacyFormToOverrides({ inApp: false, email: false, webPush: false, mutedTypes: [] })
		);
		const legacy = resolvedToLegacy(allOff);
		expect(legacy.inApp).toBe(false);
		expect(legacy.mutedTypes).toEqual([]);
		// Re-enabling in-app must restore every type (idempotent round-trip).
		const reEnabled = resolvePreferences(legacyFormToOverrides({ ...legacy, inApp: true }));
		for (const type of ALL_NOTIFICATION_TYPES) {
			expect(isChannelEnabled(reEnabled, type, 'inApp')).toBe(true);
		}
	});

	it('INVARIANT: a freshly-installed user receives NO email on any type', () => {
		// No prefs row → null overrides → resolver. This is the send-path default.
		const resolved = resolvePreferences(null);
		for (const type of ALL_NOTIFICATION_TYPES) {
			expect(isChannelEnabled(resolved, type, 'email')).toBe(false);
		}
	});
});
