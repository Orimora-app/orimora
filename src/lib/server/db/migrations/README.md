# SQL Migrations

Drizzle-generated SQL migration files for Orimora. Applied in `idx` order
from `meta/_journal.json` by the custom runner in `run-migrations.mjs`.

See **`docs/src/content/docs/reference/migrations.md`** for the full workflow
(`yarn db:generate`, `yarn db:migrate`, drift handling, hand-written
migrations, hash-based tracking).

## Source-of-truth files

- `meta/_journal.json` — ordered list of migrations to apply on fresh DBs.
  Manipulated by `drizzle-kit generate` and committed to git.
- `meta/<idx>_snapshot.json` — Drizzle's internal schema snapshot per
  migration. Used by the next `db:generate` to compute the diff.
- `<NNNN>_<tag>.sql` — the actual DDL applied per migration step.

## Tag prefixes

Every active migration is named `<NNNN>_<descriptor>.sql` where `<NNNN>` is
a four-digit prefix that _should_ be unique across the active set. Exactly
one collision exists today and is documented:

- **`0025_early_carlie_cooper.sql` (idx 14)** vs.
  **`0025_wandering_blade.sql` (idx 25)**

Drizzle's runner uses `idx`, not the filename, so the application order is
deterministic. The collision is purely a confusion vector for human
inspection. It exists because a parallel branch generated a second `0025_*`
migration before the first one was merged, and renumbering after the fact
would either break content-hash matching on already-deployed DBs or require
a coordinated rewrite of `_journal.json`. We chose to live with the
collision and document it; future renumbers should plan for cross-DB sync.

CI guards against new collisions and other journal drift with
`scripts/check-migration-journal.mjs`. It runs on every commit via the
`yarn lint` gate. See the script header for the full list of checks.

## Archived directory

`archived/` contains migration files that were superseded by consolidation
snapshots and are no longer in the active journal. **They are not applied
to fresh DBs.** See `archived/README.md` for the full mapping and the
verification procedure for catching silent drift.

## Snapshot drift

Drizzle stores one `meta/<NNNN>_snapshot.json` per migration. The next
`db:generate` diffs the current TypeScript schema against the LAST snapshot
to compute the SQL for the next migration. The snapshot files are part of
Drizzle's developer-experience layer — they are NOT consulted by the
runtime migration runner (`run-migrations.mjs` works purely from the SQL
files and content hashes).

**Current state (2026-05):** snapshots are missing for several migrations
(`0021_pg_trgm` and `0037_*` through `0047_*`, see CI lint output). Cause:
those migrations were hand-written instead of going through
`drizzle-kit generate`, so no snapshot was produced. Consequence:
the next `yarn db:generate` would treat ALL accumulated changes since the
last snapshot (`0036_brainy_yellowjacket`) as one giant pending diff and
emit a single oversized migration. Workaround: keep hand-writing migrations
for now, OR regenerate the missing snapshots via `drizzle-kit introspect`
against a fully-migrated DB before running `db:generate`.

The lint guard `scripts/check-migration-journal.mjs` warns about the gap
on every commit so it cannot silently widen.

## Idempotency — non-negotiable

**Every new migration MUST be idempotent.** A migration that is stamped in
`__drizzle_migrations` but cannot be safely re-run is an F-12-014 footgun:
once an environment ends up with the hash present but the DDL missing
(reset that preserved the `drizzle` schema, partial rollback, branch
switch on a stale DB), the column or table is gone for good and the
runner cannot recover it.

Concrete rules:

- `ALTER TABLE … ADD COLUMN x …` → always `ADD COLUMN IF NOT EXISTS x …`.
- `CREATE TABLE x …` → always `CREATE TABLE IF NOT EXISTS x …`.
- `CREATE INDEX i …` → always `CREATE INDEX IF NOT EXISTS i …`.
- `ADD CONSTRAINT c …` (CHECK / FK / UNIQUE) → wrap in a `DO $$ BEGIN …
EXCEPTION WHEN duplicate_object THEN NULL; END $$;` block, or check
  `pg_constraint` first.
- Data backfills (`UPDATE …`) → add a `WHERE` clause that matches zero
  rows on a re-run (e.g. `WHERE old_flag = true AND new_flag = false`).

Migrations 0040 onwards follow this convention; 0037–0039 do not (legacy
debt). The repair migration `0058_repair_legacy_drift` re-issues every
DDL from those three under `IF NOT EXISTS`, so a future drift in 0037–
0039 can be drained by `yarn db:repair` instead of hand-editing
`__drizzle_migrations`.

## Drift detection at apply time

`run-migrations.mjs` runs three drift-detection passes around the apply
loop (F-12-014):

1. **Pre-check (table level)** — if `__drizzle_migrations` claims every
   journal entry is already applied but tables the schema declares are
   missing from `public`, abort with exit 1 and a recovery checklist.
   Catches the common "schema dropped, journal preserved" footgun
   (manual `DROP SCHEMA public CASCADE` that left the `drizzle`
   namespace intact).

2. **Post-check (table level)** — after a successful apply, every table
   the TypeScript schema declares via `pgTable(...)` must physically
   exist in `public`. Catches schema-vs-migration drift (e.g. a dropped
   table that no one removed from the schema).

3. **Post-check (column level)** — a curated allow-list in
   `scripts/lib/expected-tables.mjs:getCriticalColumns()` covers every
   column from a historically non-idempotent migration plus a few
   anchor columns. Catches the sub-case where a table exists but a
   column its migration was supposed to ADD never landed. Recovery:
   `yarn db:repair` re-applies `0058_repair_legacy_drift` even when
   already stamped (safe because the file is fully idempotent).

All checks share the `pgTable` introspector in
`scripts/lib/expected-tables.mjs`, also unit-tested via Vitest.

### Adding a new column to the critical list

When a new non-idempotent ALTER ships (try not to, see "Idempotency"
above) OR when an existing column has been observed to drift in practice:

1. Add the `ADD COLUMN IF NOT EXISTS …` line to
   `src/lib/server/db/migrations/0058_repair_legacy_drift.sql`.
2. Add the `{ table, column }` pair to `getCriticalColumns()` in
   `scripts/lib/expected-tables.mjs`.
3. Run `yarn db:repair` locally to confirm the repair drains the gap.

## Quick reference

| Action                   | Command                                       |
| ------------------------ | --------------------------------------------- |
| Generate from schema     | `yarn db:generate`                            |
| Apply pending            | `yarn db:migrate`                             |
| Repair stamped-but-drift | `yarn db:repair`                              |
| Reset dev DB             | `yarn db:reset:dev` (DESTRUCTIVE)             |
| Stamp existing DB        | `yarn db:stamp-migrations`                    |
| Verify journal sanity    | `node scripts/check-migration-journal.mjs`    |
| Push schema (no migrate) | `yarn db:push` (dev only — DON'T use in prod) |
