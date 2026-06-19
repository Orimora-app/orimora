# Datenbank-Konventionen (Drizzle + PostgreSQL)

> Gilt für `src/lib/server/db/**` (Schema, Migrationen, Queries). Übersetzt aus
> `.cursor/rules/database.mdc`. Siehe Root-`CLAUDE.md` für die globalen Regeln.

## Schema-Definition

- Alle Tabellen in `$lib/server/db/schema/`, eine Datei pro Domäne (`documents.ts`,
  `tags.ts`, `gamification.ts`).
- Tabellennamen `snake_case`, Plural (`documents`, `user_tags`); Spalten `snake_case`
  (`created_at`, `team_id`).

```typescript
import { pgTable, uuid, text, timestamp, jsonb } from 'drizzle-orm/pg-core';

export const documents = pgTable('documents', {
	id: uuid('id').primaryKey().defaultRandom(),
	title: text('title').notNull(),
	content: jsonb('content'),
	teamId: uuid('team_id')
		.notNull()
		.references(() => teams.id),
	createdById: uuid('created_by_id')
		.notNull()
		.references(() => users.id),
	createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
	deletedAt: timestamp('deleted_at', { withTimezone: true }),
});
```

## Migrationen

### Generierung

- Schema ändern → `drizzle-kit generate` → SQL in `migrations/` + Journal-Eintrag.
- Generierte SQL manuell prüfen vor Deploy. Nach Apply Migrationen **nie** editieren (neuen
  Generate machen). `drizzle-kit push` nur in Development.

### Eigener Migration-Runner (`run-migrations.mjs`) — NICHT `drizzle-kit migrate`

Wir nutzen **nicht** `drizzle-orm/postgres-js/migrator`. Gründe:

1. **Single-Transaction-Falle:** der Migrator packt ALLE Migrationen in eine Transaktion —
   schlägt Migration 20/30 fehl, werden 1–19 zurückgerollt (DB bleibt leer).
2. **Error-Swallowing:** SQL-Fehler bei Rollbacks werden verschluckt, Exit-Code 1 ohne
   sichtbare Meldung.
3. **Timestamp-Bug:** Vergleich `created_at DESC LIMIT 1` mit `folderMillis` überspringt bei
   nicht-monotonen Journal-Timestamps Migrationen.

Der eigene Runner: jede Migration in **eigener Transaktion**, **hash-basiertes** Tracking
(nicht timestamp), gibt bei Fehler Tag/PG-Code/Detail/Hint/Position aus, bricht beim ersten
Fehler ab.

### Goldene Regel: keine Duplikate

**NIE** handgeschriebene UND drizzle-generierte Migrationen für dieselben Objekte. Erstellt
`drizzle-kit generate` Tabellen/Enums die schon per Hand-SQL existieren → Hand-Migrationen
aus dem Journal entfernen (drizzle generiert kein `IF NOT EXISTS`).

### pg_trgm Extension

`CREATE EXTENSION pg_trgm` braucht Superuser. Migration 0021 ist in
`DO $$ ... EXCEPTION WHEN insufficient_privilege` gewickelt, damit die App auch ohne
Fuzzy-Search startet.

## Writes über Repositories (M-4)

- **Schreibende Zugriffe (`db.insert/update/delete`) auf bewachte Tabellen** (`users`, `teams`,
  `notifications`, `apiKeys`) gehören **ausschließlich** ins jeweilige Repository unter
  `src/lib/server/repositories/`, **nicht** direkt in Service/Route/Job. Blockierendes Gate:
  `lint:repo-boundary`. Regeln + „neue Tabelle bewachen": `src/lib/server/repositories/CLAUDE.md`.

## Queries

- Drizzle Query-Builder für CRUD; Raw `sql\`\``nur für komplexe Queries (tsvector, Window
Functions); Prepared Statements für häufige Queries. **Kein**`SELECT \*`.

## Soft Delete

- `deletedAt` (nullable Timestamp); Default-Queries filtern `WHERE deleted_at IS NULL`;
  permanentes Löschen nur via expliziten Cleanup-Job.

## Indexe

- Foreign Keys immer indexiert; Such-Spalten `tsvector` GIN-Index; zusammengesetzte Indexe
  für häufige WHERE-Kombinationen; Kommentar bei nicht-offensichtlichen Indexen.

## Atomicity — Pflicht, nicht Empfehlung (Audit M-4, M-5)

Nicht-atomare Multi-Writes und select-then-insert-Races waren eine wiederkehrende Bugklasse.

- **Jeder Multi-Table-Write läuft in einer Transaktion** (z. B. Dokument + Event, Content +
  Revision). Kein „erst schreiben, dann das nächste schreiben" ohne `tx` — bei Teilfehler
  bleibt sonst inkonsistenter Zustand (M-4).
- **Upserts nie als select-then-insert.** Das rennt unter Last in 500er / Doppel-Inserts
  (M-5). Stattdessen `INSERT … ON CONFLICT (…) DO UPDATE/NOTHING` (Drizzle
  `.onConflictDoUpdate`/`.onConflictDoNothing`) bzw. das passende Unique-Constraint nutzen.

```typescript
await db.transaction(async (tx) => {
	const doc = await tx.insert(documents).values(data).returning();
	await tx.insert(events).values({ type: 'documents.create', modelId: doc.id });
});
```
