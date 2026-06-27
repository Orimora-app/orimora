import { describe, it, expect, beforeAll } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { requireApiOrCapability, mapAppError } from './api-helpers';
import { DomainError, ValidationError, InfrastructureError } from './errors';
import { AccessDeniedError } from './services/access-control';
import type { Capability } from './policies/capabilities';
import { users } from './db/schema';
import { useTestTransaction, seedTestTeam, takeFirst } from '../../tests/helpers/db';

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

// Awaits an async throw and asserts its SvelteKit error `status` (+ message hint).
async function expectError(fn: () => Promise<unknown>, status: number, hint?: string) {
	try {
		await fn();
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
	it('throws 401 when no user is present', async () => {
		const event = makeEvent({ user: null, apiKey: null, capabilities: caps() });
		await expectError(
			() => requireApiOrCapability(event, { capability: 'document.create', scope: 'write' }),
			401
		);
	});

	it('throws 401 when user has no team', async () => {
		const event = makeEvent({
			user: { id: USER_ID, email: 'x@y.z', teamId: '' as unknown as string },
			apiKey: null,
			capabilities: caps(),
		});
		await expectError(
			() => requireApiOrCapability(event, { capability: 'document.create', scope: 'write' }),
			401
		);
	});
});

// ── API-key path: scope gate (throws before any DB load) ─────────────────────

describe('requireApiOrCapability — API-key scope gate', () => {
	const baseUser = { id: USER_ID, teamId: TEAM_ID, email: 'a@b.c' };

	it('rejects API-key callers when write scope is missing', async () => {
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
		await expectError(
			() => requireApiOrCapability(event, { capability: 'document.create', scope: 'write' }),
			403,
			'write scope'
		);
	});

	it('rejects API-key callers when read scope is missing', async () => {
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
		await expectError(
			() => requireApiOrCapability(event, { capability: 'document.create', scope: 'read' }),
			403,
			'read scope'
		);
	});
});

// ── API-key path: capability gate (Model A, policies/CLAUDE.md L-4) ───────────
// The key authorizes as its OWNER's CURRENT capabilities — a key never grants
// more than its owner. Needs a real DB so serviceActorForApiKey loads them.

describe('requireApiOrCapability — API-key capability gate (Model A)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let adminUserId: string;
	let viewerUserId: string;

	beforeAll(async () => {
		const db = getDb();
		// seedTestTeam's user is a system admin (bypasses capability checks).
		const { team, user } = await seedTestTeam('api-cap-' + Date.now(), db);
		teamId = team.id;
		adminUserId = user.id;
		// A bare non-admin user with no group memberships → no capabilities.
		const viewer = takeFirst(
			await db
				.insert(users)
				.values({
					email: `viewer-${Date.now()}@example.com`,
					name: 'Viewer',
					teamId,
					isSystemAdmin: false,
				})
				.returning()
		);
		viewerUserId = viewer.id;
	});

	function keyEvent(ownerId: string): RequestEvent {
		return makeEvent({
			user: { id: ownerId, teamId, email: 'k@b.c' },
			apiKey: {
				id: 'k1',
				userId: ownerId,
				teamId,
				scopes: ['read', 'write'],
				restrictedMode: false,
			},
			capabilities: caps(), // locals caps are irrelevant for API keys (owner caps loaded from DB)
			db: getDb(),
		});
	}

	it('passes for a system-admin owner with empty group capabilities (bypass)', async () => {
		const result = await requireApiOrCapability(keyEvent(adminUserId), {
			capability: 'document.delete_any',
			scope: 'write',
		});
		expect(result.apiKey?.id).toBe('k1');
		expect(result.actor.isSystemAdmin).toBe(true);
	});

	it('rejects a non-admin owner who lacks the capability (escalation closure)', async () => {
		await expectError(
			() =>
				requireApiOrCapability(keyEvent(viewerUserId), {
					capability: 'document.create',
					scope: 'write',
				}),
			403,
			'insufficient permissions'
		);
	});
});

// ── Cookie path (the F-04-002 fix) ────────────────────────────────────────

describe('requireApiOrCapability — cookie path (F-04-002 regression)', () => {
	const baseUser = { id: USER_ID, teamId: TEAM_ID, email: 'a@b.c', isSystemAdmin: false };

	it('lets cookie callers through when capability is held', async () => {
		const event = makeEvent({
			user: baseUser,
			apiKey: null,
			capabilities: caps('document.create'),
		});
		const result = await requireApiOrCapability(event, {
			capability: 'document.create',
			scope: 'write',
		});
		expect(result.user.id).toBe(USER_ID);
		expect(result.apiKey).toBeNull();
		expect(result.actor.capabilities.has('document.create')).toBe(true);
	});

	it('throws 403 when cookie caller lacks the capability — the actual F-04-002 fix', async () => {
		const event = makeEvent({ user: baseUser, apiKey: null, capabilities: caps() });
		await expectError(
			() => requireApiOrCapability(event, { capability: 'document.create', scope: 'write' }),
			403,
			'insufficient permissions'
		);
	});

	it('rejects cookie caller for delete_any when only document.create is held', async () => {
		const event = makeEvent({
			user: baseUser,
			apiKey: null,
			capabilities: caps('document.create'),
		});
		await expectError(
			() =>
				requireApiOrCapability(event, {
					capability: 'document.delete_any',
					scope: 'write',
				}),
			403
		);
	});

	it('lets system-admin cookie callers through with empty capability set', async () => {
		const event = makeEvent({
			user: { ...baseUser, isSystemAdmin: true },
			apiKey: null,
			capabilities: caps(),
		});
		const result = await requireApiOrCapability(event, {
			capability: 'document.delete_any',
			scope: 'write',
		});
		expect(result.apiKey).toBeNull();
		expect(result.actor.isSystemAdmin).toBe(true);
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
