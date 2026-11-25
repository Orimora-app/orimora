import { eq } from 'drizzle-orm';
import { teams, users } from '#lib/server/db/schema/index.ts';
import { firstRowOrThrow, type DbOrTx } from '#lib/server/db/index.ts';
import { bootstrapTeamGroups } from '#lib/server/setup/bootstrapSystemGroups.ts';
import { updateUserSystemGroup } from './groups';
import { logger } from '#lib/server/logger.ts';
import { userRepository } from '#lib/server/repositories/userRepository.ts';
import { teamRepository } from '#lib/server/repositories/teamRepository.ts';

function slugify(name: string): string {
	return name
		.toLowerCase()
		.trim()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-|-$/g, '');
}

export interface ProvisionTeamResult {
	teamId: string;
	ownerEmail: string | null;
	ownerName: string | null;
}

/**
 * Use-case: provision a brand-new team for its first owner — create the team
 * (unique slug), bootstrap its system groups, attach the owner as system admin,
 * and pivot them into the `Admins` group.
 *
 * Runs the four writes in ONE transaction so a partial failure can never leave a
 * team without its owner/admin (the reviewer's "a change must not produce
 * side-effects" concern, in the DB context). The welcome email is a post-commit
 * side-effect and stays with the caller.
 */
export async function provisionTeamForOwner(
	db: DbOrTx,
	input: { ownerId: string; teamName: string }
): Promise<ProvisionTeamResult> {
	const baseSlug = slugify(input.teamName);
	let slug = baseSlug;
	let attempt = 0;
	// Pre-compute a free slug. A rare race still fails loud on the unique index
	// inside the transaction below (→ rollback, never a half-provisioned team).
	while (true) {
		const [existing] = await db
			.select({ id: teams.id })
			.from(teams)
			.where(eq(teams.slug, slug))
			.limit(1);
		if (!existing) break;
		attempt++;
		slug = `${baseSlug}-${attempt}`;
	}

	return db.transaction(async (tx) => {
		const team = firstRowOrThrow(
			await teamRepository
				// OWN-1: the provisioning owner is the team's protected owner from the
				// start (the user row already exists — it's `input.ownerId`).
				.insert(tx, { name: input.teamName, slug, ownerUserId: input.ownerId })
				.returning({ id: teams.id }),
			'provisionTeamForOwner:team'
		);

		// Order matters: groups must exist before the owner is attached and pivoted
		// into Admins via the shared service (last-admin guard, identical to the UI).
		await bootstrapTeamGroups(tx, team.id);
		await userRepository.update(
			tx,
			{ id: input.ownerId },
			{ teamId: team.id, isSystemAdmin: true }
		);

		const adminAssignment = await updateUserSystemGroup(tx, input.ownerId, team.id, 'Admins');
		if (!adminAssignment.success) {
			// Non-fatal (matches prior behaviour): the is_system_admin flag set above
			// is the lockout-proof source of truth; group membership can be repaired.
			logger.error('provisionTeamForOwner: failed to attach owner to Admins group', {
				userId: input.ownerId,
				teamId: team.id,
				reason: adminAssignment.reason,
			});
		}

		const [owner] = await tx
			.select({ email: users.email, name: users.name })
			.from(users)
			.where(eq(users.id, input.ownerId))
			.limit(1);

		return {
			teamId: team.id,
			ownerEmail: owner?.email ?? null,
			ownerName: owner?.name ?? null,
		};
	});
}
