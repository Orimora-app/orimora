import { describe, it, expect } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { requireApiOrCapability, mapAppError } from './api-helpers';
import { DomainError, ValidationError, InfrastructureError } from './errors';
import { AccessDeniedError } from './services/access-control';
import type { Capability } from './policies/capabilities';

// ── Test fixtures ──────────────────────────────────────────────────────────

const TEAM_ID = '00000000-0000-0000-0000-000000000001';
const USER_ID = '00000000-0000-0000-0000-000000000002';

interface MockLocals {
	user: { id: string; teamId: string; email: string; isSystemAdmin?: boolean } | null;
	apiKey: {
		id: string;
		userId: string;
		teamId: string;
		scopes: string[];
		restrictedMode: boolean;
	} | null;
	capabilities: Set<Capability>;
	session?: { id: string; userId: string };
	db?: unknown;
}

function makeEvent(locals: MockLocals): RequestEvent {
	return { locals } as unknown as RequestEvent;
}

function caps(...list: Capability[]): Set<Capability> {
	return new Set(list);
}

// Tries an SvelteKit error throw and returns its `status` for assertion.
function expectError(fn: () => unknown, status: number, hint?: string) {
	try {
		fn();
		throw new Error(`Expected throw with status ${status} but no error was thrown`);
	} catch (err) {
		const e = err as { status?: number; body?: { message?: string } };
		expect(e.status).toBe(status);
		if (hint) {
			const message = e.body?.message ?? String(err);
			expect(message.toLowerCase()).toContain(hint.toLowerCase());
		}
	}
}

// ── Auth gate ──────────────────────────────────────────────────────────────

describe('requireApiOrCapability — auth gate', () => {
	it('throws 401 when no user is present', () => {
		const event = makeEvent({ user: null, apiKey: null, capabilities: caps() });
		expectError(
			() => requireApiOrCapability(event, { capability: 'document.create', scope: 'write' }),
			401
		);
	});

	it('throws 401 when user has no team', () => {
		const event = makeEvent({
			user: { id: USER_ID, email: 'x@y.z', teamId: '' as unknown as string },
			apiKey: null,
			capabilities: caps(),
		});
		expectError(
			() => requireApiOrCapability(event, { capability: 'document.create', scope: 'write' }),
			401
		);
	});
});

// ── API-key path ───────────────────────────────────────────────────────────

describe('requireApiOrCapability — API-key path', () => {
	const baseUser = { id: USER_ID, teamId: TEAM_ID, email: 'a@b.c' };

	it('lets API-key callers through when scope matches', () => {
		const event = makeEvent({
			user: baseUser,
			apiKey: {
				id: 'k1',
				userId: USER_ID,
				teamId: TEAM_ID,
				scopes: ['read', 'write'],
				restrictedMode: false,
			},
			capabilities: caps(),
		});
		const result = requireApiOrCapability(event, {
			capability: 'document.create',
			scope: 'write',
		});
		expect(result.user.id).toBe(USER_ID);
		expect(result.apiKey?.id).toBe('k1');
		expect(result.capabilityUser).toBeNull();
	});

	it('rejects API-key callers when write scope is missing', () => {
		const event = makeEvent({
			user: baseUser,
			apiKey: {
				id: 'k1',
				userId: USER_ID,
				teamId: TEAM_ID,
				scopes: ['read'],
				restrictedMode: false,
			},
			capabilities: caps(),
		});
		expectError(
			() => requireApiOrCapability(event, { capability: 'document.create', scope: 'write' }),
			403,
			'write scope'
		);
	});

	it('rejects API-key callers when read scope is missing', () => {
		const event = makeEvent({
			user: baseUser,
			apiKey: {
				id: 'k1',
				userId: USER_ID,
				teamId: TEAM_ID,
				scopes: [],
				restrictedMode: false,
			},
			capabilities: caps(),
		});
		expectError(
			() => requireApiOrCapability(event, { capability: 'document.create', scope: 'read' }),
			403,
			'read scope'
		);
	});

	it('does NOT consult capabilities when an API-key is present', () => {
		// Even without any cookie capabilities, an API-key with the right scope
		// should pass — this is the documented contract.
		const event = makeEvent({
			user: baseUser,
			apiKey: {
				id: 'k1',
				userId: USER_ID,
				teamId: TEAM_ID,
				scopes: ['write'],
				restrictedMode: false,
			},
			capabilities: caps(), // empty capabilities — would block a cookie session
		});
		const result = requireApiOrCapability(event, {
			capability: 'document.create',
			scope: 'write',
		});
		expect(result.apiKey?.id).toBe('k1');
	});
});

// ── Cookie path (the F-04-002 fix) ────────────────────────────────────────

describe('requireApiOrCapability — cookie path (F-04-002 regression)', () => {
	const baseUser = { id: USER_ID, teamId: TEAM_ID, email: 'a@b.c', isSystemAdmin: false };

	it('lets cookie callers through when capability is held', () => {
		const event = makeEvent({
			user: baseUser,
			apiKey: null,
			capabilities: caps('document.create'),
		});
		const result = requireApiOrCapability(event, {
			capability: 'document.create',
			scope: 'write',
		});
		expect(result.user.id).toBe(USER_ID);
		expect(result.apiKey).toBeNull();
		expect(result.capabilityUser).not.toBeNull();
	});

	it('throws 403 when cookie caller lacks the capability — the actual F-04-002 fix', () => {
		// Previously requireUser would let this caller through because no
		// capability check existed in the v1 helper.
		const event = makeEvent({
			user: baseUser,
			apiKey: null,
			capabilities: caps(), // viewer-tier cookie session
		});
		expectError(
			() => requireApiOrCapability(event, { capability: 'document.create', scope: 'write' }),
			403,
			'insufficient permissions'
		);
	});

	it('throws 403 when cookie caller has a different capability than required', () => {
		const event = makeEvent({
			user: baseUser,
			apiKey: null,
			capabilities: caps('tag.use'), // wrong capability
		});
		expectError(
			() => requireApiOrCapability(event, { capability: 'document.create', scope: 'write' }),
			403
		);
	});

	it('rejects cookie caller for delete_any when only document.create is held', () => {
		const event = makeEvent({
			user: baseUser,
			apiKey: null,
			capabilities: caps('document.create'),
		});
		expectError(
			() =>
				requireApiOrCapability(event, {
					capability: 'document.delete_any',
					scope: 'write',
				}),
			403
		);
	});

	it('lets admin-tier cookie callers through (all capabilities)', () => {
		const event = makeEvent({
			user: baseUser,
			apiKey: null,
			capabilities: caps('document.create', 'document.delete_any', 'collection.create'),
		});
		const r1 = requireApiOrCapability(event, { capability: 'document.create', scope: 'write' });
		expect(r1.apiKey).toBeNull();
		const r2 = requireApiOrCapability(event, {
			capability: 'document.delete_any',
			scope: 'write',
		});
		expect(r2.apiKey).toBeNull();
	});

	it('lets system-admin cookie callers through with empty capability set', () => {
		// System admins bypass all capability checks (documented in policies/index.ts can()).
		const event = makeEvent({
			user: { ...baseUser, isSystemAdmin: true },
			apiKey: null,
			capabilities: caps(),
		});
		const result = requireApiOrCapability(event, {
			capability: 'document.delete_any',
			scope: 'write',
		});
		expect(result.apiKey).toBeNull();
		expect(result.capabilityUser?.isSystemAdmin).toBe(true);
	});
});

describe('mapAppError (taxonomy → fail() contract)', () => {
	const TRACKER_KEY = Symbol.for('orimora.observability.errorTracker');

	it('maps DomainError to 400 with its message', () => {
		expect(mapAppError(new DomainError('over quota'))).toEqual({
			status: 400,
			message: 'over quota',
		});
	});

	it('maps ValidationError to 422 with its message', () => {
		expect(mapAppError(new ValidationError('bad cursor'))).toEqual({
			status: 422,
			message: 'bad cursor',
		});
	});

	it('delegates AccessDeniedError NOT_FOUND to 404 (no enumeration)', () => {
		expect(
			mapAppError(new AccessDeniedError('NOT_FOUND', { kind: 'document', id: 'x' }))
		).toEqual({
			status: 404,
			message: 'Not found',
		});
	});

	it('returns null for an unknown error so the caller rethrows (→ 500)', () => {
		expect(mapAppError(new Error('boom'))).toBeNull();
	});

	it('escalates InfrastructureError to the tracker (fatal) and returns 503', () => {
		const captured: Array<Record<string, unknown>> = [];
		const g = globalThis as Record<symbol, unknown>;
		const prev = g[TRACKER_KEY];
		g[TRACKER_KEY] = {
			enabled: true,
			captureException: (_e: unknown, ctx?: Record<string, unknown>) =>
				captured.push(ctx ?? {}),
			captureMessage: () => {},
		};
		try {
			expect(mapAppError(new InfrastructureError('db'))).toEqual({
				status: 503,
				message: 'Service temporarily unavailable',
			});
			expect(captured[0]?.level).toBe('fatal');
			expect((captured[0]?.tags as Record<string, unknown> | undefined)?.subsystem).toBe(
				'db'
			);
		} finally {
			g[TRACKER_KEY] = prev;
		}
	});
});
