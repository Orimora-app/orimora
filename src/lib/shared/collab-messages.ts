/**
 * Stateless messages the collaboration server sends to an editor, shared by
 * server and client.
 */
/** What a client is shown about an award: XP and badge toasts. */
export interface AwardMeta {
	badgesEarned?: Array<{ id: string; name: string; emoji: string; bonusPoints: number }>;
	streakDays?: number;
	pointsAwarded?: number;
}

/** XP and badges earned by the change this editor's user just made. */
export const COLLAB_AWARD_MESSAGE = 'orimora:award';

export interface CollabAwardMessage {
	type: typeof COLLAB_AWARD_MESSAGE;
	meta: AwardMeta;
}

/** Parses a stateless payload; `null` for anything that is not an award message. */
export function parseCollabAwardMessage(payload: string): CollabAwardMessage | null {
	try {
		const data: unknown = JSON.parse(payload);
		if (
			typeof data === 'object' &&
			data !== null &&
			(data as { type?: unknown }).type === COLLAB_AWARD_MESSAGE &&
			typeof (data as { meta?: unknown }).meta === 'object'
		) {
			return data as CollabAwardMessage;
		}
	} catch {
		return null; // Not JSON: not one of ours.
	}
	return null;
}
