#!/bin/sh
set -e

# ── Database migrations ────────────────────────────────────────────
# Fail-CLOSED: if the migration runner exits non-zero we DO NOT start
# the server. A crashing migration step leaves the schema in an
# unknown state, and serving requests against an inconsistent schema
# can corrupt data or expose stale columns. The container will be
# restarted by the orchestrator (Coolify / Compose / k8s), which is
# the correct loop until either the DB recovers or an operator
# inspects the logs.
echo "Running database migrations..."
if node run-migrations.mjs; then
	echo "Migrations OK."
else
	exit_code=$?
	echo "FATAL: Migrations exited with code $exit_code — refusing to start server" >&2
	exit "$exit_code"
fi

# ── Start application ──────────────────────────────────────────────
echo "Starting Orimora..."
exec node server.js
