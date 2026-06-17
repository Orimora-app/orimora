import { describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS, AUDIT_ACTION_ENTRIES, type AuditAction } from './audit-actions';

describe('AUDIT_ACTIONS registry (E1.3)', () => {
	it('every action maps to a non-empty resourceType', () => {
		for (const [action, resourceType] of AUDIT_ACTION_ENTRIES) {
			expect(action).toMatch(/^[a-z_]+(\.[a-z_]+)+$/);
			expect(resourceType.length).toBeGreaterThan(0);
		}
	});

	it('entries match the object keys (no accidental gaps)', () => {
		expect(AUDIT_ACTION_ENTRIES.length).toBe(Object.keys(AUDIT_ACTIONS).length);
	});

	it('keeps known core actions registered', () => {
		const actions = AUDIT_ACTION_ENTRIES.map(([a]) => a);
		for (const expected of [
			'document.create',
			'auth.step_up',
			'team.mfa_enforcement_enabled',
			'group.add_member',
			'oauth.token_issued',
		] as const) {
			expect(actions).toContain(expected);
		}
	});

	// Compile-time guarantee: only registered verbs satisfy `AuditAction`. These
	// lines are validated by `svelte-check` (tsc), not at runtime.
	it('rejects unregistered action strings at the type level', () => {
		const ok: AuditAction = 'document.create';
		// @ts-expect-error — 'totally.made_up' is not in the registry.
		const bad: AuditAction = 'totally.made_up';
		expect(ok).toBe('document.create');
		expect(bad).toBe('totally.made_up'); // runtime value is irrelevant; the test is the @ts-expect-error
	});
});
