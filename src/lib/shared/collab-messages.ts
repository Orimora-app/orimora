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

/** The generation of the document's Yjs state, sent once after connecting. */
export const COLLAB_GENERATION_MESSAGE = 'orimora:generation';

export interface CollabGenerationMessage {
	type: typeof COLLAB_GENERATION_MESSAGE;
	generation: string;
	/** Base64 Yjs snapshot of what is stored in the database right now. */
	snapshot: string;
}

/** Parses a stateless payload; `null` for anything that is not a generation message. */
export function parseCollabGenerationMessage(payload: string): CollabGenerationMessage | null {
	try {
		const data: unknown = JSON.parse(payload);
		if (
			typeof data === 'object' &&
			data !== null &&
			(data as { type?: unknown }).type === COLLAB_GENERATION_MESSAGE &&
			typeof (data as { generation?: unknown }).generation === 'string' &&
			typeof (data as { snapshot?: unknown }).snapshot === 'string'
		) {
			return data as CollabGenerationMessage;
		}
	} catch {
		return null; // Not JSON: not one of ours.
	}
	return null;
}

/**
 * The server stored the document as described by this Yjs snapshot (base64:
 * state vector and delete set). Sent to every editor after each successful
 * store: only then is a change safe, and only then may the browser drop its
 * local copy of it. A state vector alone would miss changes that only delete.
 */
export const COLLAB_STORED_MESSAGE = 'orimora:stored';

export interface CollabStoredMessage {
	type: typeof COLLAB_STORED_MESSAGE;
	snapshot: string;
}

/** Parses a stateless payload; `null` for anything that is not a stored message. */
export function parseCollabStoredMessage(payload: string): CollabStoredMessage | null {
	try {
		const data: unknown = JSON.parse(payload);
		if (
			typeof data === 'object' &&
			data !== null &&
			(data as { type?: unknown }).type === COLLAB_STORED_MESSAGE &&
			typeof (data as { snapshot?: unknown }).snapshot === 'string'
		) {
			return data as CollabStoredMessage;
		}
	} catch {
		return null; // Not JSON: not one of ours.
	}
	return null;
}
