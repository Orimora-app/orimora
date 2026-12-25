import { describe, it, expect, beforeEach, vi } from 'vitest';

const insertSpy = vi.fn();

vi.mock('../services/audit', async () => {
	const actual = await vi.importActual<typeof import('../services/audit')>('../services/audit');
	return {
		...actual,
		logAuditEvent: vi.fn(async (_db, params) => {
			insertSpy(params);
		}),
	};
});

const warnSpy = vi.fn();
vi.mock('../logger', () => ({
	logger: {
		warn: (...args: unknown[]) => warnSpy(...args),
		error: vi.fn(),
		info: vi.fn(),
		debug: vi.fn(),
	},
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

const fakeDb = { __isFakeDb: true } as unknown as DB;

describe('logMcpMutation (F-08-008)', () => {
	beforeEach(() => {
		insertSpy.mockReset();
		warnSpy.mockReset();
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
		expect(call.resourceId).toBeUndefined();
		expect(call.metadata).toEqual({
			authKind: 'api_key',
			apiKeyId: 'apikey-123',
			mcpTool: 'quick_capture',
			source: 'mcp',
		});
	});

	it('swallows DB errors and logs a warn (audit-store outage MUST NOT block writes)', async () => {
		const auditModule = await import('../services/audit');
		vi.mocked(auditModule.logAuditEvent).mockRejectedValueOnce(new Error('DB down'));

		await expect(
			logMcpMutation({
				db: fakeDb,
				auth,
				tool: 'delete_document',
				action: 'document.delete',
				resourceId: 'doc-x',
			} satisfies LogMcpMutationParams)
		).resolves.toBeUndefined();

		expect(warnSpy).toHaveBeenCalledTimes(1);
		const warnArgs = warnSpy.mock.calls[0];
		expect(warnArgs?.[0]).toBe('MCP audit log write failed');
		const ctx = warnArgs?.[1] as Record<string, unknown>;
		expect(ctx.tool).toBe('delete_document');
		expect(ctx.apiKeyId).toBe('apikey-123');
	});
});
