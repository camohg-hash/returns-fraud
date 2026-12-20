#!/usr/bin/env bash
# Restores a backup file into a database (DATA-01).
#   ./scripts/restore.sh <backup-file> <target-database-url>
# The target database is emptied of the backup's tables first. Stop the app before restoring a live database.
set -euo pipefail
FILE="${1:?Usage: restore.sh <backup-file> <target-database-url>}"
TARGET="${2:?Usage: restore.sh <backup-file> <target-database-url>}"
pg_restore --clean --if-exists --no-owner --dbname="$TARGET" "$FILE"
echo "Restored $FILE"
