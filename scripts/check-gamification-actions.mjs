#!/usr/bin/env node
/**
 * Gamification action gate — audit/2026-06-29-gamification-events-notifications-audit.md (G-1).
 *
 * Single source of truth: src/lib/server/gamification/actions.ts (GAMIFICATION_ACTIONS).
 * Point rules + count-badges (badges.ts) and producers (route +server.ts, hooks.server.ts)
 * all reference that registry. This gate enforces that the three stay consistent:
 *
 *   1. DEAD CONFIG — every point-rule action and every count-badge conditionEvent must be
 *      PRODUCED by at least one real awardPoints caller (or be explicitly allow-listed as a
 *      known-not-yet-wired gap). Otherwise the rule/badge is unreachable (the G-1 bug class:
 *      5 unearnable badges + 3 dead rules).
 *   2. PRODUCER WITHOUT RULE — every produced action must have a point rule, else it silently
 *      awards 0 points.
 *   3. UNKNOWN CONSTANT — config/producers may only reference registry keys that exist.
 *   5. COUNT-ONLY — an action in COUNT_ONLY_ACTIONS is recorded with 0 points on purpose
 *      (decision E7): it needs no point rule (exempt from 2) and must not have one.
 *   4. STALE ALLOW-LIST — once a known-dead action is actually produced, its allow-list entry
 *      must be removed (ratchet: the list can only shrink).
 *
 * BLOCKING: any violation exits 1. The allow-list below is the explicit, shrinking record of
 * the G-1 gaps still open in PR-2; do not add new entries to dodge wiring a producer.
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const ACTIONS_FILE = 'src/lib/server/gamification/actions.ts';
const BADGES_FILE = 'src/lib/server/gamification/badges.ts';
const HOOKS_FILE = 'src/hooks.server.ts';
const ROUTES_DIR = 'src/routes';

/**
 * Known-dead actions: defined in rules/badges but no producer fires them yet (G-1).
 * Tracked for PR-2 (wire the producer OR remove the rule/badge). Ratchet: shrink only.
 *
 * Empty since PR-2: all former G-1 gaps are now wired (comment_created in
 * comments.create; document_updated_other + knowledge_maintained derived in the
 * document-update route). A new dead action now fails the gate immediately.
 */
const ALLOWLIST = {};

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** registry KEY -> value (e.g. DOCUMENT_CREATED -> document_created) */
function parseRegistry() {
	const src = read(ACTIONS_FILE);
	const map = new Map();
	for (const m of src.matchAll(/^\s*([A-Z][A-Z0-9_]*):\s*'([a-z_]+)'/gm)) {
		map.set(m[1], m[2]);
	}
	return map;
}

/** Collect GA.<KEY> references for the given regex over a file's text → set of KEYs. */
function collectKeys(text, re) {
	const keys = new Set();
	for (const m of text.matchAll(re)) keys.add(m[1]);
	return keys;
}

/** Registry KEYs listed in COUNT_ONLY_ACTIONS: recorded, never worth points. */
function parseCountOnlyKeys() {
	const block = /COUNT_ONLY_ACTIONS[^=]*=\s*new Set\(\[([\s\S]*?)\]\)/.exec(read(ACTIONS_FILE));
	return block ? collectKeys(block[1], /GAMIFICATION_ACTIONS\.([A-Z0-9_]+)/g) : new Set();
}

function listProducerFiles() {
	// Producers = route handlers + hooks, PLUS the actions module itself: it holds
	// producer-decision helpers (resolveDocumentUpdateAction) that select an action
	// the route then passes to awardPoints. The registry DEFINITIONS there use the
	// bare `KEY: 'value'` form, which does not match the `GAMIFICATION_ACTIONS.X`
	// scan pattern — so only genuinely-referenced actions are counted as produced.
	const files = [HOOKS_FILE, ACTIONS_FILE];
	const entries = fs.readdirSync(path.join(ROOT, ROUTES_DIR), { recursive: true });
	for (const e of entries) {
		const rel = path.join(ROUTES_DIR, e.toString());
		if (rel.endsWith('+server.ts')) files.push(rel);
	}
	return files;
}

function main() {
	const registry = parseRegistry();
	const keyToVal = (k) => registry.get(k);
	const violations = [];

	const badges = read(BADGES_FILE);
	const ruleKeys = collectKeys(badges, /\baction:\s*GA\.([A-Z0-9_]+)/g);
	const badgeEventKeys = collectKeys(badges, /\bconditionEvent:\s*GA\.([A-Z0-9_]+)/g);
	const configKeys = new Set([...ruleKeys, ...badgeEventKeys]);

	const producedKeys = new Set();
	for (const f of listProducerFiles()) {
		for (const k of collectKeys(read(f), /GAMIFICATION_ACTIONS\.([A-Z0-9_]+)/g))
			producedKeys.add(k);
	}

	const valOf = (keys) => new Set([...keys].map(keyToVal));
	const ruleVals = valOf(ruleKeys);
	const configVals = valOf(configKeys);
	const producedVals = valOf(producedKeys);
	const countOnlyVals = valOf(parseCountOnlyKeys());

	// 3. Unknown constants (config or producer referencing a non-existent registry key).
	for (const k of [...configKeys, ...producedKeys]) {
		if (!registry.has(k))
			violations.push(`unknown registry constant GA.${k} (not in ${ACTIONS_FILE})`);
	}

	// 1. Dead config: a configured action no producer fires and not allow-listed.
	for (const v of configVals) {
		if (v === undefined) continue;
		if (!producedVals.has(v) && !(v in ALLOWLIST)) {
			violations.push(
				`dead config action '${v}' — defined in a rule/badge but no producer fires it`
			);
		}
	}

	// 2. Producer without a point rule → silently awards 0 points.
	for (const v of producedVals) {
		if (v === undefined) continue;
		if (!ruleVals.has(v) && !countOnlyVals.has(v)) {
			violations.push(
				`produced action '${v}' has no point rule in ${BADGES_FILE} (awards 0 points)`
			);
		}
	}

	// 5. Count-only actions never earn points: a rule for one would be ignored.
	for (const v of countOnlyVals) {
		if (ruleVals.has(v)) {
			violations.push(
				`count-only action '${v}' has a point rule in ${BADGES_FILE} — remove the rule`
			);
		}
	}

	// 4. Stale allow-list: an allow-listed action that is now actually produced.
	for (const v of Object.keys(ALLOWLIST)) {
		if (producedVals.has(v)) {
			violations.push(
				`stale allow-list entry '${v}' — now produced; remove it from ALLOWLIST`
			);
		}
	}

	if (violations.length > 0) {
		console.error('[ERROR] gamification action gate failed:');
		for (const v of violations) console.error(`  - ${v}`);
		console.error(`\nSource of truth: ${ACTIONS_FILE}. See G-1 in the gamification audit.`);
		process.exit(1);
	}

	const allowN = Object.keys(ALLOWLIST).length;
	console.log(
		`[OK] gamification action gate: ${configVals.size} configured actions, all produced` +
			(allowN > 0 ? ` (${allowN} known-dead allow-listed for PR-2)` : '') +
			`.`
	);
	process.exit(0);
}

if (import.meta.url === `file://${process.argv[1]}`) {
	main();
}
