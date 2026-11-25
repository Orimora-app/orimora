/**
 * POST /api/users.unlinkSignIn — an admin removes a member's links to external
 * sign-in providers. Route-level rules against the real schema: capability,
 * fresh step-up, own team, protected owner, audit entry.
 */
import { describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { POST } from './+server';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import {
	auditEvents,
	teams,
	userIdentities,
	users,
	webauthnCredentials,
} from '#lib/server/db/schema/index.ts';
import { userIdentityRepository } from '#lib/server/repositories/userIdentityRepository.ts';
import { listTeamUserIdsWithSignInLink } from '#lib/server/services/sign-in-identities.ts';
import { STEP_UP_COOKIE, signStepUp } from '#lib/server/auth/step-up.ts';
import type { Capability } from '#lib/server/policies/capabilities.ts';

type Db = ReturnType<ReturnType<typeof useTestTransaction>['getDb']>;
const SESSION_ID = 'sess-unlink-sign-in';
let counter = 0;

describe('POST /api/users.unlinkSignIn', () => {
	const { getDb } = useTestTransaction();

	/** Owner, a second admin with a passkey, and a member linked to a provider. */
	async function seed() {
		const db = getDb();
		const suffix = `unlink-${Date.now()}-${++counter}`;
		const { team, user: owner } = await seedTestTeam(suffix, db);
		await db.update(teams).set({ ownerUserId: owner.id }).where(eq(teams.id, team.id));
		const [admin] = await db
			.insert(users)
			.values({ email: `admin-${suffix}@example.com`, name: 'Admin', teamId: team.id })
			.returning();
		const [member] = await db
			.insert(users)
			.values({ email: `member-${suffix}@example.com`, name: 'Member', teamId: team.id })
			.returning();
		await db
			.insert(webauthnCredentials)
			.values({ userId: admin!.id, credentialId: `cred-${suffix}`, publicKey: 'pk' });
		for (const user of [owner, member!]) {
			await userIdentityRepository.link(db, {
				userId: user.id,
				issuerKey: `test:${suffix}`,
				subject: `sub-${user.id}`,
				emailAtLink: user.email,
			});
		}
		return { db, team, owner, admin: admin!, member: member! };
	}

	function call(
		db: Db,
		actor: { id: string; teamId: string | null; email: string },
		targetUserId: string,
		opts: { steppedUp?: boolean; capabilities?: Capability[] } = {}
	) {
		const steppedUp = opts.steppedUp ?? true;
		const cookie = steppedUp ? signStepUp(SESSION_ID, 'passkey') : undefined;
		return POST({
			locals: {
				db,
				user: {
					id: actor.id,
					teamId: actor.teamId,
					email: actor.email,
					isSystemAdmin: false,
				},
				session: { id: SESSION_ID, userId: actor.id },
				capabilities: new Set<Capability>(opts.capabilities ?? ['member.suspend']),
			},
			request: new Request('http://localhost/api/users.unlinkSignIn', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ userId: targetUserId }),
			}),
			cookies: { get: (name: string) => (name === STEP_UP_COOKIE ? cookie : undefined) },
			getClientAddress: () => '203.0.113.30',
		} as never);
	}

	async function linkCount(db: Db, userId: string): Promise<number> {
		const rows = await db
			.select()
			.from(userIdentities)
			.where(eq(userIdentities.userId, userId));
		return rows.length;
	}

	it('should remove the member’s links and write the audit entry', async () => {
		const { db, team, admin, member } = await seed();
		expect(await listTeamUserIdsWithSignInLink(db, team.id)).toContain(member.id);

		const res = await call(db, admin, member.id);

		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ ok: true, data: { removed: 1 } });
		expect(await linkCount(db, member.id)).toBe(0);
		const entries = await db
			.select()
			.from(auditEvents)
			.where(
				and(
					eq(auditEvents.teamId, team.id),
					eq(auditEvents.action, 'user.sign_in_unlinked')
				)
			);
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({
			actorId: admin.id,
			resourceId: member.id,
			severity: 'warning',
			ipAddress: '203.0.113.30',
		});
	});

	it('should refuse a caller without member management', async () => {
		const { db, admin, member } = await seed();

		const res = await call(db, admin, member.id, { capabilities: [] });

		expect(res.status).toBe(403);
		expect(await linkCount(db, member.id)).toBe(1);
	});

	it('should ask for a fresh step-up first', async () => {
		const { db, admin, member } = await seed();

		await expect(call(db, admin, member.id, { steppedUp: false })).rejects.toMatchObject({
			status: 403,
			body: { code: 'step_up_required' },
		});
		expect(await linkCount(db, member.id)).toBe(1);
	});

	it('should protect the team owner from another admin', async () => {
		const { db, owner, admin } = await seed();

		const res = await call(db, admin, owner.id);

		expect(res.status).toBe(403);
		expect(await res.json()).toMatchObject({ details: { reason: 'owner_protected' } });
		expect(await linkCount(db, owner.id)).toBe(1);
	});

	it('should not reach a member of another team', async () => {
		const { db, admin } = await seed();
		const other = await seed();

		const res = await call(db, admin, other.member.id);

		expect(res.status).toBe(404);
		expect(await linkCount(db, other.member.id)).toBe(1);
	});
});
