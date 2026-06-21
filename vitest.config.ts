import { defineConfig } from 'vitest/config';
import { resolve } from 'path';

export default defineConfig({
	test: {
		include: ['src/**/*.test.ts', '!src/**/*+*.test.ts'],
		environment: 'node',
		globals: false,
		reporters: ['verbose'],
		/**
		 * Coverage configuration (F-12-005). Thresholds enforce the workspace
		 * quality-gate (Gate 2):
		 *   - $lib/server/ (DB, auth, services) → ≥80% statements
		 *   - $lib/ overall → ≥60% statements
		 *
		 * The two-tier setup uses `thresholds` for the global floor and
		 * `thresholds.perFile` is intentionally NOT enabled — a single
		 * uncovered helper would block CI without signal. Per-directory
		 * thresholds are not natively supported by v8 reporter; we enforce
		 * the stricter 80% bar via path-glob in the `$lib/server/**` block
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
				// drowns out unit-level signal for $lib/server/**.
				// TA-02: hooks.server.ts is NO LONGER excluded — its security-critical
				// logic (the Bearer brute-force gate) was extracted to a measured,
				// tested module ($lib/server/auth/bearer-auth-gate.ts), and measuring
				// the remaining middleware honestly is the point of the gate.
				'src/hooks.client.ts',
				'src/service-worker.ts',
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
				 * measured floor as of 2026-05, two percentage points below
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
				 * Measured 2026-05 (after route + paraglide + svelte exclude):
				 *   global       lines 44.43, funcs 52.33, branches 79.18
				 *   $lib/server  lines 50.93, funcs 51.41, branches 79.55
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
				 * stricter for $lib/server/**). See quality-gates.mdc Gate 2.
				 */
				lines: 44,
				statements: 44,
				functions: 52,
				branches: 77,
				'src/lib/server/**': {
					lines: 50,
					statements: 50,
					functions: 50,
					branches: 77,
				},
			},
		},
	},
	resolve: {
		alias: {
			// SvelteKit virtuelle Module
			'$env/dynamic/private': resolve('./src/tests/mocks/env-dynamic-private.ts'),
			'$env/static/private': resolve('./src/tests/mocks/env-dynamic-private.ts'),
			// SvelteKit Pfad-Alias
			$lib: resolve('./src/lib'),
			'$app/navigation': resolve('./src/tests/mocks/app-navigation.ts'),
			'$app/stores': resolve('./src/tests/mocks/app-stores.ts'),
			'$app/state': resolve('./src/tests/mocks/app-state.ts'),
		},
	},
});
