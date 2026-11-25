/**
 * Unit tests for the storage-quota service (F-03-021).
 *
 * The service is tested with a minimal DB stub — we don't spin up a real
 * PostgreSQL instance here. The stub returns controlled rows so each unit
 * test focuses on the logic in the service layer, not the DB driver.
 *
 * Integration tests (real DB) for the upload-route enforcement live in
 * a separate file once E2E coverage is added in a later phase.
 */
import { describe, it, expect, vi } from 'vitest';
import type { DbOrTx } from '#lib/server/db/index.ts';

// Each test below builds its own Drizzle-call-chain stub inline because
// individual cases need different return values per query in a fixed order
// (e.g. team-quota row, kind-aggregation, user-row, usage-aggregation).
// A shared makeDb() helper was tried but offered no real reuse — each test
// override what it needs anyway — so it was removed in favour of explicit
// per-test stubs that read top-to-bottom.

// ── formatBytes ───────────────────────────────────────────────────────────────

import { formatBytes } from './storage-quota';

describe('formatBytes', () => {
	it('formats bytes < 1024 as B', () => {
		expect(formatBytes(0)).toBe('0 B');
		expect(formatBytes(512)).toBe('512 B');
		expect(formatBytes(1023)).toBe('1023 B');
	});

	it('formats KB correctly', () => {
		expect(formatBytes(1024)).toBe('1.0 KB');
		expect(formatBytes(1536)).toBe('1.5 KB');
		expect(formatBytes(10 * 1024)).toBe('10 KB');
	});

	it('formats MB correctly', () => {
		expect(formatBytes(1024 * 1024)).toBe('1.0 MB');
		expect(formatBytes(2.5 * 1024 * 1024)).toBe('2.5 MB');
	});

	it('formats GB correctly', () => {
		const GiB = 1024 * 1024 * 1024;
		expect(formatBytes(GiB)).toBe('1.0 GB');
		expect(formatBytes(5 * GiB)).toBe('5.0 GB');
	});

	it('formats large values as TB', () => {
		const TiB = 1024 ** 4;
		expect(formatBytes(TiB)).toBe('1.0 TB');
	});
});

// ── QuotaExceededError ────────────────────────────────────────────────────────

import { QuotaExceededError } from './storage-quota';

describe('QuotaExceededError', () => {
	it('is an instance of Error', () => {
		const err = new QuotaExceededError('team', {
			usedBytes: 100,
			quotaBytes: 90,
			incomingBytes: 20,
			hint: 'Full.',
		});
		expect(err).toBeInstanceOf(Error);
		expect(err.name).toBe('QuotaExceededError');
		expect(err.scope).toBe('team');
		expect(err.status.hint).toBe('Full.');
	});

	it('team and user scopes are both valid', () => {
		const team = new QuotaExceededError('team', {
			usedBytes: 100,
			quotaBytes: 100,
			incomingBytes: 1,
			hint: '',
		});
		const user = new QuotaExceededError('user', {
			usedBytes: 50,
			quotaBytes: 50,
			incomingBytes: 1,
			hint: '',
		});
		expect(team.scope).toBe('team');
		expect(user.scope).toBe('user');
	});
});

// ── getTeamStorageStatus ──────────────────────────────────────────────────────

import { getTeamStorageStatus } from './storage-quota';

describe('getTeamStorageStatus', () => {
	const DEFAULT_QUOTA = 5 * 1024 * 1024 * 1024; // 5 GiB from config default

	it('returns state=ok when usage is below warnPercent', async () => {
		const teamSel = vi.fn().mockReturnValue({
			from: vi.fn().mockReturnValue({
				where: vi.fn().mockReturnValue({
					limit: vi.fn().mockResolvedValue([{ quota: null }]),
				}),
			}),
		});
		const kindAgg = vi.fn().mockReturnValue({
			from: vi.fn().mockReturnValue({
				where: vi.fn().mockReturnValue({
					groupBy: vi
						.fn()
						.mockResolvedValue([{ kind: 'attachment', total: 1024 * 1024 }]),
				}),
			}),
		});

		let callCount = 0;
		const db = {
			select: () => {
				callCount++;
				return callCount === 1 ? teamSel() : kindAgg();
			},
		} as unknown as DbOrTx;

		const status = await getTeamStorageStatus(db, 'team-1');
		expect(status.state).toBe('ok');
		expect(status.quotaBytes).toBe(DEFAULT_QUOTA);
		expect(status.isCustomQuota).toBe(false);
		expect(status.byKind.attachment).toBe(1024 * 1024);
	});

	it('uses custom quota when set', async () => {
		const CUSTOM_QUOTA = 2 * 1024 * 1024 * 1024; // 2 GiB
		const teamSel = vi.fn().mockReturnValue({
			from: vi.fn().mockReturnValue({
				where: vi.fn().mockReturnValue({
					limit: vi.fn().mockResolvedValue([{ quota: CUSTOM_QUOTA }]),
				}),
			}),
		});
		const kindAgg = vi.fn().mockReturnValue({
			from: vi.fn().mockReturnValue({
				where: vi.fn().mockReturnValue({
					groupBy: vi.fn().mockResolvedValue([]),
				}),
			}),
		});

		let callCount = 0;
		const db = {
			select: () => {
				callCount++;
				return callCount === 1 ? teamSel() : kindAgg();
			},
		} as unknown as DbOrTx;

		const status = await getTeamStorageStatus(db, 'team-1');
		expect(status.quotaBytes).toBe(CUSTOM_QUOTA);
		expect(status.isCustomQuota).toBe(true);
	});

	it('returns state=warn at 80% usage', async () => {
		const QUOTA = 100 * 1024 * 1024;
		const USED = 82 * 1024 * 1024; // 82%
		const teamSel = vi.fn().mockReturnValue({
			from: vi.fn().mockReturnValue({
				where: vi.fn().mockReturnValue({
					limit: vi.fn().mockResolvedValue([{ quota: QUOTA }]),
				}),
			}),
		});
		const kindAgg = vi.fn().mockReturnValue({
			from: vi.fn().mockReturnValue({
				where: vi.fn().mockReturnValue({
					groupBy: vi.fn().mockResolvedValue([{ kind: 'attachment', total: USED }]),
				}),
			}),
		});

		let callCount = 0;
		const db = {
			select: () => {
				callCount++;
				return callCount === 1 ? teamSel() : kindAgg();
			},
		} as unknown as DbOrTx;

		const status = await getTeamStorageStatus(db, 'team-1');
		expect(status.state).toBe('warn');
		expect(status.percent).toBe(82);
	});

	it('returns state=over when usage exceeds quota', async () => {
		const QUOTA = 100;
		const teamSel = vi.fn().mockReturnValue({
			from: vi.fn().mockReturnValue({
				where: vi.fn().mockReturnValue({
					limit: vi.fn().mockResolvedValue([{ quota: QUOTA }]),
				}),
			}),
		});
		const kindAgg = vi.fn().mockReturnValue({
			from: vi.fn().mockReturnValue({
				where: vi.fn().mockReturnValue({
					groupBy: vi.fn().mockResolvedValue([{ kind: 'attachment', total: 110 }]),
				}),
			}),
		});

		let callCount = 0;
		const db = {
			select: () => {
				callCount++;
				return callCount === 1 ? teamSel() : kindAgg();
			},
		} as unknown as DbOrTx;

		const status = await getTeamStorageStatus(db, 'team-1');
		expect(status.state).toBe('over');
	});
});

// ── getUserStorageStatus ──────────────────────────────────────────────────────

import { getUserStorageStatus } from './storage-quota';

describe('getUserStorageStatus', () => {
	it('returns state=ok and null percent when no soft limit', async () => {
		const userSel = vi.fn().mockReturnValue({
			from: vi.fn().mockReturnValue({
				where: vi.fn().mockReturnValue({
					limit: vi.fn().mockResolvedValue([{ softLimit: null, noticedAt: null }]),
				}),
			}),
		});
		const usageSel = vi.fn().mockReturnValue({
			from: vi.fn().mockReturnValue({
				where: vi.fn().mockResolvedValue([{ total: 500_000 }]),
			}),
		});

		let callCount = 0;
		const db = {
			select: () => {
				callCount++;
				return callCount === 1 ? userSel() : usageSel();
			},
		} as unknown as DbOrTx;

		const status = await getUserStorageStatus(db, 'user-1');
		expect(status.softLimitBytes).toBeNull();
		expect(status.percent).toBeNull();
		expect(status.state).toBe('ok');
		expect(status.noticeAcknowledged).toBe(false);
	});

	it('reports warn state when approaching soft limit', async () => {
		const SOFT_LIMIT = 1024 * 1024; // 1 MB
		const userSel = vi.fn().mockReturnValue({
			from: vi.fn().mockReturnValue({
				where: vi.fn().mockReturnValue({
					limit: vi.fn().mockResolvedValue([{ softLimit: SOFT_LIMIT, noticedAt: null }]),
				}),
			}),
		});
		const usageSel = vi.fn().mockReturnValue({
			from: vi.fn().mockReturnValue({
				where: vi.fn().mockResolvedValue([{ total: 850_000 }]), // 81%
			}),
		});

		let callCount = 0;
		const db = {
			select: () => {
				callCount++;
				return callCount === 1 ? userSel() : usageSel();
			},
		} as unknown as DbOrTx;

		const status = await getUserStorageStatus(db, 'user-1');
		expect(status.percent).toBe(81);
		expect(status.state).toBe('warn');
	});

	it('reflects notice acknowledged state', async () => {
		const userSel = vi.fn().mockReturnValue({
			from: vi.fn().mockReturnValue({
				where: vi.fn().mockReturnValue({
					limit: vi.fn().mockResolvedValue([{ softLimit: 1000, noticedAt: new Date() }]),
				}),
			}),
		});
		const usageSel = vi.fn().mockReturnValue({
			from: vi.fn().mockReturnValue({
				where: vi.fn().mockResolvedValue([{ total: 1100 }]),
			}),
		});

		let callCount = 0;
		const db = {
			select: () => {
				callCount++;
				return callCount === 1 ? userSel() : usageSel();
			},
		} as unknown as DbOrTx;

		const status = await getUserStorageStatus(db, 'user-1');
		expect(status.noticeAcknowledged).toBe(true);
		expect(status.state).toBe('over');
	});
});

// ── assertCanUpload ───────────────────────────────────────────────────────────

import { assertCanUpload } from './storage-quota';

/** Build a db stub where team has QUOTA and user has USED bytes + optional soft limit */
function makeAssertDb({
	teamQuota = 1000,
	teamUsed = 0,
	userUsed = 0,
	userSoftLimit = null as number | null,
	userNoticedAt = null as Date | null,
} = {}) {
	let callCount = 0;
	const db = {
		select: () => {
			callCount++;
			switch (callCount) {
				case 1:
					// getTeamStorageStatus — teams row
					return {
						from: () => ({
							where: () => ({
								limit: () => Promise.resolve([{ quota: teamQuota }]),
							}),
						}),
					};
				case 2:
					// getTeamStorageStatus — kind aggregation
					return {
						from: () => ({
							where: () => ({
								groupBy: () =>
									Promise.resolve(
										teamUsed > 0
											? [{ kind: 'attachment', total: teamUsed }]
											: []
									),
							}),
						}),
					};
				case 3:
					// getUserStorageStatus — users row
					return {
						from: () => ({
							where: () => ({
								limit: () =>
									Promise.resolve([
										{
											softLimit: userSoftLimit,
											noticedAt: userNoticedAt,
										},
									]),
							}),
						}),
					};
				case 4:
					// getUserStorageStatus — usage aggregation
					return {
						from: () => ({
							where: () => Promise.resolve([{ total: userUsed }]),
						}),
					};
				default:
					return {
						from: () => ({ where: () => ({ limit: () => Promise.resolve([]) }) }),
					};
			}
		},
		update: () => ({
			set: () => ({
				where: () => Promise.resolve(),
			}),
		}),
	} as unknown as DbOrTx;
	return db;
}

describe('assertCanUpload', () => {
	it('resolves with noticeIssued=false under quota', async () => {
		const db = makeAssertDb({ teamQuota: 1000, teamUsed: 100 });
		const result = await assertCanUpload(db, {
			teamId: 'team-1',
			userId: 'user-1',
			incomingBytes: 100,
		});
		expect(result.noticeIssued).toBe(false);
	});

	it('throws QuotaExceededError(team) when team quota is exceeded', async () => {
		const db = makeAssertDb({ teamQuota: 100, teamUsed: 90 });
		await expect(
			assertCanUpload(db, { teamId: 'team-1', userId: 'user-1', incomingBytes: 20 })
		).rejects.toMatchObject({ scope: 'team', name: 'QuotaExceededError' });
	});

	it('resolves noticeIssued=true on first soft-limit breach', async () => {
		const db = makeAssertDb({
			teamQuota: 10000,
			teamUsed: 0,
			userSoftLimit: 100,
			userUsed: 90,
			userNoticedAt: null,
		});
		const result = await assertCanUpload(db, {
			teamId: 'team-1',
			userId: 'user-1',
			incomingBytes: 20,
		});
		expect(result.noticeIssued).toBe(true);
	});

	it('throws QuotaExceededError(user) on second soft-limit breach', async () => {
		const db = makeAssertDb({
			teamQuota: 10000,
			teamUsed: 0,
			userSoftLimit: 100,
			userUsed: 90,
			userNoticedAt: new Date(),
		});
		await expect(
			assertCanUpload(db, { teamId: 'team-1', userId: 'user-1', incomingBytes: 20 })
		).rejects.toMatchObject({ scope: 'user', name: 'QuotaExceededError' });
	});

	it('allows upload exactly at soft-limit boundary (under = ok)', async () => {
		const db = makeAssertDb({
			teamQuota: 10000,
			teamUsed: 0,
			userSoftLimit: 200,
			userUsed: 100,
		});
		const result = await assertCanUpload(db, {
			teamId: 'team-1',
			userId: 'user-1',
			incomingBytes: 100, // 100 + 100 = 200 exactly — NOT over
		});
		expect(result.noticeIssued).toBe(false);
	});
});

// ── setUserSoftLimit ──────────────────────────────────────────────────────────

import { setUserSoftLimit } from './storage-quota';

describe('setUserSoftLimit', () => {
	it('calls db.update with the new value', async () => {
		const updateSpy = vi.fn().mockReturnValue({
			set: vi.fn().mockReturnValue({
				where: vi.fn().mockResolvedValue(undefined),
			}),
		});
		const selectSpy = vi.fn().mockReturnValue({
			from: vi.fn().mockReturnValue({
				where: vi.fn().mockReturnValue({
					limit: vi.fn().mockResolvedValue([{ current: 500 }]),
				}),
			}),
		});
		const db = { select: selectSpy, update: updateSpy } as unknown as DbOrTx;

		await setUserSoftLimit(db, { userId: 'u-1', teamId: 't-1', newSoftLimitBytes: 1000 });
		expect(updateSpy).toHaveBeenCalledOnce();
	});

	it('clears notice when limit is raised', async () => {
		const setSpy = vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue(undefined) });
		const updateSpy = vi.fn().mockReturnValue({ set: setSpy });
		const selectSpy = vi.fn().mockReturnValue({
			from: vi.fn().mockReturnValue({
				where: vi.fn().mockReturnValue({
					limit: vi.fn().mockResolvedValue([{ current: 500 }]),
				}),
			}),
		});
		const db = { select: selectSpy, update: updateSpy } as unknown as DbOrTx;

		// Raising limit from 500 → 1000 should clear notice
		await setUserSoftLimit(db, { userId: 'u-1', teamId: 't-1', newSoftLimitBytes: 1000 });
		expect(setSpy).toHaveBeenCalledWith(
			expect.objectContaining({ storageNoticeAcknowledgedAt: null })
		);
	});

	it('does NOT clear notice when limit is lowered', async () => {
		const setSpy = vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue(undefined) });
		const updateSpy = vi.fn().mockReturnValue({ set: setSpy });
		const selectSpy = vi.fn().mockReturnValue({
			from: vi.fn().mockReturnValue({
				where: vi.fn().mockReturnValue({
					limit: vi.fn().mockResolvedValue([{ current: 1000 }]),
				}),
			}),
		});
		const db = { select: selectSpy, update: updateSpy } as unknown as DbOrTx;

		// Lowering from 1000 → 500 should keep existing notice
		await setUserSoftLimit(db, { userId: 'u-1', teamId: 't-1', newSoftLimitBytes: 500 });
		expect(setSpy).toHaveBeenCalledWith(
			expect.objectContaining({ storageNoticeAcknowledgedAt: undefined })
		);
	});
});
