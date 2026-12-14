# Orimora Backup & Restore

## Overview

Orimora supports automated backups with two layers:

| Layer        | What                                | How                         | When                      |
| ------------ | ----------------------------------- | --------------------------- | ------------------------- |
| **Database** | Full PostgreSQL dump                | `pg_dump --format=custom`   | Daily (configurable)      |
| **Uploads**  | Attachments/avatars/logos tree      | `uploads-<ts>.tar.gz` (tar) | Daily, same run as the DB |
| **Markdown** | ZIP per collection (human-readable) | Application-level export    | Weekly (Sundays)          |
| **Redis**    | Sessions + queue state              | not backed up (ephemeral)   | n/a — re-created on boot  |

Each run verifies the dump (`pg_restore --list`) before counting it as a success.
If an off-site target is configured (`BACKUP_RCLONE_REMOTE`), the DB dump and
uploads archive are **age-encrypted** and replicated off-host after the run.

> **Restore, encryption keys, off-site recipes, RPO/RTO and the DR drill live in
> [`DISASTER-RECOVERY.md`](./DISASTER-RECOVERY.md).** Set up the encryption key
> under Settings → Admin → Backups before enabling off-site (no plaintext leaves
> the host).

## Configuration

Add the following to your `.env`:

```env
BACKUP_ENABLED=true
BACKUP_PATH=/backups/orimora
BACKUP_RETENTION_DAILY=7
BACKUP_RETENTION_WEEKLY=4
BACKUP_SCHEDULE=0 3 * * *
```

| Variable                  | Description                               | Default                      |
| ------------------------- | ----------------------------------------- | ---------------------------- |
| `BACKUP_ENABLED`          | Enable automated backups                  | `false`                      |
| `BACKUP_PATH`             | Directory for backup files                | `/backups/orimora`           |
| `BACKUP_RETENTION_DAILY`  | Number of daily DB dumps to keep          | `7`                          |
| `BACKUP_RETENTION_WEEKLY` | Number of weekly Markdown exports to keep | `4`                          |
| `BACKUP_SCHEDULE`         | Cron expression (UTC)                     | `0 3 * * *` (daily at 03:00) |

## How It Works

1. A **BullMQ scheduled job** (`backup.scheduled`) runs on the configured cron schedule.
2. **Database backup**: `pg_dump --format=custom`, then **verified** with
   `pg_restore --list` before it counts as a success (a partial/corrupt dump is
   removed and recorded as failed).
3. **Uploads backup**: the `/uploads` tree (attachments/avatars/logos) is archived
   as `uploads-<ts>.tar.gz` in the same run.
4. **Off-site** (if `BACKUP_RCLONE_REMOTE` set): the DB dump + uploads archive are
   age-encrypted and replicated off-host; the result feeds the health check.
5. **Markdown export** (Sundays only): all collections as ZIP (Markdown + frontmatter).
6. **Rotation**: old backups cleaned up per the retention settings.

## Admin UI

Go to **Settings → Admin → Backups** to:

- View backup status and health
- See recent backup history
- Manually trigger a backup

## API Endpoints

| Endpoint                    | Method | Description                            |
| --------------------------- | ------ | -------------------------------------- |
| `/api/admin/backup.trigger` | POST   | Manually trigger a backup (admin only) |
| `/api/admin/backup.status`  | GET    | Check backup health (admin only)       |

## Health Check

The health check reports the **real** state (see DR-5): disabled is a warning
(never green), the DB dump's freshness is judged on its own type, and a
configured off-site target that is failing, stale, or running without encryption
makes the status unhealthy. Visible in the Admin UI and via the status API.

## Restore Procedures

### Full Restore (Disaster Recovery)

**See [`DISASTER-RECOVERY.md`](./DISASTER-RECOVERY.md)** for the full procedure
(off-site pull → age-decrypt with the recovery code → `pg_restore` → uploads tar
extract → boot), the failure scenarios, RPO/RTO, and the drill checklist. Note:
off-site/downloaded artifacts are age-encrypted — you need the recovery code.

### Single Team Restore

Use the Markdown export ZIP and import via **Settings → Collection → Import ZIP**.

### Single Document Restore

Use the built-in **document revision history** (Settings → Document → History) to restore any previous version.

## Coolify-Specific Notes

If running on Coolify:

1. **`BACKUP_PATH` must be a persistent volume** — without a mount, backups and
   the backup status vanish on redeploy (and don't survive host loss). It must be
   **writable by UID 1000** (the container runs non-root as `node`):
    - The shipped `docker-compose.yaml` and `docker-compose.prod.yml` mount a
      **named volume** at the default `/backups/orimora`. The image pre-creates
      that dir owned by `node`, and a fresh named volume inherits that ownership.
      Instances deployed before 0.1.0-beta.33 get the volume on their next deploy.
    - A **bind mount** (host path) ignores image ownership → `chown -R 1000:1000`
      the host directory once, or you'll get `EACCES` and failed backups.
    - A **custom `BACKUP_PATH`** must likewise be a mount writable by UID 1000.
2. `pg_dump`/`pg_restore` (pg18), `age`, and `rclone` are bundled in the image
3. The backup schedule runs inside the application process via BullMQ — no external cron needed
4. For off-site backups, set `BACKUP_RCLONE_REMOTE` (S3-free: SFTP/B2/WebDAV/…) and
   set up the encryption key under Settings → Admin → Backups — see `DISASTER-RECOVERY.md`

## Monitoring

Set up an external health check that calls:

```bash
curl -H "Authorization: Bearer YOUR_SESSION_COOKIE" \
     https://your-instance.com/api/admin/backup.status
```

Alert if `healthOk` is `false` or the endpoint is unreachable.
