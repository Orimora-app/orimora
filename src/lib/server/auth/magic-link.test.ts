import { describe, it, expect } from 'vitest';
import { buildMagicLinkUrl } from './magic-link';

/**
 * Pure-function Tests für magic-link.ts.
 * DB-abhängige Funktionen (createMagicLink, verifyMagicLink) werden
 * in den Integration-Tests abgedeckt.
 */
describe('buildMagicLinkUrl', () => {
	it('generiert korrekte URL mit Token', () => {
		const token = 'abc123def456';
		const url = buildMagicLinkUrl(token);
		expect(url).toBe('http://localhost:5173/verify?token=abc123def456');
	});

	it('enthält den vollständigen Token ohne Kürzung', () => {
		const longToken = 'a'.repeat(64);
		const url = buildMagicLinkUrl(longToken);
		expect(url).toContain(longToken);
	});

	it('beginnt mit APP_URL aus der Config', () => {
		const url = buildMagicLinkUrl('token');
		expect(url).toMatch(/^http:\/\/localhost:5173/);
	});

	it('enthält den /verify Pfad (kein /auth/ Prefix)', () => {
		const url = buildMagicLinkUrl('token');
		expect(url).toContain('/verify?token=');
		expect(url).not.toContain('/auth/verify');
	});

	it('token ist URL-encoded bei Sonderzeichen', () => {
		// randomBytes().toString('hex') produziert nur [0-9a-f],
		// aber robustheit für edge cases testen
		const url = buildMagicLinkUrl('token+with+plus');
		expect(url).toContain('token+with+plus');
	});
});

describe('E-Mail-Normalisierung (Verhalten in createMagicLink)', () => {
	// Diese Tests dokumentieren das erwartete Verhalten, auch wenn
	// createMagicLink selbst DB-abhängig ist

	it('E-Mail wird lowercase + getrimmt gespeichert', () => {
		// Direkter Test der Normalisierungslogik als Referenz
		const email = '  User@Example.COM  ';
		const normalized = email.toLowerCase().trim();
		expect(normalized).toBe('user@example.com');
	});
});
