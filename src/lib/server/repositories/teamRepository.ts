import { eq } from 'drizzle-orm';
import { teams } from '../db/schema';
import type { DbOrTx } from '../db';

type TeamInsert = typeof teams.$inferInsert;
/** Columns a team write may set (everything except identity/creation the repo controls). */
type TeamPatch = Partial<Omit<TeamInsert, 'id' | 'createdAt'>>;

/**
 * Data-access for the `teams` aggregate (M-4). Single write-point for the table —
 * the repo-boundary gate (scripts/check-repo-boundary.mjs) forbids
 * `db.update/insert/delete(teams)` anywhere else, so a schema or write-semantics
 * change (the `updatedAt` bump, future write-side auditing) has exactly one home.
 *
 * Every write is keyed by the team id; the methods return the drizzle builder so
 * callers append a typed `.returning(...)` where they need the written row.
 */
export const teamRepository = {
	/** Single insert point. Returns the builder so callers pick `.returning()`. */
	insert(db: DbOrTx, values: TeamInsert) {
		return db.insert(teams).values(values);
	},

	/** Updates one team by id. Always bumps `updatedAt`. Returns the builder for `.returning()`. */
	update(db: DbOrTx, teamId: string, patch: TeamPatch) {
		return db
			.update(teams)
			.set({ ...patch, updatedAt: new Date() })
			.where(eq(teams.id, teamId));
	},

	/** Hard-deletes a team by id (workspace deletion). Returns the builder for `.returning()`. */
	deleteById(db: DbOrTx, teamId: string) {
		return db.delete(teams).where(eq(teams.id, teamId));
	},
};
