import type { badges } from '#lib/server/db/schema/index.ts';
import { GAMIFICATION_ACTIONS as GA } from './actions';

/**
 * Seed data for badges table. conditionType drives the evaluation engine:
 * - 'count'        → COUNT(point_events WHERE action = conditionEvent) >= conditionThreshold
 * - 'total_points' → SUM(point_events.points) >= conditionThreshold
 * - 'streak'       → consecutive active days >= conditionThreshold
 * - 'manual'       → never auto-evaluated, admin-only award
 */
export type BadgeSeed = typeof badges.$inferInsert;

export const DEFAULT_BADGES: BadgeSeed[] = [
	// ── Writing ──────────────────────────────────────────────────────────────
	{
		id: 'first_doc',
		name: 'First Word',
		description: 'Created your first document',
		emoji: '✏️',
		category: 'writing',
		bonusPoints: 50,
		conditionType: 'count',
		conditionEvent: GA.DOCUMENT_CREATED,
		conditionThreshold: 1,
	},
	{
		id: 'ten_docs',
		name: 'Prolific Writer',
		description: 'Created 10 documents',
		emoji: '📚',
		category: 'writing',
		bonusPoints: 100,
		conditionType: 'count',
		conditionEvent: GA.DOCUMENT_CREATED,
		conditionThreshold: 10,
	},
	{
		id: 'fifty_docs',
		name: 'Knowledge Architect',
		description: 'Created 50 documents',
		emoji: '🏛️',
		category: 'writing',
		bonusPoints: 300,
		conditionType: 'count',
		conditionEvent: GA.DOCUMENT_CREATED,
		conditionThreshold: 50,
	},
	{
		id: 'first_publish',
		name: 'Publisher',
		description: 'Published your first document',
		emoji: '🚀',
		category: 'writing',
		bonusPoints: 75,
		conditionType: 'count',
		conditionEvent: GA.DOCUMENT_PUBLISHED,
		conditionThreshold: 1,
	},
	{
		id: 'ten_published',
		name: 'Editorial Voice',
		description: 'Published 10 documents',
		emoji: '📰',
		category: 'writing',
		bonusPoints: 200,
		conditionType: 'count',
		conditionEvent: GA.DOCUMENT_PUBLISHED,
		conditionThreshold: 10,
	},

	// ── Exploration ──────────────────────────────────────────────────────────
	{
		id: 'first_tag',
		name: 'Tagger',
		description: 'Tagged your first document',
		emoji: '🏷️',
		category: 'exploration',
		bonusPoints: 25,
		conditionType: 'count',
		conditionEvent: GA.DOCUMENT_TAGGED,
		conditionThreshold: 1,
	},
	{
		id: 'first_star',
		name: 'Bookmarker',
		description: 'Starred your first document',
		emoji: '⭐',
		category: 'exploration',
		bonusPoints: 10,
		conditionType: 'count',
		conditionEvent: GA.DOCUMENT_STARRED,
		conditionThreshold: 1,
	},
	{
		id: 'first_import',
		name: 'Migrant',
		description: 'Imported a Markdown file',
		emoji: '📥',
		category: 'exploration',
		bonusPoints: 50,
		conditionType: 'count',
		conditionEvent: GA.DOCUMENT_IMPORTED,
		conditionThreshold: 1,
	},
	{
		id: 'first_duplicate',
		name: 'Clone Wars',
		description: 'Duplicated a document',
		emoji: '📋',
		category: 'exploration',
		bonusPoints: 15,
		conditionType: 'count',
		conditionEvent: GA.DOCUMENT_DUPLICATED,
		conditionThreshold: 1,
	},

	// ── Streaks ──────────────────────────────────────────────────────────────
	{
		id: 'streak_7',
		name: 'Week Warrior',
		description: 'Reached a 7-day streak',
		emoji: '🔥',
		category: 'streak',
		bonusPoints: 100,
		conditionType: 'streak',
		conditionEvent: null,
		conditionThreshold: 7,
	},
	{
		id: 'streak_30',
		name: 'Monthly Marathon',
		description: 'Reached a 30-day streak',
		emoji: '🚀',
		category: 'streak',
		bonusPoints: 500,
		conditionType: 'streak',
		conditionEvent: null,
		conditionThreshold: 30,
	},
	{
		id: 'streak_90',
		name: 'Unstoppable',
		description: 'Reached a 90-day streak',
		emoji: '⚡',
		category: 'streak',
		bonusPoints: 1500,
		conditionType: 'streak',
		conditionEvent: null,
		conditionThreshold: 90,
	},

	// ── Social ──────────────────────────────────────────────────────────────
	{
		id: 'first_comment',
		name: 'Commenter',
		description: 'Left your first comment on a document',
		emoji: '💬',
		category: 'social',
		bonusPoints: 25,
		conditionType: 'count',
		conditionEvent: GA.COMMENT_CREATED,
		conditionThreshold: 1,
	},
	{
		id: 'ten_comments',
		name: 'Conversationalist',
		description: 'Left 10 comments',
		emoji: '🗣️',
		category: 'social',
		bonusPoints: 100,
		conditionType: 'count',
		conditionEvent: GA.COMMENT_CREATED,
		conditionThreshold: 10,
	},
	{
		id: 'team_helper',
		name: 'Team Helper',
		description: 'Updated 5 documents created by others',
		emoji: '🤝',
		category: 'social',
		bonusPoints: 75,
		conditionType: 'count',
		conditionEvent: GA.DOCUMENT_UPDATED_OTHER,
		conditionThreshold: 5,
	},

	// ── Kaizen ──────────────────────────────────────────────────────────────
	{
		id: 'knowledge_keeper',
		name: 'Knowledge Keeper',
		description: 'Maintained 10 documents (revised docs older than 14 days)',
		emoji: '🔄',
		category: 'kaizen',
		bonusPoints: 100,
		conditionType: 'count',
		conditionEvent: GA.KNOWLEDGE_MAINTAINED,
		conditionThreshold: 10,
	},
	{
		id: 'knowledge_keeper_50',
		name: 'Kaizen Master',
		description: 'Maintained 50 documents',
		emoji: '♻️',
		category: 'kaizen',
		bonusPoints: 300,
		conditionType: 'count',
		conditionEvent: GA.KNOWLEDGE_MAINTAINED,
		conditionThreshold: 50,
	},

	// ── Required Reading ────────────────────────────────────────────────────
	{
		id: 'compliant_reader',
		name: 'Compliant Reader',
		description: 'Completed 5 required documents',
		emoji: '📖',
		category: 'kaizen',
		bonusPoints: 100,
		conditionType: 'count',
		conditionEvent: GA.REQUIRED_DOCUMENT_COMPLETED,
		conditionThreshold: 5,
	},
	{
		id: 'fully_compliant',
		name: 'Fully Compliant',
		description: 'Completed 25 required documents',
		emoji: '🎓',
		category: 'kaizen',
		bonusPoints: 300,
		conditionType: 'count',
		conditionEvent: GA.REQUIRED_DOCUMENT_COMPLETED,
		conditionThreshold: 25,
	},

	// ── Milestones ───────────────────────────────────────────────────────────
	{
		id: 'xp_100',
		name: 'Apprentice',
		description: 'Earned 100 XP',
		emoji: '🌱',
		category: 'milestone',
		bonusPoints: 0,
		conditionType: 'total_points',
		conditionEvent: null,
		conditionThreshold: 100,
	},
	{
		id: 'xp_500',
		name: 'Contributor',
		description: 'Earned 500 XP',
		emoji: '🌿',
		category: 'milestone',
		bonusPoints: 0,
		conditionType: 'total_points',
		conditionEvent: null,
		conditionThreshold: 500,
	},
	{
		id: 'xp_2000',
		name: 'Expert',
		description: 'Earned 2 000 XP',
		emoji: '🌳',
		category: 'milestone',
		bonusPoints: 0,
		conditionType: 'total_points',
		conditionEvent: null,
		conditionThreshold: 2000,
	},
	{
		id: 'xp_10000',
		name: 'Master Scribe',
		description: 'Earned 10 000 XP',
		emoji: '🏆',
		category: 'milestone',
		bonusPoints: 0,
		conditionType: 'total_points',
		conditionEvent: null,
		conditionThreshold: 10000,
	},
];

// ─── Default point rules (seeded to point_rules table) ──────────────────────

import type { pointRules } from '#lib/server/db/schema/index.ts';

export type PointRuleSeed = typeof pointRules.$inferInsert;

export const DEFAULT_POINT_RULES: PointRuleSeed[] = [
	// daily_active fires once per day when the user opens any app page.
	// This is the primary streak driver — 23h cooldown avoids edge cases with
	// the strict 24h window (e.g. editing at 14:00 → cooldown blocks next day 13:55).
	{
		action: GA.DAILY_ACTIVE,
		points: 1,
		cooldownMinutes: 1380,
		maxPerDay: 1,
		description: 'Täglich aktiv (Streak-Treiber)',
	},
	{
		action: GA.DOCUMENT_CREATED,
		points: 20,
		cooldownMinutes: 0,
		maxPerDay: 50,
		description: 'Neues Dokument erstellt',
	},
	{
		action: GA.DOCUMENT_PUBLISHED,
		points: 30,
		cooldownMinutes: 0,
		maxPerDay: 20,
		description: 'Dokument veröffentlicht',
	},
	{
		action: GA.DOCUMENT_UNPUBLISHED,
		points: 5,
		cooldownMinutes: 0,
		maxPerDay: 20,
		description: 'Dokument zurückgezogen',
	},
	{
		action: GA.DOCUMENT_UPDATED,
		points: 5,
		cooldownMinutes: 60,
		maxPerDay: 10,
		description: 'Dokument aktualisiert (1h Cooldown)',
	},
	{
		action: GA.DOCUMENT_ARCHIVED,
		points: 10,
		cooldownMinutes: 0,
		maxPerDay: 20,
		description: 'Dokument archiviert',
	},
	{
		action: GA.DOCUMENT_DUPLICATED,
		points: 15,
		cooldownMinutes: 0,
		maxPerDay: 10,
		description: 'Dokument dupliziert',
	},
	{
		action: GA.DOCUMENT_IMPORTED,
		points: 25,
		cooldownMinutes: 0,
		maxPerDay: 20,
		description: 'Markdown importiert',
	},
	{
		action: GA.DOCUMENT_TAGGED,
		points: 5,
		cooldownMinutes: 0,
		maxPerDay: 30,
		description: 'Dokument getaggt',
	},
	{
		action: GA.DOCUMENT_STARRED,
		points: 2,
		cooldownMinutes: 0,
		maxPerDay: 30,
		description: 'Dokument favorisiert',
	},
	{
		action: GA.COMMENT_CREATED,
		points: 10,
		cooldownMinutes: 5,
		maxPerDay: 20,
		description: 'Kommentar geschrieben',
	},
	{
		action: GA.DOCUMENT_UPDATED_OTHER,
		points: 10,
		cooldownMinutes: 30,
		maxPerDay: 10,
		description: 'Fremdes Dokument aktualisiert',
	},
	{
		action: GA.KNOWLEDGE_MAINTAINED,
		points: 10,
		cooldownMinutes: 0,
		maxPerDay: 10,
		description: 'Wissen gepflegt (Dokument >14 Tage aktualisiert)',
	},
	{
		action: GA.REQUIRED_DOCUMENT_COMPLETED,
		points: 15,
		cooldownMinutes: 0,
		maxPerDay: 50,
		description: 'Pflichtdokument abgearbeitet',
	},
];

// ─── Streak bonus tiers ─────────────────────────────────────────────────────

export interface StreakBonusTier {
	days: number;
	bonusPerEvent: number;
}

/** Sorted descending – first match wins. */
export const STREAK_BONUS_TIERS: StreakBonusTier[] = [
	{ days: 30, bonusPerEvent: 50 },
	{ days: 14, bonusPerEvent: 20 },
	{ days: 7, bonusPerEvent: 10 },
	{ days: 3, bonusPerEvent: 5 },
];
