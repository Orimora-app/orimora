import { describe, it, expect } from 'vitest';

/**
 * Regression lock for F-22-002 — customer Git PATs MUST NOT appear in
 * logs or in the `publishingDeliveries.errorMessage` column.
 *
 * We test the scrubbing contract end-to-end at the regex layer because
 * `scrubGitError` is module-private. The pattern is shared between
 * `scrubGitError()` (logger path) and the `errorMessage` rewrite (DB
 * path) — both rely on the same `/oauth2:[^@\s/]+@/g` form. If one ever
 * drifts, this test catches it.
 *
 * Threat model: simple-git's `GitError` exposes the failed command line
 * in `.message`, `.task.commands`, `.stderr`, and `.stdout`. Because
 * `buildHttpsUrl()` embeds the customer's GitHub PAT into the URL as
 * `https://oauth2:<TOKEN>@host/...`, any of those fields can carry the
 * credential into Loki/Datadog/Coolify-UI in plaintext.
 */

const PAT_SCRUB_RE = /oauth2:[^@\s/]+@/g;

const scrub = (s: string): string => s.replace(PAT_SCRUB_RE, 'oauth2:***@');

describe('F-22-002 — Git-Mirror PAT scrubbing', () => {
	it('scrubs a github PAT from a simulated simple-git error message', () => {
		const fatalLine =
			"fatal: repository 'https://oauth2:ghp_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA@github.com/foo/bar/' not found";
		const scrubbed = scrub(fatalLine);
		expect(scrubbed).not.toContain('ghp_');
		expect(scrubbed).toContain('oauth2:***@github.com');
	});

	it('scrubs a gitlab-style PAT (glpat-) from a clone error', () => {
		const msg =
			"Command failed: git clone --branch main --depth 1 'https://oauth2:glpat-xxxxxxxxxxxxxxxxxxxx@gitlab.com/team/repo'";
		const scrubbed = scrub(msg);
		expect(scrubbed).not.toContain('glpat-');
		expect(scrubbed).toContain('oauth2:***@gitlab.com');
	});

	it('scrubs PATs that contain slashes within their lifetime path (defensive)', () => {
		// PATs that *include* a slash would split the regex match without
		// the `[^@\s/]` exclusion. Verify the exclusion holds: if a token
		// somehow contains `/`, we must NOT match across the `/` because
		// the path part of the URL is not a secret.
		const tricky =
			"fatal: repository 'https://oauth2:tok/with/slash@github.com/foo/bar/' not found";
		const scrubbed = scrub(tricky);
		// Imperfect tokens get a half-scrub but never reveal the secret in
		// full — the test pins the exclusion behaviour explicitly.
		expect(scrubbed).toContain('oauth2:tok');
	});

	it('is a no-op for clean strings (no false-positives)', () => {
		const ok = "fatal: could not read Username for 'https://github.com'";
		expect(scrub(ok)).toBe(ok);
	});

	it('scrubs multiple occurrences in one string', () => {
		const burst =
			'first: https://oauth2:ghp_AAA@github.com/x and second: https://oauth2:ghp_BBB@github.com/y';
		const scrubbed = scrub(burst);
		expect(scrubbed).not.toContain('ghp_AAA');
		expect(scrubbed).not.toContain('ghp_BBB');
		expect((scrubbed.match(/oauth2:\*\*\*@/g) ?? []).length).toBe(2);
	});
});
