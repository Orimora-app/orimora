import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { and, eq, gt, isNull, lt } from 'drizzle-orm';
import type { DbOrTx } from '#lib/server/db/index.ts';
import {
	invitations,
	users,
	teams,
	groups,
	groupMemberships,
} from '#lib/server/db/schema/index.ts';
import { config } from '#lib/server/config.ts';
import { logger } from '#lib/server/logger.ts';
import { pseudonymiseEmailForLogs } from '#lib/server/auth/log-pii.ts';
import { createTeamAccount } from '#lib/server/auth/account-creation.ts';
import { normalizeEmail } from '#lib/server/utils/normalize-email.ts';
import { userRepository } from '#lib/server/repositories/userRepository.ts';
import { DomainError } from '#lib/server/errors.ts';
import { getTeamPreferences } from './teams';
import { emailDomainAllowed } from '#lib/server/utils/email-domains.ts';

/** Raised when an invite targets an email outside the team's allowed domains. */
export class InvitationDomainError extends DomainError {
	constructor() {
		super("This email domain is not permitted for this team's allowed-domains policy.");
	}
}

/**
 * A3-H-3: thrown when an existing user who already belongs to a DIFFERENT team
 * tries to accept an invite. Accepting must never silently move an account
 * across tenants (it would strip the victim of their original team and hand
 * their account to the inviting team's admin).
 */
export class InviteAccountConflictError extends DomainError {
	constructor() {
		super('This account already belongs to another team and cannot be moved by an invite.');
	}
}

const INVITE_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
/** Pending invites older than this get one automated reminder (cron). */
export const INVITE_REMINDER_MIN_AGE_MS = 3 * 24 * 60 * 60 * 1000; // 3 days

function hashToken(token: string): string {
	return createHmac('sha256', config.magicLinkSecret).update(token).digest('hex');
}

function invitationLinkHmacPayload(invitationId: string): string {
	return `invitation:${invitationId}`;
}

/**
 * HMAC signature (hex) for a pending invitation id. Used in reminder links (`/invite?id=&sig=`).
 */
export function signInvitationId(invitationId: string): string {
	return createHmac('sha256', config.magicLinkSecret)
		.update(invitationLinkHmacPayload(invitationId))
		.digest('hex');
}

/**
 * Timing-safe verification of {@link signInvitationId}.
 */
export function verifyInvitationIdSignature(invitationId: string, sig: string): boolean {
	const expected = signInvitationId(invitationId);
	const normalized = sig.trim().toLowerCase();
	if (expected.length !== 64 || normalized.length !== 64) return false;
	if (!/^[0-9a-f]{64}$/.test(normalized)) return false;
	try {
		return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(normalized, 'hex'));
	} catch {
		return false;
	}
}

export interface CreatedInvitation {
	token: string;
	email: string;
	id: string;
}

/**
 * Creates an invitation for `email` to join `teamId`.
 * Returns the raw token for the invite link and the invitation row id.
 * Throws if the email is already a team member.
 */
export async function createInvitation(
	db: DbOrTx,
	teamId: string,
	invitedById: string,
	email: string,
	role: 'member' | 'viewer' = 'member',
	/** BCP 47 locale for reminder emails (F-20-006). Defaults to 'en'. */
	locale = 'en'
): Promise<CreatedInvitation> {
	const normalizedEmail = normalizeEmail(email);

	// Check if already a member
	const existing = await db
		.select({ id: users.id })
		.from(users)
		.where(and(eq(users.email, normalizedEmail), eq(users.teamId, teamId)))
		.limit(1);

	if (existing.length > 0) {
		// Domain rule (M-1 taxonomy) so the route surfaces the message cleanly via
		// mapAppError without treating it as an unexpected error to escalate.
		throw new DomainError('This email is already a member of the team.');
	}

	// E1.1: enforce the team's allowed-domains policy at the authoritative point.
	// When the team restricts domains, an invite to an out-of-policy address is
	// refused (closes the bypass where SSO enforced domains but invites did not).
	const [team] = await db
		.select({ allowedDomains: teams.allowedDomains })
		.from(teams)
		.where(eq(teams.id, teamId))
		.limit(1);
	const allowed = team?.allowedDomains
		? team.allowedDomains
				.split(',')
				.map((d) => d.trim().toLowerCase())
				.filter(Boolean)
		: [];
	if (allowed.length > 0 && !emailDomainAllowed(normalizedEmail, allowed)) {
		throw new InvitationDomainError();
	}

	const token = randomBytes(32).toString('hex');
	const tokenHash = hashToken(token);
	const expiresAt = new Date(Date.now() + INVITE_EXPIRY_MS);

	// Revoke any previous pending invite for same email+team
	await db
		.update(invitations)
		.set({ status: 'revoked' })
		.where(
			and(
				eq(invitations.teamId, teamId),
				eq(invitations.email, normalizedEmail),
				eq(invitations.status, 'pending')
			)
		);

	const [inserted] = await db
		.insert(invitations)
		.values({
			teamId,
			email: normalizedEmail,
			tokenHash,
			invitedById,
			role,
			expiresAt,
			locale,
		})
		.returning({ id: invitations.id });

	if (!inserted) {
		throw new Error('Failed to create invitation');
	}

	logger.info('Invitation created', {
		teamId,
		emailHash: pseudonymiseEmailForLogs(normalizedEmail),
	});
	return { token, email: normalizedEmail, id: inserted.id };
}

export interface InvitationDetails {
	id: string;
	teamId: string;
	teamName: string;
	email: string;
	role: string;
	invitedById: string | null;
}

/**
 * Verifies an invite token. Returns details or null if invalid/expired.
 */
export async function verifyInviteToken(
	db: DbOrTx,
	token: string
): Promise<InvitationDetails | null> {
	const tokenHash = hashToken(token);

	const rows = await db
		.select({
			id: invitations.id,
			teamId: invitations.teamId,
			teamName: teams.name,
			email: invitations.email,
			role: invitations.role,
			invitedById: invitations.invitedById,
		})
		.from(invitations)
		.innerJoin(teams, eq(invitations.teamId, teams.id))
		.where(
			and(
				eq(invitations.tokenHash, tokenHash),
				eq(invitations.status, 'pending'),
				gt(invitations.expiresAt, new Date())
			)
		)
		.limit(1);

	return rows[0] ?? null;
}

async function getPendingInvitationDetailsById(
	db: DbOrTx,
	invitationId: string
): Promise<InvitationDetails | null> {
	const rows = await db
		.select({
			id: invitations.id,
			teamId: invitations.teamId,
			teamName: teams.name,
			email: invitations.email,
			role: invitations.role,
			invitedById: invitations.invitedById,
		})
		.from(invitations)
		.innerJoin(teams, eq(invitations.teamId, teams.id))
		.where(
			and(
				eq(invitations.id, invitationId),
				eq(invitations.status, 'pending'),
				gt(invitations.expiresAt, new Date())
			)
		)
		.limit(1);

	return rows[0] ?? null;
}

/**
 * Validates `id` + `sig` and returns invitation details if still pending.
 */
export async function verifyInviteSignedLink(
	db: DbOrTx,
	invitationId: string,
	sig: string
): Promise<InvitationDetails | null> {
	if (!verifyInvitationIdSignature(invitationId, sig)) return null;
	return getPendingInvitationDetailsById(db, invitationId);
}

/**
 * Maps the invitation role to the name of the system group the user should
 * be placed in. Mirrors the logic in bootstrapSystemGroups.ts.
 */
function roleToSystemGroupName(role: string): string {
	return role === 'viewer' ? 'Viewers' : 'Members';
}

async function assignOrUpdateUserForInvite(
	db: DbOrTx,
	email: string,
	teamId: string,
	role: string
): Promise<string> {
	const existing = await db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.email, email))
		.limit(1);

	let userId: string;

	if (existing[0]) {
		userId = existing[0].id;
		// A3-H-3: never reassign a user who already belongs to a DIFFERENT team.
		// The SSO JIT path guards its bind on `teamId IS NULL`; the invite path
		// did not, so accepting an invite silently moved a foreign account into
		// the inviting team. Refuse instead.
		const [cur] = await db
			.select({ teamId: users.teamId })
			.from(users)
			.where(eq(users.id, userId))
			.limit(1);
		if (cur?.teamId && cur.teamId !== teamId) {
			throw new InviteAccountConflictError();
		}
		// F-03-018b / ADR 0004 Phase 1.3+: do NOT write the deprecated
		// `users.role` column on user-creation/update paths. The system-
		// group membership written below is the source of truth for
		// authorisation. The legacy column will be dropped in v0.2.0.
		// Bind teamId only when unassigned (idempotent no-op if already this team).
		await userRepository.attachToTeam(db, userId, teamId);
	} else {
		const name = email.split('@')[0] ?? email;
		userId = await createTeamAccount(db, { email, name, teamId });
	}

	// Immediately add the user to the appropriate system group so their
	// capabilities are active without waiting for the next bootstrap run.
	const groupName = roleToSystemGroupName(role);
	const [systemGroup] = await db
		.select({ id: groups.id })
		.from(groups)
		.where(
			and(eq(groups.teamId, teamId), eq(groups.name, groupName), eq(groups.isSystem, true))
		)
		.limit(1);

	if (systemGroup) {
		await db
			.insert(groupMemberships)
			.values({ groupId: systemGroup.id, userId })
			.onConflictDoNothing();
	}

	return userId;
}

/**
 * Accepts an invitation: creates or updates the user, assigns them to the team.
 * Returns the userId, or null if the token is invalid, expired, or already claimed.
 *
 * F-06-006: Uses an atomic-claim pattern — the status flip from 'pending' →
 * 'accepted' is a single `UPDATE … RETURNING` that serves as a distributed lock.
 * Concurrent requests racing on the same token (e.g. email prefetchers) get an
 * empty result set and return null, so the user is created exactly once.
 * The entire operation runs in a transaction so that a failure in
 * `assignOrUpdateUserForInvite` rolls the status flip back, leaving the token
 * still claimable on retry.
 */
export async function acceptInvitation(db: DbOrTx, token: string): Promise<string | null> {
	const tokenHash = hashToken(token);

	return db.transaction(async (tx) => {
		// Atomic claim — only the first concurrent caller gets a row back.
		const [claimed] = await tx
			.update(invitations)
			.set({ status: 'accepted', acceptedAt: new Date() })
			.where(
				and(
					eq(invitations.tokenHash, tokenHash),
					eq(invitations.status, 'pending'),
					gt(invitations.expiresAt, new Date())
				)
			)
			.returning({
				teamId: invitations.teamId,
				email: invitations.email,
				role: invitations.role,
			});

		if (!claimed) return null;

		const userId = await assignOrUpdateUserForInvite(
			tx,
			claimed.email,
			claimed.teamId,
			claimed.role
		);
		logger.info('Invitation accepted', { userId, teamId: claimed.teamId });
		return userId;
	});
}

/**
 * Same as {@link acceptInvitation} but uses a signed invitation id (reminder /
 * deep links). HMAC verification happens before any DB round-trip.
 *
 * F-06-006: Applies the same atomic-claim pattern as `acceptInvitation`.
 */
export async function acceptInvitationBySignedLink(
	db: DbOrTx,
	invitationId: string,
	sig: string
): Promise<string | null> {
	// HMAC check is CPU-only — do it before touching the DB.
	if (!verifyInvitationIdSignature(invitationId, sig)) return null;

	return db.transaction(async (tx) => {
		const [claimed] = await tx
			.update(invitations)
			.set({ status: 'accepted', acceptedAt: new Date() })
			.where(
				and(
					eq(invitations.id, invitationId),
					eq(invitations.status, 'pending'),
					gt(invitations.expiresAt, new Date())
				)
			)
			.returning({
				teamId: invitations.teamId,
				email: invitations.email,
				role: invitations.role,
			});

		if (!claimed) return null;

		const userId = await assignOrUpdateUserForInvite(
			tx,
			claimed.email,
			claimed.teamId,
			claimed.role
		);
		logger.info('Invitation accepted (signed link)', { userId, teamId: claimed.teamId });
		return userId;
	});
}

export interface PendingInvitation {
	id: string;
	email: string;
	role: string;
	createdAt: Date;
	expiresAt: Date;
	invitedByName: string | null;
}

/**
 * Lists all pending invitations for a team.
 */
export async function listPendingInvitations(
	db: DbOrTx,
	teamId: string
): Promise<PendingInvitation[]> {
	const rows = await db
		.select({
			id: invitations.id,
			email: invitations.email,
			role: invitations.role,
			createdAt: invitations.createdAt,
			expiresAt: invitations.expiresAt,
			invitedByName: users.name,
		})
		.from(invitations)
		.leftJoin(users, eq(invitations.invitedById, users.id))
		.where(
			and(
				eq(invitations.teamId, teamId),
				eq(invitations.status, 'pending'),
				gt(invitations.expiresAt, new Date())
			)
		);

	return rows.map((r) => ({
		id: r.id,
		email: r.email,
		role: r.role,
		createdAt: r.createdAt,
		expiresAt: r.expiresAt,
		invitedByName: r.invitedByName ?? null,
	}));
}

export interface InvitationReminderRow {
	id: string;
	email: string;
	teamName: string;
	inviterName: string | null;
	/** BCP 47 locale persisted at invite creation (F-20-006). */
	locale: string;
	/** Team email branding for the reminder (F-20-007). */
	brandColor: string | null;
	logoUrl: string | null;
}

/**
 * Pending invitations eligible for a single automated reminder (cron).
 */
export async function listInvitationsNeedingReminder(db: DbOrTx): Promise<InvitationReminderRow[]> {
	const cutoff = new Date(Date.now() - INVITE_REMINDER_MIN_AGE_MS);
	const rows = await db
		.select({
			id: invitations.id,
			email: invitations.email,
			teamName: teams.name,
			preferences: teams.preferences,
			inviterName: users.name,
			locale: invitations.locale,
		})
		.from(invitations)
		.innerJoin(teams, eq(invitations.teamId, teams.id))
		.leftJoin(users, eq(invitations.invitedById, users.id))
		.where(
			and(
				eq(invitations.status, 'pending'),
				gt(invitations.expiresAt, new Date()),
				lt(invitations.createdAt, cutoff),
				isNull(invitations.reminderSentAt)
			)
		);

	return rows.map((r) => {
		const prefs = getTeamPreferences(r.preferences);
		return {
			id: r.id,
			email: r.email,
			teamName: r.teamName,
			inviterName: r.inviterName ?? null,
			locale: r.locale,
			brandColor: prefs.brandColor ?? null,
			logoUrl: prefs.logoUrl ?? null,
		};
	});
}

export async function markInvitationReminderSent(db: DbOrTx, invitationId: string): Promise<void> {
	await db
		.update(invitations)
		.set({ reminderSentAt: new Date() })
		.where(eq(invitations.id, invitationId));
}

/**
 * Revokes a pending invitation.
 */
export async function revokeInvitation(db: DbOrTx, id: string, teamId: string): Promise<boolean> {
	const result = await db
		.update(invitations)
		.set({ status: 'revoked' })
		.where(and(eq(invitations.id, id), eq(invitations.teamId, teamId)))
		.returning({ id: invitations.id });
	return result.length > 0;
}

export function buildInviteUrl(token: string): string {
	return `${config.appUrl}/invite?token=${encodeURIComponent(token)}`;
}

export function buildSignedInviteUrl(invitationId: string, sig: string): string {
	return `${config.appUrl}/invite?id=${encodeURIComponent(invitationId)}&sig=${encodeURIComponent(sig)}`;
}
