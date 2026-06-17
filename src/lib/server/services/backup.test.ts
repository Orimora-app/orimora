import { describe, expect, it } from 'vitest';
import { evaluateBackupHealth, type BackupHealthInput } from './backup';

const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);
const STALE = 48 * 60 * 60 * 1000;
const fresh = NOW - 1 * 60 * 60 * 1000; // 1h ago
const stale = NOW - 60 * 60 * 60 * 1000; // 60h ago

function base(over: Partial<BackupHealthInput> = {}): BackupHealthInput {
	return {
		enabled: true,
		latestDbAt: fresh,
		latestUploadsAt: fresh,
		offsiteConfigured: false,
		lastEgressAt: null,
		lastEgressOffsite: null,
		encryptionConfigured: null,
		nowMs: NOW,
		staleMs: STALE,
		...over,
	};
}

describe('evaluateBackupHealth — DR-5', () => {
	it('disabled is a warning, never green', () => {
		const r = evaluateBackupHealth(base({ enabled: false }));
		expect(r.healthOk).toBe(false);
		expect(r.healthMessage).toMatch(/disabled/i);
	});

	it('fresh DB, no off-site → healthy', () => {
		expect(evaluateBackupHealth(base()).healthOk).toBe(true);
	});

	it('no DB backup → unhealthy', () => {
		const r = evaluateBackupHealth(base({ latestDbAt: null }));
		expect(r.healthOk).toBe(false);
		expect(r.healthMessage).toMatch(/no database backup/i);
	});

	it('stale DB backup → unhealthy (judged on the DB type itself)', () => {
		const r = evaluateBackupHealth(base({ latestDbAt: stale }));
		expect(r.healthOk).toBe(false);
		expect(r.healthMessage).toMatch(/stale/i);
	});

	// A3-H-23: a silently-failing uploads/blob backup must not hide behind a
	// green DB dump — judged on its own freshness.
	it('no uploads backup → unhealthy even when the DB dump is fresh', () => {
		const r = evaluateBackupHealth(base({ latestUploadsAt: null }));
		expect(r.healthOk).toBe(false);
		expect(r.healthMessage).toMatch(/uploads\/blob backup/i);
	});

	it('stale uploads backup → unhealthy even when the DB dump is fresh', () => {
		const r = evaluateBackupHealth(base({ latestUploadsAt: stale }));
		expect(r.healthOk).toBe(false);
		expect(r.healthMessage).toMatch(/uploads\/blob backup is stale/i);
	});

	it('off-site configured but no replication yet → unhealthy', () => {
		const r = evaluateBackupHealth(
			base({ offsiteConfigured: true, encryptionConfigured: true })
		);
		expect(r.healthOk).toBe(false);
		expect(r.healthMessage).toMatch(/no replication has run/i);
	});

	it('off-site configured without encryption → unhealthy (no plaintext egress)', () => {
		const r = evaluateBackupHealth(
			base({
				offsiteConfigured: true,
				encryptionConfigured: false,
				lastEgressAt: fresh,
				lastEgressOffsite: 'ok',
			})
		);
		expect(r.healthOk).toBe(false);
		expect(r.healthMessage).toMatch(/encryption is not configured/i);
	});

	it('off-site replication failed → unhealthy', () => {
		const r = evaluateBackupHealth(
			base({
				offsiteConfigured: true,
				encryptionConfigured: true,
				lastEgressAt: fresh,
				lastEgressOffsite: 'failed',
			})
		);
		expect(r.healthOk).toBe(false);
		expect(r.healthMessage).toMatch(/off-site replication failed/i);
	});

	it('off-site ok but stale → unhealthy', () => {
		const r = evaluateBackupHealth(
			base({
				offsiteConfigured: true,
				encryptionConfigured: true,
				lastEgressAt: stale,
				lastEgressOffsite: 'ok',
			})
		);
		expect(r.healthOk).toBe(false);
		expect(r.healthMessage).toMatch(/off-site copy is stale/i);
	});

	it('fresh DB + fresh encrypted off-site → healthy', () => {
		const r = evaluateBackupHealth(
			base({
				offsiteConfigured: true,
				encryptionConfigured: true,
				lastEgressAt: fresh,
				lastEgressOffsite: 'ok',
			})
		);
		expect(r.healthOk).toBe(true);
		expect(r.healthMessage).toMatch(/off-site/i);
	});

	it('encryptionConfigured null (unknown) skips the encryption check', () => {
		const r = evaluateBackupHealth(
			base({
				offsiteConfigured: true,
				encryptionConfigured: null,
				lastEgressAt: fresh,
				lastEgressOffsite: 'ok',
			})
		);
		expect(r.healthOk).toBe(true);
	});
});
