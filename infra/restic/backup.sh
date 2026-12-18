#!/usr/bin/env bash
# restic-backup.sh — шифрованный бэкап (§23.3).
# Источники: pg_dump + evidence/reports/profiles + master-key.
# Расписание: cron (linux) / Task Scheduler (win) / systemd timer.
# Успех → POST /api/internal/alerts (webhook) через утилиту healthcheck.
#
# Переменные окружения (в /etc/restic.env, chmod 600):
#   RESTIC_REPOSITORY, RESTIC_PASSWORD, RESTIC_PASSWORD_FILE
#   PGHOST, PGPORT, PGUSER, PGDATABASE
#   SEO_ROOT, MASTER_KEY_PATH (repo-relative), ALERT_URL, ALERT_SECRET

set -euo pipefail

: "${RESTIC_REPOSITORY:?RESTIC_REPOSITORY required}"
: "${RESTIC_PASSWORD_FILE:?RESTIC_PASSWORD_FILE required}"
: "${PGDATABASE:?PGDATABASE required}"
SEO_ROOT="${SEO_ROOT:-$PWD}"
ALERT_URL="${ALERT_URL:-}"
ALERT_SECRET="${ALERT_SECRET:-}"

# Keep the master key at the same repository-relative path during restore.
MASTER_KEY_PATH="${MASTER_KEY_PATH:-infra/keys/master.key}"
if [[ "$MASTER_KEY_PATH" == "$SEO_ROOT/"* ]]; then
  MASTER_KEY_PATH="${MASTER_KEY_PATH#"$SEO_ROOT/"}"
fi
case "$MASTER_KEY_PATH" in
  ""|/*|..|../*|*/../*|*/..)
    echo "MASTER_KEY_PATH must stay inside SEO_ROOT" >&2
    exit 1
    ;;
esac
[ -s "$SEO_ROOT/$MASTER_KEY_PATH" ] || { echo "Master key is missing or empty" >&2; exit 1; }
TMP_DUMP=""

notify() { # kind severity message
  [ -n "$ALERT_URL" ] && [ -n "$ALERT_SECRET" ] && curl -fsS -X POST "$ALERT_URL" \
    -H "Content-Type: application/json" -H "X-Internal-Secret: $ALERT_SECRET" \
    -d "{\"kind\":\"$1\",\"severity\":\"$2\",\"message\":\"$3\"}" >/dev/null 2>&1 || true
}

on_exit() {
  local rc=$?
  trap - EXIT
  if [ -n "$TMP_DUMP" ]; then rm -f "$TMP_DUMP" || true; fi
  if [ "$rc" -ne 0 ]; then
    notify "backup_failed" "critical" "restic-backup.sh завершился с кодом $rc"
  fi
  exit "$rc"
}
trap on_exit EXIT

echo "==> pg_dump: $PGDATABASE"
# Stage first so a failed pg_dump cannot create an empty restic snapshot. The
# stdin filename, not the temporary host path, defines the restore layout.
TMP_DUMP="$(mktemp --suffix=.dump)"
pg_dump --format=custom --no-owner --file="$TMP_DUMP" --dbname="$PGDATABASE"

(
  cd "$SEO_ROOT"
  RESTIC_PASSWORD_FILE="$RESTIC_PASSWORD_FILE" restic backup \
    --tag seo-service --stdin --stdin-filename "postgresql/$PGDATABASE.dump" \
    data/evidence data/reports data/profiles "$MASTER_KEY_PATH" < "$TMP_DUMP"
)
rm -f "$TMP_DUMP"
TMP_DUMP=""

echo "==> forget + prune (retention: 7 daily / 4 weekly / 12 monthly)"
RESTIC_PASSWORD_FILE="$RESTIC_PASSWORD_FILE" restic forget \
  --tag seo-service --keep-daily 7 --keep-weekly 4 --keep-monthly 12 --prune

echo "==> verify"
RESTIC_PASSWORD_FILE="$RESTIC_PASSWORD_FILE" restic check

notify "backup_succeeded" "info" "restic-backup.sh успешен"
trap - EXIT
