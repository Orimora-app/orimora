/**
 * Audit-log helper for MCP write tools (F-08-008).
 *
 * `ai.chat` and `ai.images.generate` already write `logAuditEvent` rows
 * directly inside their route handlers. The MCP write tools (`create_document`,
 * `update_document`, `delete_document`, `append_to_document`,
 * `prepend_to_document`, `insert_after_heading`, `quick_capture`,
 * `journal_append`) historically did not — leaving a forensic gap when
 * incident response asked "who deleted Doc X over MCP?". This helper
 * normalises those writes to one shape so the regular service-layer audit
 * trail is augmented with the MCP-specific bits the operator needs:
 *
 *   - The credential is the most useful identifier for multi-key setups
 *     (tooling teams that issue one key per tool / per integration). The
 *     downstream service-layer audit row only knows the user; `metadata`
 *     names the credential so the two trails can be cross-referenced:
 *     `authKind: 'api_key'` with `apiKeyId`, or `authKind: 'oauth'` with
 *     `oauthClientId` (stable) and `oauthTokenId` (changes on every refresh).
 *   - The MCP `tool` name (`create_document`, `quick_capture`, ...) lets
 *     operators scope an investigation to one tool.
 *   - Service-action verbs (`document.create`, `document.update`,
 *     `document.delete`, `document.append`, `document.prepend`,
 *     `document.insert_after_heading`, `brain.quick_capture`,
 *     `brain.journal_append`) match the existing `audit_events.action`
 *     vocabulary used by the cookie-session paths so dashboards can group
 *     by action across sources.
 *
 * The helper swallows DB errors and only logs them — an audit-store outage
 * must NEVER block a successful write that already committed to the
 * primary store. The structured warn lets monitoring catch persistent
 * failures.
 */

import type { DbOrTx } from '../db';
import type { ValidatedApiKey } from '../services/api-keys';
import { credentialAuditMetadata, logAuditEvent } from '../services/audit';
import { logger } from '../logger';

export type McpToolName =
	| 'create_document'
	| 'update_document'
	| 'patch_document'
	| 'delete_document'
	| 'append_to_document'
	| 'prepend_to_document'
	| 'insert_after_heading'
	| 'quick_capture'
	| 'journal_append'
	| 'upload_image'
	| 'move_document'
	| 'copy_document'
	| 'assign_tags'
	| 'remove_tags'
	| 'restore_document';

export type McpAuditAction =
	| 'document.create'
	| 'document.update'
	| 'document.delete'
	| 'document.append'
	| 'document.prepend'
	| 'document.insert_after_heading'
	| 'brain.quick_capture'
	| 'brain.journal_append'
	| 'attachment.upload'
	| 'document.move'
	| 'document.copy'
	| 'document.restore';

export interface LogMcpMutationParams {
	db: DbOrTx;
	auth: ValidatedApiKey;
	tool: McpToolName;
	action: McpAuditAction;
	resourceId?: string;
	metadata?: Record<string, unknown>;
}

export async function logMcpMutation(params: LogMcpMutationParams): Promise<void> {
	const { db, auth, tool, action, resourceId, metadata } = params;
	const credential = credentialAuditMetadata(auth);
	try {
		await logAuditEvent(db, {
			teamId: auth.teamId,
			actorId: auth.userId,
			action,
			resourceType: 'document',
			resourceId,
			metadata: { ...metadata, ...credential, mcpTool: tool, source: 'mcp' },
		});
	} catch (err) {
		logger.warn('MCP audit log write failed', {
			error: err instanceof Error ? err.message : String(err),
			tool,
			action,
			...credential,
			teamId: auth.teamId,
		});
	}
}
