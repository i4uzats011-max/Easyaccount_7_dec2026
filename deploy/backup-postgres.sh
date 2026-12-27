#!/usr/bin/env bash
# Nightly 12:00 AM IST Backup Script:
# Primary DB: VPS Local PostgreSQL (127.0.0.1:5432/myaccount_erp) -> Low Latency
# Remote Backup Target: Neon PostgreSQL (BACKUP_DATABASE_URL in .env.local) + Local Compressed Dump
set -euo pipefail

APP_DIR="/var/www/myaccount-erp-v2"
MODE="${1:-run}"

if [ -f "${APP_DIR}/.env.local" ]; then
  set -a
  # shellcheck disable=SC1091
  source "${APP_DIR}/.env.local"
  set +a
fi

BACKUP_DIR="${VPS_BACKUP_DIR:-/var/backups/myaccount-postgres}"
STORAGE_DIR="${VPS_STORAGE_DIR:-${APP_DIR}/storage/uploads}"
RETENTION_DAYS=30
TS="$(date +%Y%m%d_%H%M%S)"

mkdir -p "${BACKUP_DIR}"
mkdir -p "${STORAGE_DIR}"

if [ -z "${DATABASE_URL:-}" ]; then
  echo "ERROR: DATABASE_URL (Primary VPS Postgres) is missing in ${APP_DIR}/.env.local" >&2
  exit 1
fi

PG_DUMP_BIN="/usr/lib/postgresql/18/bin/pg_dump"
if [ ! -x "${PG_DUMP_BIN}" ]; then
  PG_DUMP_BIN="$(command -v pg_dump)"
fi
PSQL_BIN="/usr/lib/postgresql/18/bin/psql"
if [ ! -x "${PSQL_BIN}" ]; then
  PSQL_BIN="$(command -v psql)"
fi

if [ "${MODE}" = "--check-connection" ]; then
  echo "Checking Primary VPS DB via DATABASE_URL..."
  "${PSQL_BIN}" "${DATABASE_URL}" -Atc "SELECT 'PRIMARY_OK:' || current_database();"
  if [ -n "${BACKUP_DATABASE_URL:-}" ]; then
    BACKUP_DIRECT_URL="${BACKUP_DATABASE_URL/-pooler./.}"
    echo "Checking Neon Sync Target via BACKUP_DATABASE_URL..."
    "${PSQL_BIN}" "${BACKUP_DIRECT_URL}" -Atc "SELECT 'NEON_BACKUP_OK:' || current_database();"
  else
    echo "BACKUP_DATABASE_URL_NOT_SET"
  fi
  echo "STORAGE_DIR=${STORAGE_DIR}"
  echo "BACKUP_DIR=${BACKUP_DIR}"
  exit 0
fi

DUMP_FILE="${BACKUP_DIR}/myaccount_${TS}.dump"
SQL_LATEST="${BACKUP_DIR}/latest_myaccount.sql.gz"

# Strip PG17/18-only GUCs and public schema drop/recreate (Neon keeps pgvector extension anchored in schema public)
FILTER_RX='^SET (transaction_timeout|idle_session_timeout)|^(DROP|CREATE) SCHEMA (IF EXISTS )?public;'

echo "[$(date -Is)] Dumping Primary PostgreSQL -> ${DUMP_FILE}"
"${PG_DUMP_BIN}" "${DATABASE_URL}" --schema=public --no-owner --no-privileges --format=custom --compress=9 --file="${DUMP_FILE}"
"${PG_DUMP_BIN}" "${DATABASE_URL}" --schema=public --no-owner --no-privileges --clean --if-exists | grep -vE "${FILTER_RX}" | gzip > "${SQL_LATEST}"

if [ -n "${BACKUP_DATABASE_URL:-}" ]; then
  # PgBouncer (-pooler) rejects pg_dump session parameters and bulk COPY; use Neon direct endpoint automatically
  BACKUP_DIRECT_URL="${BACKUP_DATABASE_URL/-pooler./.}"
  echo "[$(date -Is)] Replicating snapshot to Remote Neon Backup DB (direct endpoint)..."
  "${PG_DUMP_BIN}" "${DATABASE_URL}" --schema=public --no-owner --no-privileges --clean --if-exists \
    | grep -vE "${FILTER_RX}" \
    | "${PSQL_BIN}" "${BACKUP_DIRECT_URL}" -q -v ON_ERROR_STOP=1 >/dev/null
  echo "[$(date -Is)] Remote Neon Backup sync complete!"
else
  echo "[$(date -Is)] INFO: BACKUP_DATABASE_URL not set; local disk archive saved only."
fi

find "${BACKUP_DIR}" -name "myaccount_*.dump" -type f -mtime +${RETENTION_DAYS} -delete
echo "[$(date -Is)] OK: Backup cycle finished (${DUMP_FILE})."
