/**
 * Gate test for the Conventional-Commits commit-msg check. Verifies the pure
 * validator: valid types/scopes/breaking-marks pass, non-conforming subjects
 * fail, and git's auto-generated subjects (merge/revert/fixup) are skipped.
 */
import { describe, it, expect } from 'vitest';
import { checkCommitMessage } from '../../scripts/check-commit-msg.mjs';

describe('commit-msg Conventional-Commits gate', () => {
	it('accepts a typed subject with a scope', () => {
		expect(checkCommitMessage('feat(editor): add inline comments').ok).toBe(true);
	});

	it('accepts a breaking-change mark', () => {
		expect(checkCommitMessage('fix!: drop legacy token format').ok).toBe(true);
	});

	it('accepts a minimal typed subject', () => {
		expect(checkCommitMessage('docs: clarify setup').ok).toBe(true);
	});

	it('rejects a non-conforming subject', () => {
		const { ok, subject } = checkCommitMessage('added some stuff');
		expect(ok).toBe(false);
		expect(subject).toBe('added some stuff');
	});

	it('rejects an unknown type', () => {
		expect(checkCommitMessage('wip: something').ok).toBe(false);
	});

	it('skips merge/revert/fixup subjects', () => {
		expect(checkCommitMessage('Merge branch main into dev').ok).toBe(true);
		expect(checkCommitMessage('Revert "feat: x"').ok).toBe(true);
		expect(checkCommitMessage('fixup! feat: x').ok).toBe(true);
	});

	it('reads the first non-comment, non-empty line as the subject', () => {
		const msg = '\n# please enter a commit message\nfeat: real subject\n';
		expect(checkCommitMessage(msg)).toEqual({ ok: true, subject: 'feat: real subject' });
	});
});
