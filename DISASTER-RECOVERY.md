# Disaster Recovery Runbook

Operational runbook for restoring Orimora. Companion to `BACKUP.md` (what is
backed up + scheduling) and the requirements in
`audit/2026-05-29-disaster-recovery-requirements.md`.

## Targets

| Metric                          | Target | Notes                                                        |
| ------------------------------- | ------ | ------------------------------------------------------------ |
| **RPO** (max acceptable loss)   | 24 h   | Daily backup at 03:00 UTC (`BACKUP_SCHEDULE`).               |
| **RTO** (max acceptable outage) | 4 h    | Manual restore + boot; achievable with this runbook in hand. |

## What you need to restore

1. The latest **DB dump** (`orimora-db-<ts>.dump`, pg_dump custom format).
2. The latest **uploads archive** (`uploads-<ts>.tar.gz`).
3. The **recovery code** (age private key, `AGE-SECRET-KEY-…`) — shown once at
   setup under Settings → Admin → Backups. Off-site copies and the download
   button are **encrypted** to the matching public key; without the private key
   they cannot be decrypted. Store it in a password manager **and** one offline
   place. **We cannot recover it for you.**

Off-site artifacts are named `*.age` (encrypted). Local on-host copies under
`BACKUP_PATH` are plaintext (the host already holds the live DB) — if you still
have the host volume, skip the decrypt step.

## Recovery procedure (DB + uploads)

PostgreSQL client must match the server **major version (18)** — the image ships
`postgresql18-client`. `age` and `rclone` are bundled in the image too.

```bash
# 0. Stop the app so nothing writes during the restore.
docker compose stop app

# 1. Fetch the latest off-site artifacts (example: an rclone remote named "offsite").
rclone copy offsite:orimora ./restore --include '*.age'

# 2. Decrypt with the recovery code (age private key).
printf '%s\n' "$AGE_SECRET_KEY" > /tmp/orimora-recovery.key
age -d -i /tmp/orimora-recovery.key -o ./restore/db.dump        ./restore/orimora-db-<ts>.dump.age
age -d -i /tmp/orimora-recovery.key -o ./restore/uploads.tar.gz ./restore/uploads-<ts>.tar.gz.age
shred -u /tmp/orimora-recovery.key   # don't leave the key on disk

# 3. Restore the database (into a clean DB).
#    Either drop+recreate the existing DB, or restore into a fresh one and repoint DATABASE_URL.
pg_restore --clean --if-exists --no-owner --no-privileges \
  --dbname="$DATABASE_URL" ./restore/db.dump

# 4. Restore uploads (unpacks back to ./uploads/...).
tar -xzf ./restore/uploads.tar.gz -C /app          # adjust target to your uploads parent

# 5. Start the app. The entrypoint runs migrations fail-closed before serving.
docker compose up -d app
```

Verify after boot: login works, a document with an attachment renders its image
(blob resolved), and Settings → Admin → Backups health is green.

> **Local plaintext shortcut:** if the host volume survives, the artifacts under
> `BACKUP_PATH` are already plaintext — skip steps 1–2 and `pg_restore` /
> `tar -xzf` them directly.

## Scenarios

| Scenario                       | What happened                         | Action                                                                                   |
| ------------------------------ | ------------------------------------- | ---------------------------------------------------------------------------------------- |
| **(a) Volume / host loss**     | The server or its disk is gone.       | Provision a new host, install the image, pull off-site `*.age`, run the full procedure.  |
| **(b) Corrupt DB**             | DB unreadable but host intact.        | Use the **local plaintext** dump (skip decrypt); `pg_restore --clean` into the same DB.  |
| **(c) Bad migration**          | A migration broke the schema/data.    | Restore the most recent pre-incident dump, then redeploy the fixed build.                |
| **(d) Ransomware / full loss** | Host compromised, local backups gone. | Restore from the **off-site** copy only. This is why off-site + encryption are required. |

## Redis (sessions / queues)

Not part of DR. Sessions are ephemeral (users re-login); the BullMQ backup
scheduler re-registers on boot via `upsertJobScheduler`. No Redis restore needed.

## Off-site targets (S3-free) — rclone recipes

Off-site uses an `rclone` remote (`BACKUP_RCLONE_REMOTE`). rclone reads its config
from `rclone.conf` or `RCLONE_CONFIG_*` env. Prefer key/password backends (no OAuth
on a headless server). Set up once with `rclone config`, then set the remote path.

```ini
# SFTP to a second machine (most universal — anyone with a second Linux box)
[offsite]
type = sftp
host = backup.example.com
user = orimora
key_file = /home/orimora/.ssh/id_ed25519
# → BACKUP_RCLONE_REMOTE=offsite:orimora-backups

# Backblaze B2 (cheap object storage, S3-free, key-based)
[offsite]
type = b2
account = <keyId>
key = <applicationKey>
# → BACKUP_RCLONE_REMOTE=offsite:my-orimora-bucket

# WebDAV (Nextcloud / generic)
[offsite]
type = webdav
url = https://cloud.example.com/remote.php/dav/files/orimora/
vendor = nextcloud
user = orimora
pass = <obscured — set via `rclone obscure`>
# → BACKUP_RCLONE_REMOTE=offsite:orimora-backups
```

**Safest pattern — pull from a backup host:** instead of the app pushing, have a
separate, hardened backup host `rclone`/`rsync`-**pull** the off-site bucket on its
own schedule. The app host then holds no credentials to the backup store, so a
compromise of the app cannot reach or delete the backups. With this pattern the
app's health check covers only local validity; off-site freshness is monitored on
the backup host.

## Drill

Run a full restore drill at least **monthly** (D-5) and after any change to the
backup pipeline. CI runs the round-trip restore (DR-1) and the encrypt→off-site
round-trip on every push; the monthly drill exercises the real, end-to-end manual
procedure above against a throwaway environment.

**Checklist:** off-site artifacts present and recent → decrypt with the recovery
code → `pg_restore` into a throwaway DB → table count matches source → a known
document + its attachment resolve → record the wall-clock time (must be ≤ RTO).

**Last drill:** 2026-05-29 — full local chain (pg_dump → age encrypt → rclone to
off-site → decrypt with recovery code → CREATE DATABASE + pg_restore → uploads
tar extract). Result: 51/51 public tables restored, uploads blob byte-identical,
**~2 s** at dev scale. A production-scale drill on representative data volume is
still required before go-live to validate the 4 h RTO.

### Production-scale drill (A3-M-34 — validates the 4 h RTO)

The dev-scale drill proves the chain is **correct**; it does not prove it is
**fast enough** at production data volume. Run this once before go-live and after
any 10×-class growth in data size, on a throwaway host sized like production:

1. **Pick a representative artifact.** Use the latest real off-site `*.age` DB
   dump + uploads archive (or a synthetic dataset of comparable size — note the
   row counts + uploads bytes you used).
2. **Time each phase** with `date +%s` (or `time`) around it, on a cold host:
   fetch (`rclone copy`) → decrypt (`age -d`) → `pg_restore` into a fresh DB →
   uploads `tar -xzf` → app boot (entrypoint migrations + first healthy
   `/api/health`).
3. **Verify integrity:** `public` table count matches source; a known document +
   its attachment resolve in the booted app.
4. **Record the result** in the table below. If total wall-clock > 4 h, either
   raise the RTO target or shrink it (parallel `pg_restore -j`, faster off-site
   egress, smaller retention) and re-drill.

| Date       | Data size (DB rows / uploads) | Fetch | Decrypt | pg_restore | Uploads | Boot | **Total** | ≤ RTO? | Notes                |
| ---------- | ----------------------------- | ----- | ------- | ---------- | ------- | ---- | --------- | ------ | -------------------- |
| 2026-05-29 | dev (~51 tables, tiny)        | n/a   | <1 s    | ~1 s       | <1 s    | n/a  | **~2 s**  | ✅     | correctness only     |
| _TBD_      | _production-representative_   |       |         |            |         |      |           |        | _fill in at go-live_ |
