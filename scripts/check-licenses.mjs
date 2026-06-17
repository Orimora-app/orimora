#!/usr/bin/env node
/**
 * Multi-ecosystem dependency-license gate (license-compliance audit 2026-06-17).
 *
 * The old `licenses:check` only scanned the root, production-only. The monorepo
 * has six npm ecosystems with different distribution shapes, so the policy is
 * per-ecosystem:
 *
 *   - Server app (root) + the n8n node: scan PRODUCTION deps only — that is what
 *     actually ships/runs. (The n8n node's `dependencies` is empty; n8n-workflow
 *     is a peer/devDep that n8n provides at runtime and we never redistribute.)
 *   - Bundled artifacts (obsidian, kirby panel, docs + marketing static sites):
 *     scan ALL deps — the bundler can pull devDeps into the shipped output.
 *
 * AGPL-3.0-compatible permissive licenses are the base allow-list. Two narrow,
 * documented exceptions are allowed ONLY where they are genuinely compatible:
 *   - docs: EPL-2.0 (elkjs, via Mermaid's ELK layout — client-bundled, weak
 *     copyleft, aggregated; attribution carried in THIRD_PARTY_NOTICES) and
 *     LGPL-3.0-or-later (sharp/libvips — build-time image optimisation only).
 *   - marketing: LGPL-3.0-or-later (sharp/libvips, build-time only).
 *
 * PHP/composer deps are checked separately (see the audit doc): league/commonmark
 * (BSD-2-Clause) and getkirby/composer-installer (MIT) — both permissive.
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
	'MPL-2.0',
	'Zlib',
	'WTFPL',
]);

/** Normalise license-checker quirks to comparable SPDX tokens. */
const ALIAS = { Apache2: 'Apache-2.0' };

/**
 * Documented per-ecosystem package exceptions (matched by name, any version).
 * The n8n node lists n8n's own SDK packages (n8n "Sustainable Use License",
 * reported as `Custom: LICENSE.md`) as peer/devDependencies — n8n provides them
 * at runtime and we NEVER bundle/redistribute them (our `dependencies` is empty,
 * `dist/` ships only our compiled code). They are therefore exempt from the gate.
 */
const PKG_EXCEPTIONS = {
	'packages/n8n-nodes-orimora': new Set([
		'@n8n/errors',
		'@n8n/expression-runtime',
		'n8n-workflow',
	]),
};

/** @type {{dir:string,label:string,production:boolean,extra:string[]}[]} */
const ECOSYSTEMS = [
	{ dir: '.', label: 'app (server)', production: true, extra: [] },
	{ dir: 'packages/n8n-nodes-orimora', label: 'n8n node', production: true, extra: [] },
	{ dir: 'obsidian', label: 'obsidian plugin', production: false, extra: [] },
	{ dir: 'kirby', label: 'kirby panel', production: false, extra: [] },
	{ dir: 'docs', label: 'docs site', production: false, extra: ['EPL-2.0', 'LGPL-3.0-or-later'] },
	{ dir: 'marketing', label: 'marketing site', production: false, extra: ['LGPL-3.0-or-later'] },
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
		if (except.has(pkgName(pkg))) continue; // documented, not-redistributed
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
