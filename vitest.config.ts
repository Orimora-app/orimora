import { defineConfig, configDefaults } from 'vitest/config';
import { resolve } from 'path';

export default defineConfig({
	test: {
		// TA-13: a negation pattern in `include` (`!src/**/*+*.test.ts`) silently
		// zeroes v8 coverage under vitest 4 / tinyglobby — the whole gate measured
		// 0% and thus never enforced. Exclude the SvelteKit-style `+`-named test
		// files via `exclude` instead (same intent, coverage intact).
		include: ['src/**/*.test.ts'],
		exclude: [...configDefaults.exclude, 'src/**/*+*.test.ts'],
		environment: 'node',
		globals: false,
		reporters: ['verbose'],
		/**
		 * Coverage configuration (F-12-005). Thresholds enforce the workspace
		 * quality-gate (Gate 2):
		 *   - #lib/server/ (DB, auth, services) → ≥80% statements
		 *   - #lib/ overall → ≥60% statements
		 *
		 * The two-tier setup uses `thresholds` for the global floor and
		 * `thresholds.perFile` is intentionally NOT enabled — a single
		 * uncovered helper would block CI without signal. Per-directory
		 * thresholds are not natively supported by v8 reporter; we enforce
		 * the stricter 80% bar via path-glob in the `#lib/server/**` block
		 * below using `thresholds[<glob>]`.
		 *
		 * Excluded from coverage:
		 *   - Test files themselves (.test.ts) — would inflate metrics.
		 *   - Integration test helpers in src/tests/ — exercised indirectly.
		 *   - Generated paraglide message catalogues — pure data.
		 *   - .svelte components — not yet covered by component tests.
		 *   - mocks under src/tests/mocks/ — environment shims, not logic.
		 *
		 * Threshold-Migration plan: start with effective baseline values
		 * (measured via `yarn test --coverage`) so the gate passes today;
		 * raise the floor in steps of 5pp per quality sprint until target
		 * (80/60) is reached. Initial values intentionally below target;
		 * the `// TODO(coverage):` markers below pin the upgrade path.
		 */
		coverage: {
			provider: 'v8',
			reporter: ['text', 'html', 'lcov', 'json-summary'],
			reportsDirectory: './coverage',
			include: ['src/**/*.{ts,js}'],
			exclude: [
				// Test infrastructure — would inflate coverage of itself.
				'src/**/*.test.ts',
				'src/**/*.spec.ts',
				'src/tests/**',
				// Generated catalogues — pure data, no logic to cover.
				// Paraglide outputs to src/paraglide/ (NOT src/lib/paraglide/).
				'src/paraglide/**',
				'src/lib/paraglide/**',
				// Svelte components are exercised via E2E (Playwright), not vitest;
				// component-level unit-testing is a separate sprint.
				'src/**/*.svelte',
				'src/app.html',
				'src/app.d.ts',
				// Server entrypoints are integration-level (E2E covers the cookie/CSRF
				// path); their behaviour is verified end-to-end and including them
				// drowns out unit-level signal for #lib/server/**.
				// TA-02: hooks.server.ts is NO LONGER excluded — its security-critical
				// logic (the Bearer brute-force gate) was extracted to a measured,
				// tested module (#lib/server/auth/bearer-auth-gate.ts), and measuring
				// the remaining middleware honestly is the point of the gate.
				'src/hooks.client.ts',
				'src/service-worker/**',
				'src/server.ts',
				// MCP server is its own integration suite (mcp-server/*.integration.test.ts)
				// and runs against a live DB; not in scope for line-coverage thresholds.
				'src/mcp-server/**',
				// SvelteKit route handlers — exercised via E2E + service-layer tests.
				// See ADR 0003: services own the business logic + permission checks,
				// routes are thin try/catch + parseQuery/parseBody wrappers.
				'src/routes/**',
			],
			thresholds: {
				/**
				 * Baseline-ratchet thresholds (F-12-005). Pinned to the ACTUAL
				 * measured floor (re-measured 2026-06 after TA-13), ~2pp below
				 * baseline so the gate passes today and CATCHES regressions
				 * immediately on any single-file slip.
				 *
				 * Why baseline + ratchet instead of aspirational?
				 *   Setting the workspace-rule 80% bar today would fail every
				 *   CI run until ~50 new test files exist — that turns the
				 *   gate into noise the team learns to override with
				 *   --no-coverage. Baseline-ratchet raises the cost of
				 *   REGRESSIONS to "block CI" while keeping FORWARD progress
				 *   unblocked. New tests can only push the floor up.
				 *
				 * TA-13 (2026-06): the old 2026-05 numbers + 77/79% branch floors were
				 * FICTION — a negation in `test.include` zeroed v8 coverage under
				 * vitest 4, so the gate read 0% and was never enforced. REAL now:
				 *   global       lines 56.90, statements 56.06, funcs 56.02, branches 52.60
				 *   #lib/server  lines 66.01, statements 64.78, funcs 63.50, branches 58.18
				 *
				 * A3-M-39 ratchet (2026-06): the audit-round-3 remediation sprint
				 * added ~20 server/route test files (auth/MFA, ACL, atomicity,
				 * migrations, backup, MCP, publishing-webhook), so the floor is
				 * raised ~+2pp toward — but kept at/under — the 2026-05 measured
				 * actuals above (which the new tests now exceed). The next sprint
				 * continues the climb toward the 80/80/80/80 workspace target.
				 *
				 * TODO(coverage): every quality-sprint raise floor by ≥2pp
				 * until workspace target reached (80/80/80/80 globally,
				 * stricter for #lib/server/**). See quality-gates.mdc Gate 2.
				 */
				lines: 54,
				statements: 54,
				functions: 54,
				branches: 50,
				'src/lib/server/**': {
					lines: 63,
					statements: 62,
					functions: 61,
					branches: 55,
				},
			},
		},
	},
	resolve: {
		alias: {
			// SvelteKit virtuelle Module
			// The private environment: outside SvelteKit there is no `$app/env/private`,
			// so the module that gathers it is replaced by a stand-in.
			'#lib/server/runtime-env.ts': resolve('./src/tests/mocks/runtime-env.ts'),
			'$app/navigation': resolve('./src/tests/mocks/app-navigation.ts'),
			'$app/stores': resolve('./src/tests/mocks/app-stores.ts'),
			'$app/state': resolve('./src/tests/mocks/app-state.ts'),
		},
	},
});
