#!/usr/bin/env bash
# restic-backup.sh — шифрованный бэкап (§23.3).
# Источники: pg_dump + evidence/reports/profiles + master-key.
# Расписание: cron (linux) / Task Scheduler (win) / systemd timer.
# Успех → POST /api/internal/alerts (webhook) через утилиту healthcheck.
#
# Переменные окружения (в /etc/restic.env, chmod 600):
#   RESTIC_REPOSITORY, RESTIC_PASSWORD, RESTIC_PASSWORD_FILE
#   PGHOST, PGPORT, PGUSER, PGDATABASE
#   SEO_ROOT, BACKUP_DIR, ALERT_URL, ALERT_SECRET

set -euo pipefail

: "${RESTIC_REPOSITORY:?RESTIC_REPOSITORY required}"
: "${RESTIC_PASSWORD_FILE:?RESTIC_PASSWORD_FILE required}"
: "${PGDATABASE:?PGDATABASE required}"
SEO_ROOT="${SEO_ROOT:-$PWD}"
BACKUP_DIR="${BACKUP_DIR:-$SEO_ROOT/data/backups}"
ALERT_URL="${ALERT_URL:-}"
ALERT_SECRET="${ALERT_SECRET:-}"

TMP_DUMP="$(mktemp --suffix=.sql)"
notify() { # kind severity message
  [ -n "$ALERT_URL" ] && [ -n "$ALERT_SECRET" ] && curl -fsS -X POST "$ALERT_URL" \
    -H "Content-Type: application/json" -H "X-Internal-Secret: $ALERT_SECRET" \
    -d "{\"kind\":\"$1\",\"severity\":\"$2\",\"message\":\"$3\"}" >/dev/null 2>&1 || true
}

trap notify_error EXIT
notify_error() {
  local rc=$?
  [ $rc -eq 0 ] && return 0
  notify "backup_failed" "critical" "restic-backup.sh завершился с кодом $rc"
  exit $rc
}

echo "==> pg_dump: $PGDATABASE"
pg_dump --format=custom --no-owner --file="$TMP_DUMP" "$PGDATABASE"

RESTIC_PASSWORD_FILE="$RESTIC_PASSWORD_FILE" restic backup \
  "$TMP_DUMP" \
  "$SEO_ROOT/data/evidence" \
  "$SEO_ROOT/data/reports" \
  "$SEO_ROOT/data/profiles" \
  "$SEO_ROOT/infra/keys/master.key"

rm -f "$TMP_DUMP"

echo "==> forget + prune (retention: 7 daily / 4 weekly / 12 monthly)"
RESTIC_PASSWORD_FILE="$RESTIC_PASSWORD_FILE" restic forget \
  --keep-daily 7 --keep-weekly 4 --keep-monthly 12 --prune

echo "==> verify"
RESTIC_PASSWORD_FILE="$RESTIC_PASSWORD_FILE" restic check

notify "backup_failed" "info" "restic-backup.sh успешен"
trap - EXIT
