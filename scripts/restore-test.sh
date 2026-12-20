#!/usr/bin/env bash
# Proves a backup really restores: takes a fresh backup, restores it into a throw-away database
# and compares the number of rows in every table. Run it regularly (e.g. weekly).
#   DATABASE_URL  database to test (required; only read, never changed)
set -euo pipefail
: "${DATABASE_URL:?Set DATABASE_URL first}"
HERE="$(cd "$(dirname "$0")" && pwd)"
TMP="$(mktemp -d)"
SCRATCH="restore_test_$(date +%s)"
ADMIN_URL="${DATABASE_URL%/*}/postgres"
SCRATCH_URL="${DATABASE_URL%/*}/$SCRATCH"
cleanup() { psql "$ADMIN_URL" -qc "DROP DATABASE IF EXISTS \"$SCRATCH\"" >/dev/null 2>&1 || true; rm -rf "$TMP"; }
trap cleanup EXIT
BACKUP_DIR="$TMP" BACKUP_KEEP=1 "$HERE/backup.sh" > "$TMP/log"
FILE="$(ls "$TMP"/returns-fraud-*.dump)"
psql "$ADMIN_URL" -qc "CREATE DATABASE \"$SCRATCH\"" >/dev/null
"$HERE/restore.sh" "$FILE" "$SCRATCH_URL" > /dev/null
count_sql="SELECT table_name || '=' || (xpath('/row/c/text()', query_to_xml('SELECT count(*) AS c FROM \"' || table_name || '\"', false, true, '')))[1]::text FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY 1"
psql "$DATABASE_URL" -Atqc "$count_sql" > "$TMP/a.txt"
psql "$SCRATCH_URL" -Atqc "$count_sql" > "$TMP/b.txt"
if diff -u "$TMP/a.txt" "$TMP/b.txt"; then
  echo "RESTORE TEST PASSED: $(wc -l < "$TMP/a.txt" | tr -d ' ') tables, all row counts match."
else
  echo "RESTORE TEST FAILED: row counts differ (see above)." >&2
  exit 1
fi
