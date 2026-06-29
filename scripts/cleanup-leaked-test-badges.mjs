#!/usr/bin/env node
/**
 * One-off cleanup: remove leaked "Expiry Test" badges from the badges table.
 *
 * The gamification integration test (`expiry.test.ts`) inserts a global badge
 * with id `expiry_test_badge_<timestamp>`, name "Expiry Test", category
 * "general". It runs inside a rolled-back transaction (so it no longer leaks),
 * but historical runs against a non-rolled-back / dev database left ~dozens of
 * these rows behind — and because badges are GLOBAL (no team_id) they show up in
 * every team's achievements grid ("Du hast 8 von 107 Badges …").
 *
 * This deletes ONLY rows matching the exact test-id signature
 * `id LIKE 'expiry_test_badge_%'` (no real/admin/DEFAULT badge matches it), plus
 * the user_badges + bonus point_events that reference them.
 *
 * Usage:
 *   node scripts/cleanup-leaked-test-badges.mjs            # dry-run (counts only)
 *   node scripts/cleanup-leaked-test-badges.mjs --confirm  # actually delete
 *
 * Runs against $DATABASE_URL — point it at the DB you intend to clean (dev/prod).
 */
import postgres from 'postgres';

const LIKE = 'expiry_test_badge_%';
const url = process.env.DATABASE_URL;
if (!url) {
	console.error('[ERROR] DATABASE_URL is not set. Refusing to run.');
	process.exit(1);
}
const confirm = process.argv.includes('--confirm');
const sql = postgres(url, { max: 1 });

try {
	const ids = await sql`SELECT id, name FROM badges WHERE id LIKE ${LIKE}`;
	console.log(`Found ${ids.length} leaked test badge(s) matching id LIKE '${LIKE}'.`);
	if (ids.length === 0) {
		console.log('[OK] Nothing to clean.');
		await sql.end();
		process.exit(0);
	}
	console.log(
		'Sample:',
		ids
			.slice(0, 3)
			.map((r) => `${r.id} (${r.name})`)
			.join(', ')
	);

	if (!confirm) {
		console.log('\nDry-run. Re-run with --confirm to delete these badges + their references.');
		await sql.end();
		process.exit(0);
	}

	const result = await sql.begin(async (tx) => {
		const ub = await tx`DELETE FROM user_badges WHERE badge_id LIKE ${LIKE} RETURNING id`;
		// Bonus point-events the test badge may have created (action badge_earned_<id>).
		const pe =
			await tx`DELETE FROM point_events WHERE action LIKE ${'badge_earned_expiry_test_badge_%'} RETURNING id`;
		const b = await tx`DELETE FROM badges WHERE id LIKE ${LIKE} RETURNING id`;
		return { userBadges: ub.length, pointEvents: pe.length, badges: b.length };
	});

	console.log(
		`[OK] Deleted ${result.badges} badge(s), ${result.userBadges} user_badge row(s), ${result.pointEvents} bonus point_event(s).`
	);
} finally {
	await sql.end();
}
