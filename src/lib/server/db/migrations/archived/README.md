# Archived Migrations

These SQL files are **historical**. They are NOT in the active Drizzle journal
(`../meta/_journal.json`) and are NOT applied to fresh deployments. They live
here as a permanent record of how the schema evolved before the major
consolidation snapshots.

## Why we have a consolidation pattern

Early in the project (migrations 0010–0020 and again 0027–0030) the schema
churned faster than the migration runner could reasonably manage. Rather than
let frontends and tests run against a 30-step migration tower with overlapping
ALTER COLUMN noise, we collapsed each cluster into a single Drizzle-generated
snapshot and removed the per-step files from the active set:

- **0010–0020 → consolidated into `0022_jazzy_raza.sql`** (in the parent dir)
- **0027–0030 → consolidated into `0031_good_meteorite.sql`** (in the parent dir)

Both consolidation snapshots include every `CREATE TABLE`, `CREATE TYPE`, FK
constraint, and `ALTER TABLE ... ADD COLUMN` from the cluster they replace.
This was verified in the Phase-3 audit (2026-05-14) by direct comparison —
every DDL action in this directory is present in the corresponding active
snapshot.

## When to look in here

You should never need to apply these files. They exist for three reasons:

1. **Forensics**: if Production was ever migrated step-by-step through these
   files (it was), they document what the database was at each step.
2. **Rollback planning**: if you need to revert a snapshot, the original step
   files show what was actually run on existing DBs.
3. **Drift verification**: if a future audit suspects schema drift between
   Production and a fresh DB, the files here let you reconstruct the
   step-by-step path and compare against the snapshot path.

## Mapping

| Archived file                            | Type  | Consolidated into                              |
| ---------------------------------------- | ----- | ---------------------------------------------- |
| `0010_collection_tags.sql`               | TABLE | `0022_jazzy_raza.sql`                          |
| `0011_collection_sort_archive.sql`       | ALTER | `0022_jazzy_raza.sql` (collections)            |
| `0012_document_links.sql`                | TABLE | `0022_jazzy_raza.sql`                          |
| `0013_invitations.sql`                   | TABLE | `0022_jazzy_raza.sql` (+teams.allowed_domains) |
| `0014_user_preferences.sql`              | ALTER | `0022_jazzy_raza.sql` (users)                  |
| `0015_api_keys_webhooks.sql`             | TABLE | `0022_jazzy_raza.sql`                          |
| `0016_notifications.sql`                 | TABLE | `0022_jazzy_raza.sql`                          |
| `0017_team_default_user_preferences.sql` | ALTER | `0022_jazzy_raza.sql` (teams + users)          |
| `0018_invitation_reminder_sent_at.sql`   | ALTER | `0022_jazzy_raza.sql` (invitations)            |
| `0019_document_templates.sql`            | TABLE | `0022_jazzy_raza.sql`                          |
| `0020_tags_color.sql`                    | ALTER | `0022_jazzy_raza.sql` (tags.color)             |
| `0027_api_key_scopes_schema_fixes.sql`   | ALTER | `0031_good_meteorite.sql`                      |
| `0028_user_avatar.sql`                   | ALTER | `0031_good_meteorite.sql`                      |
| `0029_email_change_token.sql`            | ALTER | `0031_good_meteorite.sql`                      |
| `0030_team_llm_configs.sql`              | TABLE | `0031_good_meteorite.sql`                      |

## How to verify after a schema-touching PR

If a PR adds or modifies a table that originated in a consolidation snapshot,
re-run this verification to catch silent drift:

```bash
# 1. Migrate a fresh DB through the active set
yarn db:reset:dev && yarn db:migrate

# 2. Dump the resulting schema
pg_dump --schema-only --no-owner --no-privileges \
  "$DATABASE_URL" > /tmp/fresh-schema.sql

# 3. Compare against a Production dump (or staging)
pg_dump --schema-only --no-owner --no-privileges \
  "$PROD_DATABASE_URL" > /tmp/prod-schema.sql

# 4. Diff
diff -u /tmp/prod-schema.sql /tmp/fresh-schema.sql
```

A clean diff (only `CREATE EXTENSION pg_trgm` ordering and similar harmless
permutations) confirms the consolidation is still valid. Anything else
indicates real drift and must be reconciled before deploy.

## Don't do these things

- **Do not move these files back to the active directory.** They use
  `IF NOT EXISTS` everywhere, but they would still rerun their `ALTER TABLE`
  statements — harmless on existing DBs but pollutes the migration history.
- **Do not edit them.** The journal references content hashes; modifying an
  archived file does nothing for fresh DBs and breaks the historical record.
- **Do not add new files here.** This directory is closed as of 2026-05-14.
  Future consolidations should follow the same pattern but get their own
  README entry.
