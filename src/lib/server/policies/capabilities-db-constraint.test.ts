import { describe, it, expect } from 'vitest';

import { CAPABILITIES } from './capabilities';
import { createGroup } from '#lib/server/services/groups.ts';
import { groupCapabilities } from '#lib/server/db/schema/index.ts';
import { useTestTransaction, seedTestTeam } from '../../../tests/helpers/db';

/**
 * Guards the drift that broke production: a capability added to the CAPABILITIES
 * registry (code) but not to the hard-coded `group_capabilities` CHECK constraint
 * (migrations 0066 / 0080). Such drift makes `bootstrapSystemGroups` fail on every
 * login with a 23514 constraint violation. The schema's declarative `check()` is
 * generated from CAPABILITIES, but the DB constraint is a hand-written list — so a
 * new capability needs its own migration, and this test fails until it exists.
 */
describe('group_capabilities CHECK constraint ↔ CAPABILITIES registry', () => {
	const { getDb } = useTestTransaction();

	it('accepts every capability in the CAPABILITIES registry', async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('cap-constraint-' + Date.now(), db);
		const group = await createGroup(db, team.id, user.id, { name: 'Constraint Test' });

		// One batch insert of all registry capabilities — if any value is missing
		// from the DB CHECK, the whole insert fails and names the offending row.
		await expect(
			db
				.insert(groupCapabilities)
				.values(CAPABILITIES.map((capability) => ({ groupId: group.id, capability })))
		).resolves.toBeDefined();
	});
});
