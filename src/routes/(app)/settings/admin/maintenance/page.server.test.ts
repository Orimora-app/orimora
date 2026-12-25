/**
 * Settings → Maintenance: the team's horizon. Runs against the real schema.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { actions, load } from './+page.server';
import { seedTestTeam, useTestTransaction } from '../../../../../tests/helpers/db';
import { auditEvents, teams } from '#lib/server/db/schema/index.ts';
import {
	MAINTENANCE_HORIZON_DEFAULT_DAYS,
	MAINTENANCE_HORIZON_MAX_DAYS,
	MAINTENANCE_HORIZON_MIN_DAYS,
} from '#lib/maintenance-state.ts';
import {
	getTeamMaintenanceHorizon,
	setTeamMaintenanceHorizon,
} from '#lib/server/services/teams.ts';
import { ValidationError } from '#lib/server/errors.ts';
import type { Capability } from '#lib/server/policies/capabilities.ts';

describe('Settings → Maintenance', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeEach(async () => {
		const seed = await seedTestTeam('maint-settings-' + crypto.randomUUID(), getDb());
		teamId = seed.team.id;
		userId = seed.user.id;
	});

	function locals(capabilities: Capability[]) {
		return {
			db: getDb(),
			user: { id: userId, teamId, isSystemAdmin: false },
			capabilities: new Set<Capability>(capabilities),
		};
	}
	function submit(horizonDays: string, capabilities: Capability[] = ['settings.maintenance']) {
		const body = new FormData();
		body.set('horizonDays', horizonDays);
		return actions.updateHorizon!({
			request: new Request('http://localhost/settings/admin/maintenance', {
				method: 'POST',
				body,
			}),
			locals: locals(capabilities),
			getClientAddress: () => '127.0.0.1',
		} as unknown as Parameters<NonNullable<typeof actions.updateHorizon>>[0]);
	}
	const storedHorizon = () => getTeamMaintenanceHorizon(getDb(), teamId);
	const auditEntries = () =>
		getDb()
			.select()
			.from(auditEvents)
			.where(
				and(
					eq(auditEvents.teamId, teamId),
					eq(auditEvents.action, 'team.maintenance.change')
				)
			);

	it('should show the horizon and its limits to someone who may set it', async () => {
		const data = await load({
			locals: locals(['settings.maintenance']),
		} as unknown as Parameters<typeof load>[0]);

		expect(data).toEqual({
			horizonDays: MAINTENANCE_HORIZON_DEFAULT_DAYS,
			horizonBounds: {
				min: MAINTENANCE_HORIZON_MIN_DAYS,
				max: MAINTENANCE_HORIZON_MAX_DAYS,
			},
		});
	});

	it('should refuse the page without the capability, also with other settings rights', async () => {
		const attempt = load({
			locals: locals(['settings.team_edit', 'settings.gamification']),
		} as unknown as Parameters<typeof load>[0]);

		await expect(attempt).rejects.toMatchObject({ status: 403 });
	});

	it('should store a new horizon and audit the old and the new value', async () => {
		const result = await submit('90');

		expect(result).toEqual({ horizonSuccess: true });
		expect(await storedHorizon()).toBe(90);
		const entries = await auditEntries();
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({
			actorId: userId,
			resourceId: teamId,
			metadata: { previousHorizonDays: MAINTENANCE_HORIZON_DEFAULT_DAYS, horizonDays: 90 },
		});
	});

	it('should accept both limits', async () => {
		await submit(String(MAINTENANCE_HORIZON_MIN_DAYS));
		const atMin = await storedHorizon();
		await submit(String(MAINTENANCE_HORIZON_MAX_DAYS));

		expect(atMin).toBe(MAINTENANCE_HORIZON_MIN_DAYS);
		expect(await storedHorizon()).toBe(MAINTENANCE_HORIZON_MAX_DAYS);
	});

	it('should not write an audit entry when the value stays the same', async () => {
		await submit(String(MAINTENANCE_HORIZON_DEFAULT_DAYS));

		expect(await auditEntries()).toHaveLength(0);
	});

	it.each([
		['below the minimum', String(MAINTENANCE_HORIZON_MIN_DAYS - 1)],
		['above the maximum', String(MAINTENANCE_HORIZON_MAX_DAYS + 1)],
		['not a whole number', '90.5'],
		['not a number', 'soon'],
		['empty', ''],
	])('should refuse a horizon that is %s', async (_case, value) => {
		const result = await submit(value);

		expect(result).toMatchObject({ status: 400, data: { horizonError: 'invalid' } });
		expect(await storedHorizon()).toBe(MAINTENANCE_HORIZON_DEFAULT_DAYS);
		expect(await auditEntries()).toHaveLength(0);
	});

	it('should refuse the change without the capability', async () => {
		const result = await submit('90', ['settings.team_edit']);

		expect(result).toMatchObject({ status: 403, data: { horizonError: 'forbidden' } });
		expect(await storedHorizon()).toBe(MAINTENANCE_HORIZON_DEFAULT_DAYS);
	});

	it('should change only the own team', async () => {
		const other = await seedTestTeam('maint-settings-other-' + crypto.randomUUID(), getDb());

		await submit('90');

		expect(await getTeamMaintenanceHorizon(getDb(), other.team.id)).toBe(
			MAINTENANCE_HORIZON_DEFAULT_DAYS
		);
	});

	describe('setTeamMaintenanceHorizon', () => {
		it('should refuse a value outside the range, whoever calls it', async () => {
			const attempt = setTeamMaintenanceHorizon(getDb(), teamId, 5);

			await expect(attempt).rejects.toBeInstanceOf(ValidationError);
			expect(await storedHorizon()).toBe(MAINTENANCE_HORIZON_DEFAULT_DAYS);
		});

		it('should return nothing for a team that does not exist', async () => {
			const result = await setTeamMaintenanceHorizon(getDb(), crypto.randomUUID(), 90);

			expect(result).toBeNull();
		});

		it('should be refused by the database below the minimum', async () => {
			// In a savepoint, so the failed statement does not end the test transaction.
			const attempt = getDb().transaction((tx) =>
				tx.update(teams).set({ maintenanceHorizonDays: 1 }).where(eq(teams.id, teamId))
			);

			await expect(attempt).rejects.toThrow();
		});
	});
});
