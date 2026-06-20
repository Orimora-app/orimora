import { describe, it, expect } from 'vitest';
import {
	ALL_NOTIFICATION_TYPES,
	DEFAULT_NOTIFICATION_MATRIX,
	resolvePreferences,
	isChannelEnabled,
	toSparseOverrides,
	legacyToOverrides,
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

	it('legacyToOverrides resets email + web-push off and maps mute → in-app off', () => {
		const overrides = legacyToOverrides({
			inApp: true,
			mutedTypes: ['document_updated'],
		});
		const resolved = resolvePreferences(overrides);
		// email/push reset everywhere (migration privacy reset, decision 2):
		for (const type of ALL_NOTIFICATION_TYPES) {
			expect(isChannelEnabled(resolved, type, 'email')).toBe(false);
			expect(isChannelEnabled(resolved, type, 'webPush')).toBe(false);
		}
		// muted type → in-app off; others → in-app on:
		expect(isChannelEnabled(resolved, 'document_updated', 'inApp')).toBe(false);
		expect(isChannelEnabled(resolved, 'document_mentioned', 'inApp')).toBe(true);
	});

	it('legacy with in-app off globally mutes in-app for every type', () => {
		const resolved = resolvePreferences(legacyToOverrides({ inApp: false, mutedTypes: [] }));
		for (const type of ALL_NOTIFICATION_TYPES) {
			expect(isChannelEnabled(resolved, type, 'inApp')).toBe(false);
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

	it('INVARIANT: a freshly-installed user receives NO email on any type', () => {
		// No prefs row → null overrides → resolver. This is the send-path default.
		const resolved = resolvePreferences(null);
		for (const type of ALL_NOTIFICATION_TYPES) {
			expect(isChannelEnabled(resolved, type, 'email')).toBe(false);
		}
	});
});
