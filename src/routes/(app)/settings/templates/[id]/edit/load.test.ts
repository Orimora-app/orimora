import { describe, it, expect, beforeAll } from 'vitest';
import { load } from './+page.server';
import { createDocumentTemplate } from '#lib/server/services/templates.ts';
import { seedTestTeam, useTestTransaction } from '../../../../../../tests/helpers/db';
import type { DbOrTx } from '#lib/server/db/index.ts';
import type { Capability } from '#lib/server/policies/capabilities.ts';

type LoadEvent = Parameters<typeof load>[0];

type TemplateLoadData = {
	template: {
		id: string;
		name: string;
		title: string;
		emoji: string | null;
		content: Record<string, unknown> | null;
	};
};

function makeEvent(opts: {
	db: DbOrTx;
	id: string;
	teamId: string | null;
	isSystemAdmin?: boolean;
	capabilities?: Capability[];
}): LoadEvent {
	const user = opts.teamId
		? { teamId: opts.teamId, isSystemAdmin: opts.isSystemAdmin ?? false }
		: null;
	return {
		params: { id: opts.id },
		locals: {
			db: opts.db,
			user,
			capabilities: new Set(opts.capabilities ?? []),
		},
	} as unknown as LoadEvent;
}

/** Runs `load`, returning the thrown error/redirect (or null if it resolved). */
async function captureThrow(
	event: LoadEvent
): Promise<{ status?: number; location?: string } | null> {
	try {
		await load(event);
		return null;
	} catch (e) {
		return e as { status?: number; location?: string };
	}
}

const OTHER_TEAM_ID = '00000000-0000-4000-8000-000000000099';
const UNKNOWN_TEMPLATE_ID = '00000000-0000-4000-8000-0000000000aa';

describe('template editor load (integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam(`tmpl-load-${Date.now()}`, db);
		teamId = team.id;
		userId = user.id;
	});

	it('returns template metadata + content for an authorised user', async () => {
		const db = getDb();
		const content = {
			type: 'doc',
			content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello template' }] }],
		};
		const tpl = await createDocumentTemplate(db, {
			teamId,
			createdById: userId,
			name: 'Meeting notes',
			title: 'Notes',
			emoji: '📝',
			content,
		});

		const result = (await load(
			makeEvent({ db, id: tpl!.id, teamId, isSystemAdmin: true })
		)) as TemplateLoadData;

		expect(result.template.id).toBe(tpl!.id);
		expect(result.template.name).toBe('Meeting notes');
		expect(result.template.title).toBe('Notes');
		expect(result.template.emoji).toBe('📝');
		expect(result.template.content).toEqual(content);
	});

	it('throws 404 for an unknown (but valid) template id', async () => {
		const db = getDb();
		const thrown = await captureThrow(
			makeEvent({ db, id: UNKNOWN_TEMPLATE_ID, teamId, isSystemAdmin: true })
		);
		expect(thrown?.status).toBe(404);
	});

	it('throws 404 for a malformed template id', async () => {
		const db = getDb();
		const thrown = await captureThrow(
			makeEvent({ db, id: 'not-a-uuid', teamId, isSystemAdmin: true })
		);
		expect(thrown?.status).toBe(404);
	});

	it('throws 404 when the template belongs to another team', async () => {
		const db = getDb();
		const tpl = await createDocumentTemplate(db, {
			teamId,
			createdById: userId,
			name: 'Scoped',
		});
		// Authorised (admin) but querying as a different team → not found.
		const thrown = await captureThrow(
			makeEvent({ db, id: tpl!.id, teamId: OTHER_TEAM_ID, isSystemAdmin: true })
		);
		expect(thrown?.status).toBe(404);
	});

	it('throws 403 when the user lacks the template.create capability', async () => {
		const db = getDb();
		const tpl = await createDocumentTemplate(db, {
			teamId,
			createdById: userId,
			name: 'Gated',
		});
		const thrown = await captureThrow(
			makeEvent({ db, id: tpl!.id, teamId, isSystemAdmin: false, capabilities: [] })
		);
		expect(thrown?.status).toBe(403);
	});

	it('redirects to onboarding when the user has no team', async () => {
		const db = getDb();
		const thrown = await captureThrow(makeEvent({ db, id: UNKNOWN_TEMPLATE_ID, teamId: null }));
		expect(thrown?.status).toBe(303);
		expect(thrown?.location).toBe('/onboarding');
	});
});
