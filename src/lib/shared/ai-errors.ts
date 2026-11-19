/**
 * Error codes shared between the AI endpoints and the editor. A code lets the
 * client react to a specific condition (show a setup hint) without matching on
 * the human-readable message.
 */

/** The team has no text provider configured, so `/api/ai.chat` cannot run. */
export const AI_NOT_CONFIGURED = 'AI_NOT_CONFIGURED';
