#!/usr/bin/env bash
# restic-restore.sh — восстановление на новой машине (§23.3 DR, RPO <=24h RTO <=1h, F6 учение).
# Порядок: ставим Node/pnpm/PG, клонируем код, создаём .env и master-key, затем:
#   1) восстанавливаем snapshot (postgres база + evidence/reports/profiles + master.key)
#   2) pg_restore из дампа
#   3) pnpm install && pnpm db:migrate (поверх восстановленной БД — идемпотентно)
#
# Переменные: RESTIC_REPOSITORY, RESTIC_PASSWORD_FILE, RESTIC_SNAPSHOT (необязательно — latest)

set -euo pipefail

: "${RESTIC_REPOSITORY:?RESTIC_REPOSITORY required}"
: "${RESTIC_PASSWORD_FILE:?RESTIC_PASSWORD_FILE required}"
SEO_ROOT="${SEO_ROOT:-$PWD}"
RESTIC_ARGS=(-r "$RESTIC_REPOSITORY" --password-file "$RESTIC_PASSWORD_FILE")

SNAPSHOT="${RESTIC_SNAPSHOT:-$(restic "${RESTIC_ARGS[@]}" snapshots --json | python3 -c 'import sys,json; print(json.load(sys.stdin)[-1]["id"])')}"

echo "==> Restore snapshot $SNAPSHOT -> $SEO_ROOT/data"
restic "${RESTIC_ARGS[@]}" restore "$SNAPSHOT" --target "$SEO_ROOT/data"

# Дамp оказался в data/<path>, файл с расширением .sql — ожидаем в data/
DUMP="$(find "$SEO_ROOT/data" -maxdepth 2 -name 'backup_*.sql' | head -1)"
: "${DUMP:?pg_dump внутри snapshot не найден}"

echo "==> pg_restore: $PGDATABASE"
pg_restore --clean --if-exists --no-owner -d "$PGDATABASE" "$DUMP"

echo "==> Применяем новые миграции (если snapshot старше HEAD)"
(cd "$SEO_ROOT" && pnpm install --frozen-lockfile && pnpm db:migrate)

echo "Восстановление завершено. Вернуть на место master.key: RESTIC-дамп уже вернул его в /data/infra/keys/."
