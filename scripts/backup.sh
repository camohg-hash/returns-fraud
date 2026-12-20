#!/usr/bin/env bash
# Backs up the PostgreSQL database to a dated file (DATA-01).
#   DATABASE_URL   which database to back up (required)
#   BACKUP_DIR     where to put the files (default ./backups)
#   BACKUP_KEEP    how many backup files to keep (default 14)
# Run it every day from cron, e.g.:  0 2 * * * cd /path/to/app && DATABASE_URL=... ./scripts/backup.sh
# Keep a copy of the folder OFF this server too. The sign-in secrets inside are encrypted with
# DATA_ENCRYPTION_KEY: store that key separately, or a restored copy cannot read them.
set -euo pipefail
: "${DATABASE_URL:?Set DATABASE_URL first}"
DIR="${BACKUP_DIR:-./backups}"
KEEP="${BACKUP_KEEP:-14}"
mkdir -p "$DIR"
FILE="$DIR/returns-fraud-$(date -u +%Y%m%dT%H%M%SZ).dump"
pg_dump --format=custom --no-owner --file="$FILE" "$DATABASE_URL"
# the file must be readable by pg_restore, otherwise the backup is useless
pg_restore --list "$FILE" > /dev/null
chmod 600 "$FILE"
# remove the oldest files beyond BACKUP_KEEP
ls -1t "$DIR"/returns-fraud-*.dump | tail -n +"$((KEEP + 1))" | while read -r old; do rm -f -- "$old"; done
echo "Backup written: $FILE"
