#!/usr/bin/env bash
# restic-restore.sh — восстановление на новой машине (§23.3 DR, RPO <=24h RTO <=1h, F6 учение).
# Порядок: ставим Node/pnpm/PG, клонируем код, создаём .env и master-key, затем:
#   1) восстанавливаем snapshot (postgres база + evidence/reports/profiles + master.key)
#   2) pg_restore из дампа
#   3) pnpm install && pnpm db:migrate (поверх восстановленной БД — идемпотентно)
#
# Переменные: RESTIC_REPOSITORY, RESTIC_PASSWORD_FILE, RESTIC_SNAPSHOT (необязательно — latest)
#   SEO_ROOT, PGDATABASE, MASTER_KEY_PATH (repo-relative)

set -euo pipefail

: "${RESTIC_REPOSITORY:?RESTIC_REPOSITORY required}"
: "${RESTIC_PASSWORD_FILE:?RESTIC_PASSWORD_FILE required}"
: "${PGDATABASE:?PGDATABASE required}"
SEO_ROOT="${SEO_ROOT:-$PWD}"
RESTIC_ARGS=(-r "$RESTIC_REPOSITORY" --password-file "$RESTIC_PASSWORD_FILE")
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

# Node is already a deployment prerequisite; do not add Python just to select a snapshot.
SNAPSHOT="${RESTIC_SNAPSHOT:-$(restic "${RESTIC_ARGS[@]}" snapshots --tag seo-service --latest 1 --json | node -e '
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => { input += chunk; });
  process.stdin.on("end", () => {
    try {
      const snapshots = JSON.parse(input);
      const id = Array.isArray(snapshots) ? snapshots[0]?.id : undefined;
      if (typeof id !== "string" || !id) process.exitCode = 1;
      else process.stdout.write(id);
    } catch {
      process.exitCode = 1;
    }
  });
')}"
: "${SNAPSHOT:?No seo-service snapshot found}"

echo "==> Restore snapshot $SNAPSHOT -> $SEO_ROOT"
restic "${RESTIC_ARGS[@]}" restore "$SNAPSHOT" --target "$SEO_ROOT"

# backup.sh stores these logical paths, independent of host/temp directories.
DUMP="$SEO_ROOT/postgresql/$PGDATABASE.dump"
MASTER_KEY="$SEO_ROOT/$MASTER_KEY_PATH"
[ -s "$DUMP" ] || { echo "pg_dump postgresql/$PGDATABASE.dump not found in snapshot" >&2; exit 1; }
[ -s "$MASTER_KEY" ] || { echo "Master key $MASTER_KEY_PATH not found in snapshot" >&2; exit 1; }
chmod 600 "$MASTER_KEY"

echo "==> pg_restore: $PGDATABASE"
pg_restore --clean --if-exists --no-owner --dbname="$PGDATABASE" "$DUMP"

echo "==> Применяем новые миграции (если snapshot старше HEAD)"
(cd "$SEO_ROOT" && pnpm install --frozen-lockfile && pnpm db:migrate)

echo "Восстановление завершено. Master key восстановлен в $MASTER_KEY_PATH."
