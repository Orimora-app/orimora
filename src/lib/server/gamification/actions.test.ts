import { describe, it, expect } from 'vitest';
import {
	GAMIFICATION_ACTIONS,
	ALL_GAMIFICATION_ACTIONS,
	KNOWLEDGE_MAINTENANCE_WINDOW_DAYS,
	resolveDocumentUpdateAction,
} from './actions';

describe('GAMIFICATION_ACTIONS registry', () => {
	it('values are unique snake_case identifiers', () => {
		const values = ALL_GAMIFICATION_ACTIONS;
		expect(new Set(values).size).toBe(values.length);
		for (const v of values) expect(v).toMatch(/^[a-z]+(_[a-z]+)*$/);
	});
});

describe('resolveDocumentUpdateAction (PR-2 — no point stacking)', () => {
	const now = Date.UTC(2026, 5, 29); // fixed reference
	const dayMs = 24 * 60 * 60 * 1000;
	const ACTOR = 'user-1';

	it('returns DOCUMENT_UPDATED_OTHER when editing someone else’s document', () => {
		const action = resolveDocumentUpdateAction({
			actorId: ACTOR,
			ownerId: 'user-2',
			lastUpdatedAt: new Date(now), // age irrelevant for foreign docs
			textChanged: true,
			now,
		});
		expect(action).toBe(GAMIFICATION_ACTIONS.DOCUMENT_UPDATED_OTHER);
	});

	it('foreign doc wins over staleness (mutually exclusive, no stacking)', () => {
		const action = resolveDocumentUpdateAction({
			actorId: ACTOR,
			ownerId: 'user-2',
			lastUpdatedAt: new Date(now - 100 * dayMs), // also stale, but foreign takes precedence
			textChanged: true,
			now,
		});
		expect(action).toBe(GAMIFICATION_ACTIONS.DOCUMENT_UPDATED_OTHER);
	});

	it('returns KNOWLEDGE_MAINTAINED for own doc untouched beyond the window', () => {
		const action = resolveDocumentUpdateAction({
			actorId: ACTOR,
			ownerId: ACTOR,
			lastUpdatedAt: new Date(now - (KNOWLEDGE_MAINTENANCE_WINDOW_DAYS + 1) * dayMs),
			textChanged: true,
			now,
		});
		expect(action).toBe(GAMIFICATION_ACTIONS.KNOWLEDGE_MAINTAINED);
	});

	it('should not count an edit that left the text unchanged as maintenance (E6)', () => {
		const action = resolveDocumentUpdateAction({
			actorId: ACTOR,
			ownerId: ACTOR,
			lastUpdatedAt: new Date(now - (KNOWLEDGE_MAINTENANCE_WINDOW_DAYS + 1) * dayMs),
			textChanged: false,
			now,
		});
		expect(action).toBe(GAMIFICATION_ACTIONS.DOCUMENT_UPDATED);
	});

	it('returns DOCUMENT_UPDATED for own recently-edited doc', () => {
		const action = resolveDocumentUpdateAction({
			actorId: ACTOR,
			ownerId: ACTOR,
			lastUpdatedAt: new Date(now - 1 * dayMs),
			textChanged: true,
			now,
		});
		expect(action).toBe(GAMIFICATION_ACTIONS.DOCUMENT_UPDATED);
	});

	it('treats exactly-at-window as not yet stale (strictly greater)', () => {
		const action = resolveDocumentUpdateAction({
			actorId: ACTOR,
			ownerId: ACTOR,
			lastUpdatedAt: new Date(now - KNOWLEDGE_MAINTENANCE_WINDOW_DAYS * dayMs),
			textChanged: true,
			now,
		});
		expect(action).toBe(GAMIFICATION_ACTIONS.DOCUMENT_UPDATED);
	});
});
