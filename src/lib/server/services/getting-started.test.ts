import { beforeAll, describe, expect, it } from 'vitest';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import {
	documents,
	collections,
	teamLlmConfigs,
	invitations,
} from '#lib/server/db/schema/index.ts';
import type { User } from '#lib/server/db/schema/index.ts';
import {
	buildGettingStartedSteps,
	getGettingStartedSteps,
	hasAppearanceChoice,
	type GettingStartedFacts,
	type GettingStartedPermissions,
} from './getting-started';

const NOTHING_DONE: GettingStartedFacts = {
	hasStructureChoice: false,
	hasDocument: false,
	hasAiProvider: false,
	hasPasskey: false,
	hasConnection: false,
	hasAppearanceChoice: false,
	hasTeammates: false,
	hasSeenTour: false,
};

const ADMIN: GettingStartedPermissions = {
	canSetUpStructure: true,
	canCreateDocument: true,
	canConfigureAi: true,
	canConnect: true,
	canInvite: true,
};

const MEMBER: GettingStartedPermissions = {
	canSetUpStructure: false,
	canCreateDocument: true,
	canConfigureAi: false,
	canConnect: false,
	canInvite: false,
};

describe('getting-started — buildGettingStartedSteps', () => {
	it('should offer every step to a user who may do everything', () => {
		const steps = buildGettingStartedSteps(NOTHING_DONE, ADMIN);

		expect(steps.map((s) => s.id)).toEqual([
			'structure',
			'document',
			'ai',
			'passkey',
			'connect',
			'appearance',
			'invite',
			'tour',
		]);
		expect(steps.every((s) => !s.done)).toBe(true);
	});

	it('should leave out steps the user is not allowed to act on', () => {
		const steps = buildGettingStartedSteps(NOTHING_DONE, MEMBER);

		expect(steps.map((s) => s.id)).toEqual(['document', 'passkey', 'appearance', 'tour']);
	});

	it('should mark a step done from its own fact only', () => {
		const steps = buildGettingStartedSteps({ ...NOTHING_DONE, hasPasskey: true }, ADMIN);

		expect(steps.filter((s) => s.done).map((s) => s.id)).toEqual(['passkey']);
	});
});

describe('getting-started — hasAppearanceChoice', () => {
	it('should be false without preferences or with unrelated ones', () => {
		expect(hasAppearanceChoice(null)).toBe(false);
		expect(hasAppearanceChoice({})).toBe(false);
		expect(hasAppearanceChoice({ showWelcome: true, docPanelTab: 'toc' })).toBe(false);
	});

	it('should be true once a theme, palette or font preset is stored', () => {
		expect(hasAppearanceChoice({ theme: 'dark' })).toBe(true);
		expect(hasAppearanceChoice({ palette: 'warm' })).toBe(true);
		expect(hasAppearanceChoice({ fontPreset: 'orimora' })).toBe(true);
	});
});

describe('getting-started — getGettingStartedSteps (Integration)', () => {
	// The transaction spans the whole file, so rows accumulate from test to test;
	// the order below goes from an empty workspace to a filled one.
	const { getDb } = useTestTransaction();
	let user: User;
	let teamId: string;

	beforeAll(async () => {
		const seeded = await seedTestTeam('getting-started-' + Date.now(), getDb());
		user = seeded.user;
		teamId = seeded.team.id;
	});

	function load(permissions: GettingStartedPermissions = ADMIN) {
		return getGettingStartedSteps(getDb(), {
			userId: user.id,
			teamId,
			preferences: null,
			permissions,
		});
	}

	function doneIds(steps: Awaited<ReturnType<typeof load>>): string[] {
		return steps.filter((s) => s.done).map((s) => s.id);
	}

	it('should report nothing done in a fresh workspace', async () => {
		expect(doneIds(await load())).toEqual([]);
	});

	it('should not count a document in the trash', async () => {
		const db = getDb();
		const [collection] = await db
			.insert(collections)
			.values({ teamId, name: 'T', createdById: user.id })
			.returning();
		await db.insert(documents).values({
			teamId,
			collectionId: collection!.id,
			title: 'Gone',
			createdById: user.id,
			deletedAt: new Date(),
		});

		expect(doneIds(await load())).not.toContain('document');
	});

	it('should tick the AI step for a text provider and the invite step for an invitation', async () => {
		const db = getDb();
		await db.insert(teamLlmConfigs).values({
			teamId,
			label: 'Local',
			provider: 'ollama',
			model: 'llama3',
			kind: 'text',
		});
		await db.insert(invitations).values({
			teamId,
			email: 'colleague@example.com',
			tokenHash: 'gs-token-' + Date.now(),
			invitedById: user.id,
			expiresAt: new Date(Date.now() + 86_400_000),
		});

		expect(doneIds(await load())).toEqual(['ai', 'invite']);
	});

	it('should not probe or report steps the user may not act on', async () => {
		const steps = await load(MEMBER);

		expect(steps.map((s) => s.id)).toEqual(['document', 'passkey', 'appearance', 'tour']);
		expect(steps.some((s) => s.done)).toBe(false);
	});

	it('should tick the document step once the user created a document', async () => {
		const db = getDb();
		const [collection] = await db
			.insert(collections)
			.values({ teamId, name: 'C', createdById: user.id })
			.returning();
		await db.insert(documents).values({
			teamId,
			collectionId: collection!.id,
			title: 'First',
			createdById: user.id,
		});

		expect(doneIds(await load())).toContain('document');
	});
});
