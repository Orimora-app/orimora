/**
 * What a client is told about an award: shown as XP and badge toasts. Used for
 * HTTP responses (`api-helpers.ts`) and for the collaborative store, which has
 * no response and tells the author's editor over the collab connection.
 */

import type { AwardMeta } from '#lib/shared/collab-messages.ts';

export type { AwardMeta };

/** Builds the meta from an AwardResult; `undefined` when nothing worth showing happened. */
export function buildGamificationMeta(award: {
	pointsAwarded: number;
	streakDays: number;
	badgesEarned: Array<{ id: string; name: string; emoji: string; bonusPoints: number }>;
}): AwardMeta | undefined {
	if (award.pointsAwarded === 0 && award.badgesEarned.length === 0) return undefined;
	return {
		pointsAwarded: award.pointsAwarded,
		streakDays: award.streakDays,
		...(award.badgesEarned.length > 0 ? { badgesEarned: award.badgesEarned } : {}),
	};
}
