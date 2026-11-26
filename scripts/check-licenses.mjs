#!/usr/bin/env node
/**
 * Multi-ecosystem dependency-license gate (license-compliance audit 2026-06-17;
 * updated 2026-06-21 after the plugins/marketing site moved to their own repos).
 *
 * The Obsidian/Kirby plugins, the n8n node and the marketing site now live in
 * separate repositories and run their own license gate there. Two ecosystems
 * remain here, scanned per distribution shape:
 *
 *   - Server app (root): scan PRODUCTION deps only — that is what ships/runs.
 *   - docs static site: scan ALL deps — the bundler can pull devDeps into output.
 *
 * AGPL-3.0-compatible permissive licenses are the base allow-list. One narrow,
 * documented exception set is allowed where genuinely compatible:
 *   - docs: EPL-2.0 (elkjs, via Mermaid's ELK layout — client-bundled, weak
 *     copyleft, aggregated; attribution carried in THIRD_PARTY_NOTICES) and
 *     LGPL-3.0-or-later (sharp/libvips — build-time image optimisation only).
 *   - app: elkjs (EPL-2.0 OR GPL-3.0-or-later), a hard dependency of Mermaid 12
 *     and shipped as a lazy client chunk. Used under its GPL-3.0-or-later
 *     option, which GPLv3 §13 / AGPLv3 §13 allow combining with AGPL-3.0;
 *     attribution carried in THIRD_PARTY_NOTICES.
 *
 * Exit code 1 on any disallowed license (CI gate).
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** AGPL-3.0-compatible permissive licenses (the base allow-list). */
const BASE = new Set([
	'MIT',
	'MIT-0',
	'Apache-2.0',
	// Apache-2.0 plus an exception that only widens the grant (no attribution duty for
	// compiled output). Reaches the app through paraglide's SDK (@bytecodealliance/*).
	'Apache-2.0 WITH LLVM-exception',
	'BSD-2-Clause',
	'BSD-3-Clause',
	'ISC',
	'0BSD',
	'Unlicense',
	'CC0-1.0',
	'CC-BY-4.0',
	'CC-BY-3.0', // attribution-only data packages (spdx-exceptions/ranges)
	'BlueOak-1.0.0',
	'OFL-1.1',
	'Python-2.0',
	'PSF-2.0', // the PSF licence on its own, permissive and GPL-compatible (argparse 3 via markdown-it)
	'MPL-2.0',
	'Zlib',
	'WTFPL',
]);

/** Normalise license-checker quirks to comparable SPDX tokens. */
const ALIAS = { Apache2: 'Apache-2.0' };

/**
 * Documented per-ecosystem package name exceptions (matched by name, any version).
 * Each one is explained in the header above.
 */
const PKG_EXCEPTIONS = { '.': new Set(['elkjs']) };

/** @type {{dir:string,label:string,production:boolean,extra:string[]}[]} */
const ECOSYSTEMS = [
	{ dir: '.', label: 'app (server)', production: true, extra: [] },
	{ dir: 'docs', label: 'docs site', production: false, extra: ['EPL-2.0', 'LGPL-3.0-or-later'] },
];

/** Strips the trailing `@version` to match a package name against exceptions. */
function pkgName(spec) {
	const at = spec.lastIndexOf('@');
	return at > 0 ? spec.slice(0, at) : spec;
}

/**
 * A license string is allowed if every required term resolves to an allowed id.
 * Handles `MIT*` (inferred), `(A OR B)` (any side ok), `A,B` (any side ok), and
 * `(A AND B)` (all sides must be ok).
 */
function isAllowed(raw, allowed) {
	const norm = (t) => {
		const s = t.replace(/[()]/g, '').replace(/\*$/, '').trim();
		return ALIAS[s] ?? s;
	};
	const clean = raw.replace(/[()]/g, '').trim();
	if (/\bAND\b/.test(clean)) {
		return clean.split(/\bAND\b/).every((t) => allowed.has(norm(t)));
	}
	// OR and comma both mean "we may pick a compatible side"
	const parts = clean.split(/\bOR\b|,/).map(norm);
	return parts.some((t) => allowed.has(t));
}

let failed = false;

for (const eco of ECOSYSTEMS) {
	const cwd = join(ROOT, eco.dir);
	if (!existsSync(join(cwd, 'node_modules'))) {
		console.warn(
			`⚠ ${eco.label} (${eco.dir}): node_modules missing — run install before the gate. SKIPPED.`
		);
		continue;
	}
	const allowed = new Set([...BASE, ...eco.extra]);
	const args = ['license-checker-rseidelsohn', '--json', '--excludePrivatePackages'];
	if (eco.production) args.push('--production');

	let json;
	try {
		json = JSON.parse(
			execFileSync('npx', ['--no-install', ...args], {
				cwd,
				encoding: 'utf8',
				maxBuffer: 64 * 1024 * 1024,
			})
		);
	} catch (err) {
		console.error(`✖ ${eco.label}: license-checker failed — ${err.message}`);
		failed = true;
		continue;
	}

	const except = PKG_EXCEPTIONS[eco.dir] ?? new Set();
	const violations = [];
	for (const [pkg, info] of Object.entries(json)) {
		if (except.has(pkgName(pkg))) continue; // documented exception
		const lic = String(info.licenses ?? 'UNKNOWN');
		if (!isAllowed(lic, allowed)) violations.push(`${pkg} → ${lic}`);
	}

	if (violations.length) {
		failed = true;
		console.error(`✖ ${eco.label} (${eco.dir}): ${violations.length} disallowed license(s):`);
		for (const v of violations) console.error(`    ${v}`);
	} else {
		console.log(`✓ ${eco.label} (${eco.dir}): all licenses allowed`);
	}
}

if (failed) {
	console.error(
		'\nLicense gate FAILED. Resolve the deps or document an exception in scripts/check-licenses.mjs + the audit doc.'
	);
	process.exit(1);
}
console.log('\nLicense gate passed across all ecosystems.');
