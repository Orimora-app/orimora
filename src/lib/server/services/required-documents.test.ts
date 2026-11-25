import { describe, expect, it } from 'vitest';
import {
	completeRequiredDocument,
	createRequiredDocument,
	getAffectedUserIds,
	getRequiredDocStatus,
	getRequiredDocAssignment,
	getAdminRequiredDocuments,
	getAdminUserProgress,
	getUserRequiredReading,
} from './required-documents';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';
import {
	requiredDocuments,
	requiredDocumentCompletions,
	collections,
	documents,
	users,
	groups,
	groupMemberships,
} from '#lib/server/db/schema/index.ts';
import { eq, and } from 'drizzle-orm';
import type { DbOrTx } from '#lib/server/db/index.ts';

describe('completeRequiredDocument — F-03-032 cross-team isolation', () => {
	const { getDb } = useTestTransaction();

	/**
	 * Seeds one required-document inside a team so each test
	 * starts from a clean three-way fixture (team, document, required-
	 * document entry). Uses the transaction-scoped DB so all data is
	 * rolled back at afterAll.
	 */
	async function seedRequiredDoc(suffix: string, db: DbOrTx) {
		const { team, user } = await seedTestTeam(`req-${suffix}`, db);

		const collection = takeFirst(
			await db
				.insert(collections)
				.values({
					teamId: team.id,
					name: `Coll ${suffix}`,
					createdById: user.id,
				})
				.returning()
		);

		const doc = takeFirst(
			await db
				.insert(documents)
				.values({
					teamId: team.id,
					collectionId: collection.id,
					createdById: user.id,
					title: `Doc ${suffix}`,
				})
				.returning()
		);

		const required = await createRequiredDocument(db, {
			teamId: team.id,
			documentId: doc.id,
			scope: 'team',
			createdById: user.id,
		});

		return { team, user, required, db };
	}

	it('inserts a completion when the required-document belongs to the team', async () => {
		const db = getDb();
		const { team, user, required } = await seedRequiredDoc('happy-' + Date.now(), db);
		const ok = await completeRequiredDocument(db, required.id, user.id, team.id);
		expect(ok).toBe(true);

		const [row] = await db
			.select()
			.from(requiredDocumentCompletions)
			.where(
				and(
					eq(requiredDocumentCompletions.requiredDocumentId, required.id),
					eq(requiredDocumentCompletions.userId, user.id)
				)
			)
			.limit(1);
		expect(row).toBeDefined();
	});

	it('is idempotent — second call returns true without duplicate row', async () => {
		const db = getDb();
		const { team, user, required } = await seedRequiredDoc('idem-' + Date.now(), db);
		await completeRequiredDocument(db, required.id, user.id, team.id);
		const second = await completeRequiredDocument(db, required.id, user.id, team.id);
		expect(second).toBe(true);

		const rows = await db
			.select()
			.from(requiredDocumentCompletions)
			.where(
				and(
					eq(requiredDocumentCompletions.requiredDocumentId, required.id),
					eq(requiredDocumentCompletions.userId, user.id)
				)
			);
		expect(rows).toHaveLength(1);
	});

	it('returns false and writes NO row when the required-document belongs to another team', async () => {
		const db = getDb();
		const victim = await seedRequiredDoc('victim-' + Date.now(), db);
		const attacker = await seedTestTeam('attacker-' + Date.now(), db);

		// Attacker calls with the victim's requiredDocumentId but
		// passes their OWN teamId — the service must refuse.
		const result = await completeRequiredDocument(
			db,
			victim.required.id,
			attacker.user.id,
			attacker.team.id
		);
		expect(result).toBe(false);

		// Hard assert no pollution row was created under either team.
		const rows = await db
			.select()
			.from(requiredDocumentCompletions)
			.where(eq(requiredDocumentCompletions.requiredDocumentId, victim.required.id));
		expect(rows).toHaveLength(0);
	});

	it('returns false for a non-existent requiredDocumentId (NOT_FOUND silent)', async () => {
		const db = getDb();
		const { team, user } = await seedRequiredDoc('missing-' + Date.now(), db);
		const result = await completeRequiredDocument(
			db,
			'00000000-0000-0000-0000-000000000000',
			user.id,
			team.id
		);
		expect(result).toBe(false);
	});
});

describe('required-documents — group scope (multi-group) + completion gate (F3)', () => {
	const { getDb } = useTestTransaction();

	async function makeUser(db: DbOrTx, teamId: string, suffix: string): Promise<string> {
		const user = takeFirst(
			await db
				.insert(users)
				.values({
					email: `rd-${suffix}-${Date.now()}@example.com`,
					name: `RD ${suffix}`,
					teamId,
					isSystemAdmin: false,
				})
				.returning(),
			'rd user'
		);
		return user.id;
	}

	async function makeGroup(
		db: DbOrTx,
		teamId: string,
		name: string,
		memberIds: string[]
	): Promise<string> {
		const group = takeFirst(
			await db
				.insert(groups)
				.values({ teamId, name: `${name}-${Date.now()}` })
				.returning(),
			'rd group'
		);
		if (memberIds.length > 0) {
			await db
				.insert(groupMemberships)
				.values(memberIds.map((userId) => ({ userId, groupId: group.id })));
		}
		return group.id;
	}

	async function makeGroupRequiredDoc(
		db: DbOrTx,
		teamId: string,
		creatorId: string,
		groupIds: string[]
	) {
		const collection = takeFirst(
			await db
				.insert(collections)
				.values({ teamId, name: 'C', createdById: creatorId })
				.returning()
		);
		const doc = takeFirst(
			await db
				.insert(documents)
				.values({
					teamId,
					collectionId: collection.id,
					createdById: creatorId,
					title: 'Doc',
				})
				.returning()
		);
		const required = await createRequiredDocument(
			db,
			{ teamId, documentId: doc.id, scope: 'group', createdById: creatorId },
			groupIds
		);
		return { doc, required };
	}

	it('getAffectedUserIds(group) returns members of any target group (multi-group union)', async () => {
		const db = getDb();
		const { team, user: admin } = await seedTestTeam('rd-grp-' + Date.now(), db);
		const inMarketing = await makeUser(db, team.id, 'mk');
		const inSales = await makeUser(db, team.id, 'sl');
		const outsider = await makeUser(db, team.id, 'out');
		const marketing = await makeGroup(db, team.id, 'Marketing', [inMarketing]);
		const sales = await makeGroup(db, team.id, 'Sales', [inSales]);

		const single = await getAffectedUserIds(db, team.id, 'group', [marketing]);
		expect(single).toEqual([inMarketing]);

		const union = await getAffectedUserIds(db, team.id, 'group', [marketing, sales]);
		expect(union.sort()).toEqual([inMarketing, inSales].sort());
		expect(union).not.toContain(outsider);
		expect(union).not.toContain(admin.id);
	});

	it('completion gate: members of a target group may complete, outsiders may not (F3)', async () => {
		const db = getDb();
		const { team, user: admin } = await seedTestTeam('rd-gate-' + Date.now(), db);
		const member = await makeUser(db, team.id, 'm');
		const outsider = await makeUser(db, team.id, 'o');
		const marketing = await makeGroup(db, team.id, 'Marketing', [member]);
		const { required } = await makeGroupRequiredDoc(db, team.id, admin.id, [marketing]);

		// Outsider (not in Marketing) → refused, no row.
		expect(await completeRequiredDocument(db, required.id, outsider, team.id)).toBe(false);
		const rows = await db
			.select()
			.from(requiredDocumentCompletions)
			.where(
				and(
					eq(requiredDocumentCompletions.requiredDocumentId, required.id),
					eq(requiredDocumentCompletions.userId, outsider)
				)
			);
		expect(rows).toHaveLength(0);

		// Marketing member → allowed.
		expect(await completeRequiredDocument(db, required.id, member, team.id)).toBe(true);
	});
});

describe('required-documents — creator/admin visibility (status + assignment indicator)', () => {
	const { getDb } = useTestTransaction();

	async function seedDoc(db: DbOrTx, suffix: string) {
		const { team, user } = await seedTestTeam(`vis-${suffix}`, db);
		const collection = takeFirst(
			await db
				.insert(collections)
				.values({ teamId: team.id, name: `C ${suffix}`, createdById: user.id })
				.returning()
		);
		const doc = takeFirst(
			await db
				.insert(documents)
				.values({
					teamId: team.id,
					collectionId: collection.id,
					createdById: user.id,
					title: `Doc ${suffix}`,
				})
				.returning()
		);
		return { team, user, doc };
	}

	it('team-scoped: the creator sees isRequired, then completed flips after acknowledge', async () => {
		const db = getDb();
		const { team, user, doc } = await seedDoc(db, 'team-' + Date.now());
		const required = await createRequiredDocument(db, {
			teamId: team.id,
			documentId: doc.id,
			scope: 'team',
			createdById: user.id,
		});

		const before = await getRequiredDocStatus(db, doc.id, user.id, team.id, true);
		expect(before.isRequired).toBe(true);
		expect(before.completed).toBe(false);

		expect(await completeRequiredDocument(db, required.id, user.id, team.id)).toBe(true);
		const after = await getRequiredDocStatus(db, doc.id, user.id, team.id, true);
		expect(after.completed).toBe(true);
	});

	it('getRequiredDocAssignment surfaces the assignment even when the viewer is out of scope', async () => {
		const db = getDb();
		const { team, user, doc } = await seedDoc(db, 'assign-' + Date.now());

		// Not required yet → null.
		expect(await getRequiredDocAssignment(db, doc.id, team.id)).toBeNull();

		// Assign to a group the admin is NOT a member of ...
		const otherUser = takeFirst(
			await db
				.insert(users)
				.values({
					email: `rd-other-${Date.now()}@example.com`,
					name: 'Other',
					teamId: team.id,
					isSystemAdmin: false,
				})
				.returning()
		);
		const group = takeFirst(
			await db
				.insert(groups)
				.values({ teamId: team.id, name: `Marketing-${Date.now()}` })
				.returning()
		);
		await db.insert(groupMemberships).values({ userId: otherUser.id, groupId: group.id });
		await createRequiredDocument(
			db,
			{ teamId: team.id, documentId: doc.id, scope: 'group', createdById: user.id },
			[group.id]
		);

		// Note: `getRequiredDocStatus` for the admin would bypass scope (system
		// admin reads everything) — so we assert the indicator carries the groups.
		const assignment = await getRequiredDocAssignment(db, doc.id, team.id);
		expect(assignment?.scope).toBe('group');
		expect(assignment?.groups.map((g) => g.id)).toEqual([group.id]);
	});
});

describe('getAdminRequiredDocuments — set-based, scope-cut counts', () => {
	const { getDb } = useTestTransaction();

	async function addUser(db: DbOrTx, teamId: string, suffix: string): Promise<string> {
		const u = takeFirst(
			await db
				.insert(users)
				.values({
					email: `adm-${suffix}-${Date.now()}@example.com`,
					name: `Adm ${suffix}`,
					teamId,
					isSystemAdmin: false,
				})
				.returning()
		);
		return u.id;
	}

	async function addDoc(db: DbOrTx, teamId: string, creatorId: string): Promise<string> {
		const collection = takeFirst(
			await db
				.insert(collections)
				.values({ teamId, name: 'C', createdById: creatorId })
				.returning()
		);
		const doc = takeFirst(
			await db
				.insert(documents)
				.values({ teamId, collectionId: collection.id, createdById: creatorId, title: 'D' })
				.returning()
		);
		return doc.id;
	}

	it('team scope: affected = active team users, completed = completers', async () => {
		const db = getDb();
		const { team, user: admin } = await seedTestTeam('adm-t-' + Date.now(), db);
		const m1 = await addUser(db, team.id, 'm1');
		await addUser(db, team.id, 'm2'); // 3 active users: admin + m1 + m2
		const docId = await addDoc(db, team.id, admin.id);
		const required = await createRequiredDocument(db, {
			teamId: team.id,
			documentId: docId,
			scope: 'team',
			createdById: admin.id,
		});
		await completeRequiredDocument(db, required.id, m1, team.id);

		const entry = (await getAdminRequiredDocuments(db, team.id)).find(
			(e) => e.id === required.id
		);
		expect(entry?.totalAffected).toBe(3);
		expect(entry?.completedCount).toBe(1);
	});

	it('group scope: scope-cut — a completion by a removed member no longer counts', async () => {
		const db = getDb();
		const { team, user: admin } = await seedTestTeam('adm-g-' + Date.now(), db);
		const m1 = await addUser(db, team.id, 'g1');
		const m2 = await addUser(db, team.id, 'g2');
		const group = takeFirst(
			await db
				.insert(groups)
				.values({ teamId: team.id, name: `G-${Date.now()}` })
				.returning()
		);
		await db.insert(groupMemberships).values([
			{ userId: m1, groupId: group.id },
			{ userId: m2, groupId: group.id },
		]);
		const docId = await addDoc(db, team.id, admin.id);
		const required = await createRequiredDocument(
			db,
			{ teamId: team.id, documentId: docId, scope: 'group', createdById: admin.id },
			[group.id]
		);
		await completeRequiredDocument(db, required.id, m1, team.id);
		await completeRequiredDocument(db, required.id, m2, team.id);

		let entry = (await getAdminRequiredDocuments(db, team.id)).find(
			(e) => e.id === required.id
		);
		expect(entry?.totalAffected).toBe(2);
		expect(entry?.completedCount).toBe(2);

		// m2 leaves the group → both their affected-membership AND their completion
		// drop out of the scope-cut counts.
		await db
			.delete(groupMemberships)
			.where(and(eq(groupMemberships.userId, m2), eq(groupMemberships.groupId, group.id)));

		entry = (await getAdminRequiredDocuments(db, team.id)).find((e) => e.id === required.id);
		expect(entry?.totalAffected).toBe(1);
		expect(entry?.completedCount).toBe(1);
	});
});

describe('getUserRequiredReading — per-user list + summary counts', () => {
	const { getDb } = useTestTransaction();

	async function addDoc(db: DbOrTx, teamId: string, creatorId: string): Promise<string> {
		const collection = takeFirst(
			await db
				.insert(collections)
				.values({ teamId, name: 'C', createdById: creatorId })
				.returning()
		);
		const doc = takeFirst(
			await db
				.insert(documents)
				.values({ teamId, collectionId: collection.id, createdById: creatorId, title: 'D' })
				.returning()
		);
		return doc.id;
	}

	it('counts total/completed/open/overdue and respects group scope', async () => {
		const db = getDb();
		const NOW = Date.UTC(2026, 0, 15); // fixed clock for deterministic overdue
		const { team, user: admin } = await seedTestTeam('urr-' + Date.now(), db);

		// A: team scope, completed.
		const docA = await addDoc(db, team.id, admin.id);
		const reqA = await createRequiredDocument(db, {
			teamId: team.id,
			documentId: docA,
			scope: 'team',
			createdById: admin.id,
		});
		await completeRequiredDocument(db, reqA.id, admin.id, team.id);

		// B: team scope, open + overdue (due in the past relative to NOW).
		const docB = await addDoc(db, team.id, admin.id);
		await createRequiredDocument(db, {
			teamId: team.id,
			documentId: docB,
			scope: 'team',
			createdById: admin.id,
			dueDate: new Date(Date.UTC(2026, 0, 1)),
		});

		// C: team scope, open + not overdue (due in the future).
		const docC = await addDoc(db, team.id, admin.id);
		await createRequiredDocument(db, {
			teamId: team.id,
			documentId: docC,
			scope: 'team',
			createdById: admin.id,
			dueDate: new Date(Date.UTC(2026, 1, 1)),
		});

		// D: group scope, admin NOT in the group → must be excluded.
		const group = takeFirst(
			await db
				.insert(groups)
				.values({ teamId: team.id, name: `G-${Date.now()}` })
				.returning()
		);
		const docD = await addDoc(db, team.id, admin.id);
		await createRequiredDocument(
			db,
			{ teamId: team.id, documentId: docD, scope: 'group', createdById: admin.id },
			[group.id]
		);

		const reading = await getUserRequiredReading(db, admin.id, team.id, true, NOW);

		// D excluded by scope → only A, B, C visible.
		expect(reading.total).toBe(3);
		expect(reading.completed).toBe(1); // A
		expect(reading.open).toBe(2); // B, C
		expect(reading.overdue).toBe(1); // B only
		expect(reading.items.map((i) => i.documentId)).not.toContain(docD);

		const a = reading.items.find((i) => i.requiredDocumentId === reqA.id);
		expect(a?.completed).toBe(true);
		expect(a?.completedAt).not.toBeNull();
	});
});

describe('getAdminUserProgress — per-person aggregation + filters + pagination', () => {
	const { getDb } = useTestTransaction();

	async function addUser(db: DbOrTx, teamId: string, name: string): Promise<string> {
		const u = takeFirst(
			await db
				.insert(users)
				.values({
					email: `${name}-${Date.now()}@example.com`,
					name,
					teamId,
					isSystemAdmin: false,
				})
				.returning()
		);
		return u.id;
	}

	async function addDoc(db: DbOrTx, teamId: string, creatorId: string): Promise<string> {
		const collection = takeFirst(
			await db
				.insert(collections)
				.values({ teamId, name: 'C', createdById: creatorId })
				.returning()
		);
		const doc = takeFirst(
			await db
				.insert(documents)
				.values({ teamId, collectionId: collection.id, createdById: creatorId, title: 'D' })
				.returning()
		);
		return doc.id;
	}

	it('scope-cut assigned/completed/overdue, group + status filters, pagination', async () => {
		const db = getDb();
		const NOW = Date.UTC(2026, 0, 15);
		const { team, user: admin } = await seedTestTeam('aup-' + Date.now(), db);
		const u1 = await addUser(db, team.id, 'Anna');
		const u2 = await addUser(db, team.id, 'Bert');

		// Two team-scope docs (assigned to all 3 active members).
		const dt = await createRequiredDocument(db, {
			teamId: team.id,
			documentId: await addDoc(db, team.id, admin.id),
			scope: 'team',
			createdById: admin.id,
		});
		const dtOverdue = await createRequiredDocument(db, {
			teamId: team.id,
			documentId: await addDoc(db, team.id, admin.id),
			scope: 'team',
			createdById: admin.id,
			dueDate: new Date(Date.UTC(2026, 0, 1)), // past
		});

		// One group-scope doc targeting a group that only u1 is in.
		const group = takeFirst(
			await db
				.insert(groups)
				.values({ teamId: team.id, name: `G-${Date.now()}` })
				.returning()
		);
		await db.insert(groupMemberships).values({ userId: u1, groupId: group.id });
		await createRequiredDocument(
			db,
			{
				teamId: team.id,
				documentId: await addDoc(db, team.id, admin.id),
				scope: 'group',
				createdById: admin.id,
			},
			[group.id]
		);

		// admin completes BOTH team docs → fully complete, no overdue.
		await completeRequiredDocument(db, dt.id, admin.id, team.id);
		await completeRequiredDocument(db, dtOverdue.id, admin.id, team.id);

		const all = await getAdminUserProgress(db, team.id, { nowMs: NOW, pageSize: 50 });
		const byId = new Map(all.rows.map((r) => [r.userId, r]));

		// admin: 2 team docs assigned, both completed, none overdue.
		expect(byId.get(admin.id)).toMatchObject({ assigned: 2, completed: 2, overdue: 0 });
		// u1: 2 team + 1 group = 3 assigned, 0 completed, 1 overdue (the past-due team doc).
		expect(byId.get(u1)).toMatchObject({ assigned: 3, completed: 0, overdue: 1 });
		// u2: 2 team assigned, 0 completed, 1 overdue.
		expect(byId.get(u2)).toMatchObject({ assigned: 2, completed: 0, overdue: 1 });
		expect(all.total).toBe(3);

		// status=complete → only admin.
		const complete = await getAdminUserProgress(db, team.id, {
			nowMs: NOW,
			status: 'complete',
		});
		expect(complete.rows.map((r) => r.userId)).toEqual([admin.id]);

		// status=overdue → u1 + u2.
		const overdue = await getAdminUserProgress(db, team.id, { nowMs: NOW, status: 'overdue' });
		expect(overdue.rows.map((r) => r.userId).sort()).toEqual([u1, u2].sort());

		// group filter → only u1 (the sole member).
		const inGroup = await getAdminUserProgress(db, team.id, { nowMs: NOW, groupId: group.id });
		expect(inGroup.rows.map((r) => r.userId)).toEqual([u1]);

		// search by name → Anna only.
		const searched = await getAdminUserProgress(db, team.id, { nowMs: NOW, search: 'Anna' });
		expect(searched.rows.map((r) => r.userId)).toEqual([u1]);

		// pagination: pageSize 2 over 3 users → page 1 has 2, page 2 has 1, total stays 3.
		const p1 = await getAdminUserProgress(db, team.id, { nowMs: NOW, page: 1, pageSize: 2 });
		const p2 = await getAdminUserProgress(db, team.id, { nowMs: NOW, page: 2, pageSize: 2 });
		expect(p1.rows).toHaveLength(2);
		expect(p2.rows).toHaveLength(1);
		expect(p1.total).toBe(3);
	});
});

describe('required_documents.scope CHECK constraint (F-05-015)', () => {
	const { getDb } = useTestTransaction();

	async function seedTeamDoc(suffix: string, db: DbOrTx) {
		const { team, user } = await seedTestTeam(`scope-${suffix}`, db);
		const doc = takeFirst(
			await db
				.insert(documents)
				.values({ teamId: team.id, createdById: user.id, title: `Doc ${suffix}` })
				.returning()
		);
		return { team, user, doc };
	}

	it("accepts the two valid scope values ('team', 'group')", async () => {
		const db = getDb();
		const { team, user, doc } = await seedTeamDoc('ok', db);

		const teamScoped = await db
			.insert(requiredDocuments)
			.values({ teamId: team.id, documentId: doc.id, scope: 'team' })
			.returning();
		expect(teamScoped).toHaveLength(1);

		// A second document (team+document is unique) for the 'group' value.
		const doc2 = takeFirst(
			await db
				.insert(documents)
				.values({ teamId: team.id, createdById: user.id, title: 'Doc 2' })
				.returning()
		);
		const groupScoped = await db
			.insert(requiredDocuments)
			.values({ teamId: team.id, documentId: doc2.id, scope: 'group' })
			.returning();
		expect(groupScoped).toHaveLength(1);
	});

	it('rejects an invalid scope value at the DB level', async () => {
		const db = getDb();
		const { team, doc } = await seedTeamDoc('bad', db);
		await expect(
			db
				.insert(requiredDocuments)
				.values({ teamId: team.id, documentId: doc.id, scope: 'role' })
				.returning()
		).rejects.toBeDefined();
	});
});
