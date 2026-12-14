# Alpine is pinned to a release, not the floating `node:24-alpine`: the production
# stage installs a PostgreSQL client of one major, and Alpine drops old majors from
# one release to the next (3.25 no longer has 16). A floating tag turned that into
# a build failure on the day the tag moved. Raise the release together with the
# PostgreSQL client below; both stages must use the same one (native modules from
# `prod-deps` run in `production`).
FROM node:24-alpine3.25 AS base
RUN corepack enable && corepack prepare yarn@1.22.22 --activate
WORKDIR /app

# ── Dependencies ──────────────────────────────────────────────────
FROM base AS deps
ENV NODE_ENV=development
COPY package.json yarn.lock ./
COPY project.inlang ./project.inlang/
RUN yarn install --frozen-lockfile

# ── Build ─────────────────────────────────────────────────────────
FROM deps AS build
# NODE_ENV stays `development` for the stage so any tooling that inspects it
# still sees the full devDependency tree inherited from `deps`.
ENV NODE_ENV=development
COPY . .
RUN npx @inlang/paraglide-js compile --project ./project.inlang --outdir ./src/lib/paraglide
# …but the bundle itself MUST be built as production. `esm-env` derives its
# `DEV` export from NODE_ENV, and SvelteKit/Svelte gate their dev-only runtime
# paths on it. Building with NODE_ENV=development shipped those paths to real
# users: the client bundle carried SvelteKit's dev warnings (including the
# `history.pushState` monkey-patch, whose console warning surfaced after the
# 2.60→2.70 bump changed its suppression logic) and ~208 KB of extra JS.
# No `yarn install` runs in this stage, so overriding it here cannot strip
# devDependencies — it only affects what Vite compiles into the output.
RUN NODE_ENV=production ./node_modules/.bin/vite build

# ── Runtime dependencies ──────────────────────────────────────────
# The runtime image gets `dependencies` only. Copying the build stage's
# node_modules shipped every devDependency (compilers, linters, Playwright,
# TypeScript): roughly 800 MB the server never loads.
FROM base AS prod-deps
ENV NODE_ENV=production
COPY package.json yarn.lock ./
RUN yarn install --frozen-lockfile --production --ignore-scripts \
	&& yarn cache clean

# ── Production ────────────────────────────────────────────────────
FROM node:24-alpine3.25 AS production
# DR-0: postgresql18-client ships pg_dump/pg_restore — without them the backup
# service (`runDatabaseBackup` shells out to pg_dump) fails with ENOENT in the
# shipped image. Pinned to major 18 to match the PostgreSQL 18 server: pg_dump
# refuses to dump a server newer than itself, and pg_restore must be ≥ the
# dump's version. Bump this in lockstep with any server major upgrade.
# DR-4/DR-8: `rclone` replicates verified backups off-site (S3-free: SFTP/B2/
# WebDAV/…) and `age` encrypts everything that leaves the host (off-site +
# download) to the operator's public key.
# `apk upgrade` pulls security fixes (busybox, openssl, …) that Alpine ships
# before the node base image is rebuilt; the release Trivy gate fails otherwise.
RUN apk upgrade --no-cache && apk add --no-cache tini curl git postgresql18-client age rclone

# node:*-alpine ships npm, which vendors its own (older) undici — Trivy flags it
# for CVE-2026-12151 (HIGH, DoS) even though it's the base image's npm, not an app
# dependency (the app's undici is 8.5.0 / 7.28.0, both fixed). The runtime never
# uses npm/npx (it runs the prebuilt server via `node`), so remove npm to drop the
# bundled-undici CVE and shrink the runtime attack surface.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

WORKDIR /app

# Use the unprivileged `node` user (UID/GID 1000) shipped with node:*-alpine.
# Hardening per audit F-11-001: avoid running as root in production.
# COPYs use --chown so files are owned by the runtime user without an extra
# `chown -R` layer (which would double image size for `node_modules`).

COPY --from=build --chown=node:node /app/build ./build
COPY --from=build --chown=node:node /app/package.json ./
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/server.js ./

COPY --chown=node:node run-migrations.mjs ./
# Operator sign-in link for an instance whose mail does not work:
#   docker exec -it <container> node scripts/login-link.mjs <email>
COPY --chown=node:node scripts/login-link.mjs ./scripts/
# Operator reset of a lost second factor (TOTP and backup codes):
#   docker exec -it <container> node scripts/reset-mfa.mjs <email>
COPY --chown=node:node scripts/reset-mfa.mjs ./scripts/
# After a domain change: mark passkeys of the previous hostname as not usable here:
#   docker exec -it <container> node scripts/passkeys-mark-foreign.mjs --rp-id <old-host>
COPY --chown=node:node scripts/passkeys-mark-foreign.mjs ./scripts/
COPY --chown=node:node scripts/drizzle-stamp-up-to-date.mjs ./scripts/
# Read-only report of documents whose Yjs state and `documents.content` disagree:
#   docker exec -i <container> node scripts/collab-divergence-report.mjs
COPY --chown=node:node scripts/collab-divergence-report.mjs ./scripts/
# `run-migrations.mjs` imports `./scripts/lib/expected-tables.mjs` at startup
# for the drift-detection pre/post checks. Without this directory the
# container boots but the migration runner crashes with ERR_MODULE_NOT_FOUND
# and the entrypoint silently falls through to starting the server unmigrated.
COPY --chown=node:node scripts/lib ./scripts/lib/
COPY --chown=node:node src/lib/server/db/migrations ./src/lib/server/db/migrations/
# `expected-tables.mjs` parses the Drizzle pgTable() declarations directly
# from the TS sources at runtime to derive the expected-table-set for
# drift detection. The files are tiny (~140KB total) and ship-as-source is
# intentional — we deliberately avoid shipping a precomputed JSON because
# that file would be a separate source of truth that can silently drift
# from the schema it claims to describe.
COPY --chown=node:node src/lib/server/db/schema ./src/lib/server/db/schema/

COPY --chown=node:node docker-entrypoint.sh ./
RUN chmod +x docker-entrypoint.sh

# Pre-create writable upload directories so the runtime user does not need
# to create `/app/uploads` lazily on a read-only-by-default filesystem.
RUN mkdir -p /app/uploads/attachments /app/uploads/avatars /app/uploads/logos \
	&& chown -R node:node /app/uploads

# Pre-create the default backup directory owned by `node`. The container runs
# non-root (USER node, F-11-001), so it cannot chown a root-owned volume at
# runtime. By shipping this dir in the image, a Docker NAMED VOLUME mounted here
# inherits its node ownership (Docker seeds a fresh named volume from the image
# dir's content + ownership) — so the default BACKUP_PATH "just works". A BIND
# mount ignores this; bind-mounted host dirs must be chowned to UID 1000 by the
# operator. A custom BACKUP_PATH must likewise be writable by UID 1000.
RUN mkdir -p /backups/orimora && chown -R node:node /backups

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

# E1.7: readiness probe — DB + Redis must be reachable (503 otherwise). Use
# /api/live for a pure liveness check that ignores dependencies.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD curl -f http://localhost:3000/api/ready || exit 1

USER node

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["./docker-entrypoint.sh"]
