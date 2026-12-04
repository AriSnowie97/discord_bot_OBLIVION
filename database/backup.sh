#!/usr/bin/env bash
# ============================================================================
# OBLIVION Bot — Daily PostgreSQL Backup Script
# Usage:
#   chmod +x database/backup.sh
#   # Add to crontab (daily at 04:00):
#   # 0 4 * * * /path/to/oblivion-bot/database/backup.sh >> /var/log/oblivion-backup.log 2>&1
# ============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${ENV_FILE:-$SCRIPT_DIR/../bot/.env}"

if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

PGHOST="${PGHOST:-127.0.0.1}"
PGPORT="${PGPORT:-5432}"
PGDATABASE="${PGDATABASE:-oblivion_bot}"
PGUSER="${PGUSER:-oblivion_bot}"
BACKUP_DIR="${BACKUP_DIR:-$SCRIPT_DIR/backups}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"

mkdir -p "$BACKUP_DIR"

TIMESTAMP="$(date +%Y-%m-%d_%H-%M-%S)"
BACKUP_FILE="$BACKUP_DIR/${PGDATABASE}_${TIMESTAMP}.sql.gz"

echo "[$(date -Iseconds)] Starting backup of database '${PGDATABASE}' to '${BACKUP_FILE}'..."

if [[ -n "${DATABASE_URL:-}" ]]; then
  pg_dump "$DATABASE_URL" --no-owner --no-acl | gzip -9 > "$BACKUP_FILE"
else
  export PGHOST PGPORT PGDATABASE PGUSER PGPASSWORD
  pg_dump --no-owner --no-acl | gzip -9 > "$BACKUP_FILE"
fi

echo "[$(date -Iseconds)] Backup completed ($(du -h "$BACKUP_FILE" | cut -f1))."

# Remove backups older than RETENTION_DAYS
find "$BACKUP_DIR" -type f -name "${PGDATABASE}_*.sql.gz" -mtime +"$RETENTION_DAYS" -delete
echo "[$(date -Iseconds)] Retention cleanup complete (kept last ${RETENTION_DAYS} days)."
