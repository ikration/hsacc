#!/usr/bin/env bash
# Nightly database backup. Run from a server or your computer with cron, e.g.:
#   0 23 * * *  DATABASE_URL=... BACKUP_DIR=/backups /path/to/scripts/backup.sh
# Keeps 30 days. Copy BACKUP_DIR to separate private storage (Google Drive, S3, etc.).
# Never commit backups to the git repository.
set -euo pipefail
: "${DATABASE_URL:?set DATABASE_URL}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
mkdir -p "$BACKUP_DIR"
FILE="$BACKUP_DIR/hs-$(date +%Y-%m-%d_%H%M).sql.gz"
pg_dump --no-owner --no-privileges "$DATABASE_URL" | gzip > "$FILE"
find "$BACKUP_DIR" -name 'hs-*.sql.gz' -mtime +30 -delete
echo "Backup written: $FILE"
# Restore (into an EMPTY database): gunzip -c FILE | psql "$NEW_DATABASE_URL"
