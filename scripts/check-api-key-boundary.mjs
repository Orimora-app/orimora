#!/usr/bin/env node
/**
 * API-key boundary gate. Two decisions about API keys each have one home;
 * the raw functions underneath them may not be imported anywhere else.
 *
 * Writing: a key is created, revoked or given a different reach only in
 * `services/api-key-management.ts`, which applies the capability, the grant
 * rule, the cache invalidation and the audit entry together.
 * `folder-connections.ts` is the one other writer: it mints the token of a
 * folder share, whose reach is the shared collection by construction.
 *
 * Reading: what a key may reach is answered only by `services/api-key-reach.ts`,
 * which checks the key's grants together with its owner's rights. Reading the
 * access map directly checks one side only (AK-H-1). `access-control.ts` sits
 * below that module and combines both sides itself for attachments;
 * `mcp/server.ts` loads the map only to cache it and hands it to the module.
 *
 * BLOCKING: exit 1 on any violation.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, sep } from 'node:path';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCAN_DIR = 'src';

/**
 * Each rule: these names, imported from a module matching `from`, are allowed
 * only in the listed files.
 */
const RULES = [
	{
		why: 'change API keys through services/api-key-management.ts',
		from: /(?:^|\/)api-keys(?:\.ts)?$/,
		names: ['createApiKey', 'revokeApiKey', 'setApiKeyRestrictedMode'],
		allowedIn: [
			'src/lib/server/services/api-key-management.ts',
			'src/lib/server/services/folder-connections.ts',
		],
	},
	{
		why: 'change API keys through services/api-key-management.ts',
		from: /(?:^|\/)api-key-access(?:\.ts)?$/,
		names: ['setCollectionScopes', 'setDocumentOverride', 'removeDocumentOverride'],
		allowedIn: [
			'src/lib/server/services/api-key-management.ts',
			'src/lib/server/services/folder-connections.ts',
		],
	},
	{
		why: 'ask services/api-key-reach.ts what a key may reach',
		from: /(?:^|\/)api-key-access(?:\.ts)?$/,
		names: ['resolveCollectionAccess', 'resolveDocumentAccess', 'canRead', 'canWrite'],
		allowedIn: [
			'src/lib/server/services/api-key-reach.ts',
			'src/lib/server/services/access-control.ts',
		],
	},
	{
		why: 'ask services/api-key-reach.ts what a key may reach',
		from: /(?:^|\/)api-key-access(?:\.ts)?$/,
		names: ['loadAccessMap'],
		allowedIn: [
			'src/lib/server/services/api-key-reach.ts',
			'src/lib/server/services/access-control.ts',
			'src/lib/server/mcp/server.ts',
		],
	},
];

const IMPORT_RE = /import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g;

/** @param {string} p */
function toPosix(p) {
	return p.split(sep).join('/');
}

/**
 * @param {string} dir
 * @param {string[]} out
 * @returns {string[]}
 */
function walkSources(dir, out) {
	let entries;
	try {
		entries = readdirSync(dir);
	} catch {
		return out;
	}
	for (const name of entries) {
		const p = join(dir, name);
		if (statSync(p).isDirectory()) walkSources(p, out);
		else if (/\.(ts|svelte)$/.test(p) && !/\.(test|spec)\.ts$/.test(p)) out.push(p);
	}
	return out;
}

/**
 * The names an import clause brings in, without `type` markers and aliases.
 *
 * @param {string} clause
 * @returns {string[]}
 */
function importedNames(clause) {
	return clause
		.split(',')
		.map((part) => {
			const [name = ''] = part
				.trim()
				.replace(/^type\s+/, '')
				.split(/\s+as\s+/);
			return name.trim();
		})
		.filter(Boolean);
}

/**
 * Pure check (testable): one `file: name (why)` entry per forbidden import.
 *
 * @param {{ root: string, scanDir?: string }} opts
 * @returns {string[]}
 */
export function scanApiKeyBoundary({ root, scanDir = SCAN_DIR }) {
	/** @type {string[]} */
	const violations = [];
	for (const abs of walkSources(join(root, scanDir), [])) {
		const rel = toPosix(relative(root, abs));
		const source = readFileSync(abs, 'utf8');
		for (const [, clause = '', from = ''] of source.matchAll(IMPORT_RE)) {
			const names = importedNames(clause);
			for (const rule of RULES) {
				if (!rule.from.test(from) || rule.allowedIn.includes(rel)) continue;
				for (const name of names) {
					if (rule.names.includes(name)) violations.push(`${rel}: ${name} (${rule.why})`);
				}
			}
		}
	}
	return violations;
}

function main() {
	const violations = scanApiKeyBoundary({ root: REPO_ROOT });
	if (violations.length > 0) {
		console.error(`\n[ERROR] API-key boundary: ${violations.length} forbidden import(s):`);
		for (const v of violations) console.error(`  - ${v}`);
		process.exit(1);
	}
	console.log(
		'[OK] API-key boundary: key writes only through api-key-management, reach only through api-key-reach.'
	);
	process.exit(0);
}

// Run as a CLI only when invoked directly — importing for tests must not exit.
if (import.meta.url === `file://${process.argv[1]}`) {
	main();
}
