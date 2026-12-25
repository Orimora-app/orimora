import { describe, it, expect, beforeEach, vi } from 'vitest';

const insertSpy = vi.fn();
const failureSpy = vi.fn();

vi.mock('../services/audit-write-failures', () => ({
	recordAuditWriteFailure: (...args: unknown[]) => failureSpy(...args),
}));

import { logMcpMutation, type LogMcpMutationParams } from './audit-mcp';
import type { ValidatedApiKey } from '../services/api-keys';
import type { DB } from '../db';

const auth: ValidatedApiKey = {
	id: 'apikey-123',
	userId: 'user-1',
	teamId: 'team-1',
	scopes: ['read', 'write'] as const,
	restrictedMode: false,
	publishedOnly: false,
};

/** Hands the row the audit service would insert to `insertSpy`. */
const fakeDb = {
	insert: () => ({
		values: async (row: Record<string, unknown>) => insertSpy(row),
	}),
} as unknown as DB;

describe('logMcpMutation (F-08-008)', () => {
	beforeEach(() => {
		insertSpy.mockReset();
		failureSpy.mockReset();
	});

	it('records action, actor, and apiKeyId+mcpTool+source metadata', async () => {
		await logMcpMutation({
			db: fakeDb,
			auth,
			tool: 'create_document',
			action: 'document.create',
			resourceId: 'doc-1',
			metadata: { collectionId: 'col-1', published: true },
		});

		expect(insertSpy).toHaveBeenCalledTimes(1);
		const call = insertSpy.mock.calls[0]?.[0] as Record<string, unknown>;
		expect(call.teamId).toBe('team-1');
		expect(call.actorId).toBe('user-1');
		expect(call.action).toBe('document.create');
		expect(call.resourceType).toBe('document');
		expect(call.resourceId).toBe('doc-1');
		expect(call.metadata).toEqual({
			collectionId: 'col-1',
			published: true,
			authKind: 'api_key',
			apiKeyId: 'apikey-123',
			mcpTool: 'create_document',
			source: 'mcp',
		});
	});

	it('should record the OAuth client instead of an API key for an OAuth caller', async () => {
		await logMcpMutation({
			db: fakeDb,
			auth: { ...auth, id: 'token-row-9', oauthClientId: 'client-abc' },
			tool: 'update_document',
			action: 'document.update',
			resourceId: 'doc-1',
		});

		const call = insertSpy.mock.calls[0]?.[0] as Record<string, unknown>;
		expect(call.metadata).toEqual({
			authKind: 'oauth',
			oauthClientId: 'client-abc',
			oauthTokenId: 'token-row-9',
			mcpTool: 'update_document',
			source: 'mcp',
		});
	});

	it('omits resourceId when not provided (e.g. brain tool result without id)', async () => {
		await logMcpMutation({
			db: fakeDb,
			auth,
			tool: 'quick_capture',
			action: 'brain.quick_capture',
		});

		expect(insertSpy).toHaveBeenCalledTimes(1);
		const call = insertSpy.mock.calls[0]?.[0] as Record<string, unknown>;
		expect(call.resourceId).toBeNull();
		expect(call.metadata).toEqual({
			authKind: 'api_key',
			apiKeyId: 'apikey-123',
			mcpTool: 'quick_capture',
			source: 'mcp',
		});
	});

	it('should swallow a failed audit write and count it with tool and credential', async () => {
		const failure = new Error('DB down');
		insertSpy.mockRejectedValueOnce(failure);

		await expect(
			logMcpMutation({
				db: fakeDb,
				auth,
				tool: 'delete_document',
				action: 'document.delete',
				resourceId: 'doc-x',
			} satisfies LogMcpMutationParams)
		).resolves.toBeUndefined();

		expect(failureSpy).toHaveBeenCalledTimes(1);
		expect(failureSpy).toHaveBeenCalledWith('team-1', 'document.delete', failure, {
			mcpTool: 'delete_document',
			authKind: 'api_key',
			apiKeyId: 'apikey-123',
		});
	});
});
