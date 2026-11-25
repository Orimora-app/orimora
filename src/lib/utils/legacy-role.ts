import type { SystemGroupName } from '#lib/server/policies/capabilities.ts';

export type LegacyRole = 'admin' | 'member' | 'viewer';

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
export function systemGroupToLegacyRole(sg: SystemGroupName | null): LegacyRole | null {
	if (sg === 'Admins') return 'admin';
	if (sg === 'Viewers') return 'viewer';
	if (sg === 'Members' || sg === 'Editors') return 'member';
	return null;
}
