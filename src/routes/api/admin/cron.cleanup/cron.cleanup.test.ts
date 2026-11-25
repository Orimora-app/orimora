/**
 * A3-M-40: cron cleanup fail-isolation.
 *
 * Pre-fix one throwing purge aborted the whole handler, silently stalling every
 * remaining retention sweep. These tests mock the purge services and assert that
 * a single failing sweep does NOT prevent the others from running, and that the
 * endpoint reports partial success (200 + an `errors` entry).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// vi.mock is hoisted above these consts — define the spies via vi.hoisted so the
// mock factories can close over already-initialised references.
const m = vi.hoisted(() => ({
	purgeExpiredTrash: vi.fn(),
	pruneOldNotifications: vi.fn(),
	pruneOrphanedNotifications: vi.fn(),
	purgeOrphanedAttachments: vi.fn(),
	sweepDereferencedAttachments: vi.fn(),
	purgeOldAuditEvents: vi.fn(),
	purgeExpiredOAuthRecords: vi.fn(),
	listInvitationsNeedingReminder: vi.fn(),
}));
const {
	purgeExpiredTrash,
	pruneOldNotifications,
	pruneOrphanedNotifications,
	purgeOrphanedAttachments,
	sweepDereferencedAttachments,
	purgeOldAuditEvents,
	purgeExpiredOAuthRecords,
	listInvitationsNeedingReminder,
} = m;

vi.mock('#lib/server/services/document-cleanup.ts', () => ({
	purgeExpiredTrash: m.purgeExpiredTrash,
}));
vi.mock('#lib/server/services/notifications.ts', () => ({
	pruneOldNotifications: m.pruneOldNotifications,
	pruneOrphanedNotifications: m.pruneOrphanedNotifications,
}));
vi.mock('#lib/server/services/attachments.ts', () => ({
	purgeOrphanedAttachments: m.purgeOrphanedAttachments,
}));
vi.mock('#lib/server/services/attachment-gc.ts', () => ({
	sweepDereferencedAttachments: m.sweepDereferencedAttachments,
}));
vi.mock('#lib/server/services/audit.ts', () => ({ purgeOldAuditEvents: m.purgeOldAuditEvents }));
vi.mock('#lib/server/auth/oauth/cleanup.ts', () => ({
	purgeExpiredOAuthRecords: m.purgeExpiredOAuthRecords,
}));
vi.mock('#lib/server/services/invitations.ts', () => ({
	listInvitationsNeedingReminder: m.listInvitationsNeedingReminder,
	markInvitationReminderSent: vi.fn(),
	signInvitationId: vi.fn(() => 'sig'),
	buildSignedInviteUrl: vi.fn(() => 'https://app/invite'),
}));
vi.mock('#lib/server/email/index.ts', () => ({
	renderInviteReminderEmail: vi.fn(() => ({ subject: 's', html: 'h', text: 't' })),
}));
vi.mock('#lib/server/queues/index.ts', () => ({ queueEmail: vi.fn() }));
vi.mock('#lib/server/rate-limit.ts', () => ({
	checkRateLimit: vi.fn(async () => ({ allowed: true })),
}));
vi.mock('#lib/server/config.ts', () => ({
	config: { cronSecret: 'test-cron-secret', auditRetentionDays: 365 },
	// Storage backend is local in tests → the storageReconciled step is skipped
	// (S3 reconcile is covered by its own suite). Without this export the step
	// throws "No isS3Storage export … on the config mock".
	isS3Storage: () => false,
}));

import { POST } from './+server';
import { config } from '#lib/server/config.ts';

function cronEvent() {
	const request = new Request('http://localhost/api/admin/cron.cleanup', {
		method: 'POST',
		headers: { Authorization: `Bearer ${config.cronSecret}` },
	});
	return { request, locals: { db: {} } } as never;
}

describe('cron.cleanup — fail-isolation (A3-M-40)', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		purgeExpiredTrash.mockResolvedValue(1);
		pruneOldNotifications.mockResolvedValue(2);
		pruneOrphanedNotifications.mockResolvedValue(3);
		purgeOrphanedAttachments.mockResolvedValue(4);
		sweepDereferencedAttachments.mockResolvedValue({
			teamsScanned: 0,
			marked: 0,
			cleared: 0,
			deleted: 0,
			wouldDelete: 0,
		});
		purgeOldAuditEvents.mockResolvedValue(5);
		purgeExpiredOAuthRecords.mockResolvedValue({ codes: 0, tokens: 0 });
		listInvitationsNeedingReminder.mockResolvedValue([]);
	});

	it('a failing sweep does not block the others; returns 200 with an errors entry', async () => {
		// The attachments sweep throws — every other sweep must still run.
		purgeOrphanedAttachments.mockRejectedValue(new Error('disk gone'));

		const res = await POST(cronEvent());
		expect(res.status).toBe(200);
		const body = await res.json();

		// The failure is reported, not swallowed, and not fatal.
		expect(body.data.errors).toEqual([
			expect.objectContaining({ step: 'purgedAttachments', message: 'disk gone' }),
		]);

		// Crucially, the sweeps AFTER the failing one still ran.
		expect(purgeOldAuditEvents).toHaveBeenCalledTimes(1);
		expect(purgeExpiredOAuthRecords).toHaveBeenCalledTimes(1);
		expect(listInvitationsNeedingReminder).toHaveBeenCalledTimes(1);

		// And the successful sweeps' results are reported.
		expect(body.data.purgedDocuments).toBe(1);
		expect(body.data.auditEventsPurged).toBe(5);
	});

	it('all green → no errors', async () => {
		const res = await POST(cronEvent());
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.data.errors).toEqual([]);
		expect(body.data.prunedNotifications).toBe(2);
	});

	it('rejects an invalid cron secret before running any sweep', async () => {
		const request = new Request('http://localhost/api/admin/cron.cleanup', {
			method: 'POST',
			headers: { Authorization: 'Bearer wrong' },
		});
		const res = await POST({ request, locals: { db: {} } } as never);
		expect(res.status).toBe(401);
		expect(purgeExpiredTrash).not.toHaveBeenCalled();
	});
});
