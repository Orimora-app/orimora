import { describe, expect, it } from 'vitest';
import { eq, and } from 'drizzle-orm';
import * as OTPAuth from 'otpauth';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';
import { createApiRequestEvent } from '../../../tests/helpers/mock-api-event';
import type { Capability } from '#lib/server/policies/capabilities.ts';
import {
	groups as groupsTable,
	groupMemberships,
	mfaTotp,
	users,
	type User,
} from '#lib/server/db/schema/index.ts';
import { decrypt } from '#lib/server/crypto.ts';
import { config } from '#lib/server/config.ts';
import { startEnrollment, confirmEnrollment } from '#lib/server/services/mfa.ts';
import { POST } from './+server';

/**
 * Route-level tests for `/api/groups.addMember` — focused on the E2.6 step-up
 * gate. Adding a member to a *system* group (Admins holds all capabilities) is
 * a privilege-escalation path equivalent to `users.updateSystemGroup`, so it
 * must require a fresh factor when the caller has one. A custom group is not
 * gated; a caller with no factor passes (soft gate, no lockout).
 */
describe('POST /api/groups.addMember — E2.6 step-up gate', () => {
	const { getDb } = useTestTransaction();

	function codeFor(secret: string): string {
		return new OTPAuth.TOTP({
			issuer: 'Orimora',
			algorithm: 'SHA1',
			digits: 6,
			period: 30,
			secret: OTPAuth.Secret.fromBase32(secret),
		}).generate();
	}

	async function enableMfa(userId: string, email: string) {
		const db = getDb();
		await startEnrollment(db, userId, email);
		const [row] = await db.select().from(mfaTotp).where(eq(mfaTotp.userId, userId));
		const secret = decrypt(row!.secretEncrypted, config.mfaEncryptionKey);
		await confirmEnrollment(db, userId, codeFor(secret));
	}

	async function provision(suffix: string) {
		const db = getDb();
		const seed = await seedTestTeam(`addmember-${suffix}`, db);
		const [adminsGroup, customGroup] = await db
			.insert(groupsTable)
			.values([
				{ teamId: seed.team.id, name: 'Admins', isSystem: true },
				{ teamId: seed.team.id, name: 'Marketing', isSystem: false },
			])
			.returning();
		const target = takeFirst(
			await db
				.insert(users)
				.values({ email: `t-${suffix}@example.com`, name: 'Target', teamId: seed.team.id })
				.returning(),
			'addMember:target'
		);
		return { db, seed, adminsGroup: adminsGroup!, customGroup: customGroup!, target };
	}

	// An admin: can manage groups AND grant the Admins group (group.manage).
	function caps(): Set<Capability> {
		return new Set<Capability>(['member.manage_groups', 'group.manage']);
	}

	it('403 step_up_required: adding to a system group when the caller has a factor', async () => {
		const { db, seed, adminsGroup, target } = await provision('gate');
		await enableMfa(seed.user.id, seed.user.email);

		const event = createApiRequestEvent({
			db,
			user: { ...seed.user, isSystemAdmin: false } as User,
			capabilities: caps(),
			method: 'POST',
			path: '/api/groups.addMember',
			body: { groupId: adminsGroup.id, userId: target.id },
		});

		// requireStepUp throws a SvelteKit error (no step-up cookie present).
		await expect(POST(event)).rejects.toMatchObject({
			status: 403,
			body: { code: 'step_up_required' },
		});

		const memberships = await db
			.select({ id: groupMemberships.userId })
			.from(groupMemberships)
			.where(
				and(
					eq(groupMemberships.groupId, adminsGroup.id),
					eq(groupMemberships.userId, target.id)
				)
			);
		expect(memberships.length).toBe(0); // not added — gate blocked it
	});

	it('200: adding to a custom (non-system) group is NOT gated even with a factor', async () => {
		const { db, seed, customGroup, target } = await provision('custom');
		await enableMfa(seed.user.id, seed.user.email);

		const event = createApiRequestEvent({
			db,
			user: { ...seed.user, isSystemAdmin: false } as User,
			capabilities: caps(),
			method: 'POST',
			path: '/api/groups.addMember',
			body: { groupId: customGroup.id, userId: target.id },
		});

		const res = await POST(event);
		expect(res.status).toBe(200);
	});

	it('200 soft gate: a caller with no factor can add to a system group (no lockout)', async () => {
		const { db, seed, adminsGroup, target } = await provision('softgate');
		// No MFA enrolled, no passkey → hasStepUpFactor is false → gate is a no-op.

		const event = createApiRequestEvent({
			db,
			user: { ...seed.user, isSystemAdmin: false } as User,
			capabilities: caps(),
			method: 'POST',
			path: '/api/groups.addMember',
			body: { groupId: adminsGroup.id, userId: target.id },
		});

		const res = await POST(event);
		expect(res.status).toBe(200);
	});

	it('403: member.manage_groups WITHOUT group.manage cannot add to Admins (F2 escalation block)', async () => {
		const { db, seed, adminsGroup, target } = await provision('escalate');
		const event = createApiRequestEvent({
			db,
			user: { ...seed.user, isSystemAdmin: false } as User,
			// Editor-like: can manage group membership, but NOT grant Admins.
			capabilities: new Set<Capability>(['member.manage_groups']),
			method: 'POST',
			path: '/api/groups.addMember',
			body: { groupId: adminsGroup.id, userId: target.id },
		});

		const res = await POST(event);
		expect(res.status).toBe(403);
		const memberships = await db
			.select({ id: groupMemberships.userId })
			.from(groupMemberships)
			.where(eq(groupMemberships.groupId, adminsGroup.id));
		expect(memberships.length).toBe(0); // not added
	});
});
