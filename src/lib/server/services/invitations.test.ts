import { describe, it, expect, beforeAll } from 'vitest';
import {
	createInvitation,
	verifyInviteToken,
	verifyInviteSignedLink,
	acceptInvitation,
	acceptInvitationBySignedLink,
	revokeInvitation,
	listPendingInvitations,
	buildInviteUrl,
	signInvitationId,
	verifyInvitationIdSignature,
	InvitationDomainError,
	InviteAccountConflictError,
} from './invitations';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';
import { bootstrapTeamGroups } from '../setup/bootstrapSystemGroups';
import { teams } from '#lib/server/db/schema/index.ts';
import { eq } from 'drizzle-orm';

// ── Unit Tests: buildInviteUrl ────────────────────────────────────────────────

describe('buildInviteUrl', () => {
	it('returns a valid URL', () => {
		const url = buildInviteUrl('abc123');
		expect(url).toContain('/invite?token=abc123');
	});

	it('includes the full token', () => {
		const token = 'a'.repeat(64);
		expect(buildInviteUrl(token)).toContain(encodeURIComponent(token));
	});
});

describe('signInvitationId / verifyInvitationIdSignature', () => {
	const id = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';

	it('accepts a valid signature', () => {
		const sig = signInvitationId(id);
		expect(sig).toHaveLength(64);
		expect(verifyInvitationIdSignature(id, sig)).toBe(true);
	});

	it('rejects an invalid signature', () => {
		const wrong = 'b'.repeat(64);
		expect(verifyInvitationIdSignature(id, wrong)).toBe(false);
	});

	it('rejects a tampered length', () => {
		expect(verifyInvitationIdSignature(id, 'abc')).toBe(false);
	});
});

// ── Integration Tests ─────────────────────────────────────────────────────────

describe('Invitations Service (Integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('inv-' + Date.now(), db);
		teamId = team.id;
		userId = user.id;
		// Mirror production: system groups are bootstrapped lazily by
		// hooks.server.ts on first request. The invitation-accept path
		// relies on the Members/Viewers system groups existing
		// (ADR 0004 Phase 1.3+).
		await bootstrapTeamGroups(db, teamId);
	});

	describe('createInvitation', () => {
		it('creates an invitation and returns a token', async () => {
			const db = getDb();
			const { token, email, id } = await createInvitation(
				db,
				teamId,
				userId,
				'new@example.com'
			);

			expect(token).toHaveLength(64); // 32 bytes hex
			expect(email).toBe('new@example.com');
			expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
		});

		it('normalizes the email to lowercase', async () => {
			const db = getDb();
			const { email } = await createInvitation(db, teamId, userId, 'UPPER@Example.COM');
			expect(email).toBe('upper@example.com');
		});

		it('enforces the team allowed-domains policy (E1.1)', async () => {
			const db = getDb();
			const { team, user } = await seedTestTeam('inv-domains-' + Date.now(), db);
			await db
				.update(teams)
				.set({ allowedDomains: 'acme.com, acme.de' })
				.where(eq(teams.id, team.id));

			// Out-of-policy domain → rejected.
			await expect(
				createInvitation(db, team.id, user.id, 'mallory@evil.com')
			).rejects.toBeInstanceOf(InvitationDomainError);

			// In-policy domain (case-insensitive) → allowed.
			const ok = await createInvitation(db, team.id, user.id, 'Alice@ACME.com');
			expect(ok.email).toBe('alice@acme.com');
		});

		it('throws an error when the email is already a member', async () => {
			const db = getDb();
			// userId belongs to teamId → already a member
			const { users } = await import('#lib/server/db/schema/index.ts');
			const { eq } = await import('drizzle-orm');
			const member = takeFirst(
				await db.select({ email: users.email }).from(users).where(eq(users.id, userId)),
				'invitations:existingMember'
			);

			await expect(createInvitation(db, teamId, userId, member.email)).rejects.toThrow(
				'already a member'
			);
		});

		it('revokes a previous pending invitation for the same email', async () => {
			const db = getDb();
			const email = `dup-${Date.now()}@example.com`;

			const { token: t1 } = await createInvitation(db, teamId, userId, email);
			const { token: t2 } = await createInvitation(db, teamId, userId, email);

			// The old invitation should be invalid
			expect(await verifyInviteToken(db, t1)).toBeNull();
			// The new invitation should be valid
			expect(await verifyInviteToken(db, t2)).not.toBeNull();
		});
	});

	describe('verifyInviteToken', () => {
		it('returns InvitationDetails for a valid token', async () => {
			const db = getDb();
			const { token } = await createInvitation(
				db,
				teamId,
				userId,
				`verify-${Date.now()}@example.com`
			);

			const details = await verifyInviteToken(db, token);
			expect(details).not.toBeNull();
			expect(details?.teamId).toBe(teamId);
			expect(details?.role).toBe('member');
		});

		it('returns null for an unknown token', async () => {
			const db = getDb();
			expect(await verifyInviteToken(db, 'nonexistent-token')).toBeNull();
		});

		it('respects the role option', async () => {
			const db = getDb();
			const { token } = await createInvitation(
				db,
				teamId,
				userId,
				`viewer-${Date.now()}@example.com`,
				'viewer'
			);
			const details = await verifyInviteToken(db, token);
			expect(details?.role).toBe('viewer');
		});
	});

	describe('acceptInvitation', () => {
		it('creates a new user and returns the userId', async () => {
			const db = getDb();
			const email = `accept-${Date.now()}@example.com`;
			const { token } = await createInvitation(db, teamId, userId, email);

			const newUserId = await acceptInvitation(db, token);
			expect(newUserId).toBeTruthy();

			// The user now exists with the correct team
			const { users } = await import('#lib/server/db/schema/index.ts');
			const { eq } = await import('drizzle-orm');
			const u = takeFirst(
				await db.select().from(users).where(eq(users.id, newUserId!)),
				'invitations:acceptedUser'
			);
			expect(u.email).toBe(email);
			expect(u.teamId).toBe(teamId);
		});

		it('refuses to move an existing member of another team (A3-H-3)', async () => {
			const db = getDb();
			// A user who already belongs to a DIFFERENT team.
			const other = await seedTestTeam('inv-other-' + Date.now(), db);
			// Invite that user's email into THIS team.
			const { token } = await createInvitation(db, teamId, userId, other.user.email);
			// Accepting must refuse (not silently move the account across tenants).
			await expect(acceptInvitation(db, token)).rejects.toThrow(InviteAccountConflictError);
			// The victim still belongs to their original team.
			const { users } = await import('#lib/server/db/schema/index.ts');
			const { eq } = await import('drizzle-orm');
			const u = takeFirst(
				await db.select().from(users).where(eq(users.id, other.user.id)),
				'invitations:victim'
			);
			expect(u.teamId).toBe(other.team.id);
		});

		it('marks the token as used (single-use)', async () => {
			const db = getDb();
			const { token } = await createInvitation(
				db,
				teamId,
				userId,
				`once-${Date.now()}@example.com`
			);

			await acceptInvitation(db, token);

			// A second accept attempt should return null
			const result = await acceptInvitation(db, token);
			expect(result).toBeNull();
		});

		it('returns null for an invalid token', async () => {
			const db = getDb();
			expect(await acceptInvitation(db, 'bogus')).toBeNull();
		});

		// F-03-018b regression guard: invitation-accept must not write the
		// deprecated `users.role` column (blocks v0.2.0 DROP COLUMN). The
		// system-group membership is the source of truth from Phase 1.3+.
		it('leaves users.role NULL and creates the correct system-group membership (F-03-018b)', async () => {
			const db = getDb();
			const email = `f018b-member-${Date.now()}@example.com`;
			const { token } = await createInvitation(db, teamId, userId, email, 'member');

			const newUserId = await acceptInvitation(db, token);
			expect(newUserId).toBeTruthy();

			const { users, groups, groupMemberships } =
				await import('#lib/server/db/schema/index.ts');
			const { eq, and } = await import('drizzle-orm');

			const u = takeFirst(
				await db.select().from(users).where(eq(users.id, newUserId!)),
				'f018b:member:user'
			);
			expect(u.role).toBeNull();
			expect(u.teamId).toBe(teamId);

			const memberships = await db
				.select({ groupName: groups.name, isSystem: groups.isSystem })
				.from(groupMemberships)
				.innerJoin(groups, eq(groupMemberships.groupId, groups.id))
				.where(and(eq(groupMemberships.userId, newUserId!), eq(groups.isSystem, true)));
			expect(memberships).toHaveLength(1);
			expect(memberships[0]?.groupName).toBe('Members');
		});

		it('leaves users.role NULL for viewer invites too (F-03-018b)', async () => {
			const db = getDb();
			const email = `f018b-viewer-${Date.now()}@example.com`;
			const { token } = await createInvitation(db, teamId, userId, email, 'viewer');

			const newUserId = await acceptInvitation(db, token);
			expect(newUserId).toBeTruthy();

			const { users, groups, groupMemberships } =
				await import('#lib/server/db/schema/index.ts');
			const { eq, and } = await import('drizzle-orm');

			const u = takeFirst(
				await db.select().from(users).where(eq(users.id, newUserId!)),
				'f018b:viewer:user'
			);
			expect(u.role).toBeNull();

			const memberships = await db
				.select({ groupName: groups.name })
				.from(groupMemberships)
				.innerJoin(groups, eq(groupMemberships.groupId, groups.id))
				.where(and(eq(groupMemberships.userId, newUserId!), eq(groups.isSystem, true)));
			expect(memberships.map((m) => m.groupName)).toEqual(['Viewers']);
		});
	});

	describe('acceptInvitationBySignedLink', () => {
		it('accepts an invitation via a signed link', async () => {
			const db = getDb();
			const email = `signed-${Date.now()}@example.com`;
			const { id } = await createInvitation(db, teamId, userId, email);
			const sig = signInvitationId(id);

			expect(await verifyInviteSignedLink(db, id, sig)).not.toBeNull();

			const newUserId = await acceptInvitationBySignedLink(db, id, sig);
			expect(newUserId).toBeTruthy();

			const { users } = await import('#lib/server/db/schema/index.ts');
			const { eq } = await import('drizzle-orm');
			const u = takeFirst(
				await db.select().from(users).where(eq(users.id, newUserId!)),
				'invitations:signedAcceptedUser'
			);
			expect(u.email).toBe(email);
			expect(u.teamId).toBe(teamId);
		});

		it('returns null for an invalid signature', async () => {
			const db = getDb();
			const email = `bad-sig-${Date.now()}@example.com`;
			const { id } = await createInvitation(db, teamId, userId, email);
			const wrongSig = '0'.repeat(64);
			expect(await acceptInvitationBySignedLink(db, id, wrongSig)).toBeNull();
		});
	});

	describe('listPendingInvitations', () => {
		it('lists only pending invitations of the team', async () => {
			const db = getDb();
			const email = `list-${Date.now()}@example.com`;
			await createInvitation(db, teamId, userId, email);

			const pending = await listPendingInvitations(db, teamId);
			expect(pending.some((i) => i.email === email)).toBe(true);
			expect(pending.every((i) => i.role !== undefined)).toBe(true);
		});

		it('does not show accepted invitations', async () => {
			const db = getDb();
			const email = `accepted-${Date.now()}@example.com`;
			const { token } = await createInvitation(db, teamId, userId, email);
			await acceptInvitation(db, token);

			const pending = await listPendingInvitations(db, teamId);
			expect(pending.some((i) => i.email === email)).toBe(false);
		});
	});

	describe('revokeInvitation', () => {
		it('revokes an invitation', async () => {
			const db = getDb();
			const email = `revoke-${Date.now()}@example.com`;
			const { token } = await createInvitation(db, teamId, userId, email);

			const before = await listPendingInvitations(db, teamId);
			const inv = before.find((i) => i.email === email)!;
			expect(inv).toBeDefined();

			const revoked = await revokeInvitation(db, inv.id, teamId);
			expect(revoked).toBe(true);

			// The token should be invalid afterwards
			expect(await verifyInviteToken(db, token)).toBeNull();
		});

		it('returns false for a non-existent ID', async () => {
			const db = getDb();
			const result = await revokeInvitation(
				db,
				'00000000-0000-0000-0000-000000000000',
				teamId
			);
			expect(result).toBe(false);
		});
	});
});
