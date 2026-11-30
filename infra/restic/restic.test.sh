#!/usr/bin/env bash
# Focused regression tests for the production restic backup/restore contract.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TEST_ROOT="$(mktemp -d)"
trap 'rm -rf "$TEST_ROOT"' EXIT
MOCK_BIN="$TEST_ROOT/bin"
mkdir -p "$MOCK_BIN"

cat > "$MOCK_BIN/pg_dump" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
printf 'pg_dump' >> "$MOCK_LOG/commands"
printf ' %q' "$@" >> "$MOCK_LOG/commands"
printf '\n' >> "$MOCK_LOG/commands"
[ "${MOCK_FAIL_PG_DUMP:-0}" != 1 ] || exit 41
output=""
for argument in "$@"; do
  case "$argument" in
    --file=*) output="${argument#--file=}" ;;
  esac
done
if [ -n "$output" ]; then
  printf 'DUMP:%s\n' "$PGDATABASE" > "$output"
else
  printf 'DUMP:%s\n' "$PGDATABASE"
fi
MOCK

cat > "$MOCK_BIN/restic" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
while [ "$#" -gt 0 ] && [[ "$1" == -* ]]; do
  case "$1" in
    -r|--repo|--password-file) shift 2 ;;
    *) shift ;;
  esac
done
command_name="$1"
shift
printf 'restic %s' "$command_name" >> "$MOCK_LOG/commands"
printf ' %q' "$@" >> "$MOCK_LOG/commands"
printf '\n' >> "$MOCK_LOG/commands"
[ "${MOCK_FAIL_RESTIC:-}" != "$command_name" ] || exit 42
case "$command_name" in
  snapshots)
    printf '[{"id":"snapshot-latest","time":"%s"}]\n' "${MOCK_SNAPSHOT_TIME:-2026-11-29T10:00:00Z}"
    ;;
  backup)
    cat > "$MOCK_LOG/stdin.dump"
    ;;
  restore)
    target=""
    while [ "$#" -gt 0 ]; do
      if [ "$1" = "--target" ]; then
        target="$2"
        shift 2
      else
        shift
      fi
    done
    [ -n "$target" ] || exit 43
    if [ "${MOCK_RESTORE_OMIT:-}" != dump ]; then
      mkdir -p "$target/postgresql"
      printf 'DUMP:%s\n' "$PGDATABASE" > "$target/postgresql/$PGDATABASE.dump"
    fi
    if [ "${MOCK_RESTORE_OMIT:-}" != master ]; then
      mkdir -p "$target/infra/keys"
      printf 'RESTORED-MASTER-KEY\n' > "$target/infra/keys/master.key"
    fi
    ;;
esac
MOCK

cat > "$MOCK_BIN/pg_restore" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
printf 'pg_restore' >> "$MOCK_LOG/commands"
printf ' %q' "$@" >> "$MOCK_LOG/commands"
printf '\n' >> "$MOCK_LOG/commands"
MOCK

cat > "$MOCK_BIN/curl" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
printf 'curl' >> "$MOCK_LOG/commands"
printf ' %q' "$@" >> "$MOCK_LOG/commands"
printf '\n' >> "$MOCK_LOG/commands"
MOCK

cat > "$MOCK_BIN/pnpm" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
printf 'pnpm' >> "$MOCK_LOG/commands"
printf ' %q' "$@" >> "$MOCK_LOG/commands"
printf '\n' >> "$MOCK_LOG/commands"
MOCK
chmod +x "$MOCK_BIN"/*

case_no=0
new_case() {
  case_no=$((case_no + 1))
  CASE_DIR="$TEST_ROOT/case-$case_no"
  SEO_ROOT="$CASE_DIR/repo"
  MOCK_LOG="$CASE_DIR/log"
  mkdir -p "$SEO_ROOT/infra/keys" "$SEO_ROOT/data/evidence" "$SEO_ROOT/data/reports" "$SEO_ROOT/data/profiles" "$MOCK_LOG"
  printf 'ORIGINAL-MASTER-KEY\n' > "$SEO_ROOT/infra/keys/master.key"
  OUTPUT="$CASE_DIR/output"
  RC=0
}

run_script() {
  local script="$1"
  shift
  set +e
  env -i \
    PATH="$MOCK_BIN:$PATH" \
    HOME="$CASE_DIR/home" \
    MOCK_LOG="$MOCK_LOG" \
    SEO_ROOT="$SEO_ROOT" \
    PGDATABASE=testdb \
    RESTIC_REPOSITORY=/restic-test-repository \
    RESTIC_PASSWORD_FILE="$CASE_DIR/restic-password" \
    ALERT_URL=http://alerts.invalid/internal/alerts \
    ALERT_SECRET=test-alert-secret \
    "$@" \
    bash "$ROOT/infra/restic/$script" > "$OUTPUT" 2>&1
  RC=$?
  set -e
}

assert_contains() {
  local file="$1" text="$2"
  local contents
  contents="$(< "$file")"
  if [[ "$contents" != *"$text"* ]]; then
    printf 'ASSERTION FAILED: %s does not contain %s\n%s\n' "$file" "$text" "$contents" >&2
    exit 1
  fi
}

assert_not_contains() {
  local file="$1" text="$2"
  local contents
  contents="$(< "$file")"
  if [[ "$contents" == *"$text"* ]]; then
    printf 'ASSERTION FAILED: %s unexpectedly contains %s\n%s\n' "$file" "$text" "$contents" >&2
    exit 1
  fi
}

pass() {
  printf 'ok %d - %s\n' "$case_no" "$1"
}

new_case
run_script backup.sh
[ "$RC" -eq 0 ]
assert_contains "$MOCK_LOG/commands" 'restic backup'
assert_contains "$MOCK_LOG/commands" '--tag seo-service --stdin --stdin-filename postgresql/testdb.dump'
assert_contains "$MOCK_LOG/commands" 'data/evidence data/reports data/profiles infra/keys/master.key'
assert_contains "$MOCK_LOG/stdin.dump" 'DUMP:testdb'
assert_contains "$MOCK_LOG/commands" '"kind":"backup_succeeded"'
assert_not_contains "$OUTPUT" 'backup_failed'
pass 'backup streams a stable logical dump path and reports success separately'

new_case
run_script backup.sh MOCK_FAIL_RESTIC=backup
[ "$RC" -eq 42 ]
assert_contains "$MOCK_LOG/commands" '"kind":"backup_failed"'
assert_contains "$MOCK_LOG/commands" '"severity":"critical"'
assert_not_contains "$MOCK_LOG/commands" 'backup_succeeded'
pass 'backup failure emits only a critical failure alert'

new_case
run_script backup.sh MOCK_FAIL_PG_DUMP=1
[ "$RC" -eq 41 ]
assert_not_contains "$MOCK_LOG/commands" 'restic backup'
assert_contains "$MOCK_LOG/commands" 'backup_failed'
pass 'dump failure prevents a misleading restic snapshot'

for failing_step in forget check; do
  new_case
  run_script backup.sh "MOCK_FAIL_RESTIC=$failing_step"
  [ "$RC" -eq 42 ]
  assert_contains "$MOCK_LOG/commands" 'backup_failed'
  assert_not_contains "$MOCK_LOG/commands" 'backup_succeeded'
  pass "$failing_step failure is not reported as backup success"
done

new_case
run_script restore.sh RESTIC_SNAPSHOT=snapshot-1
[ "$RC" -eq 0 ]
assert_contains "$MOCK_LOG/commands" "restic restore snapshot-1 --target $SEO_ROOT"
assert_contains "$MOCK_LOG/commands" "pg_restore --clean --if-exists --no-owner --dbname=testdb $SEO_ROOT/postgresql/testdb.dump"
[ "$(< "$SEO_ROOT/infra/keys/master.key")" = 'RESTORED-MASTER-KEY' ]
[ ! -e "$SEO_ROOT/data/infra/keys/master.key" ]
assert_contains "$MOCK_LOG/commands" 'pnpm install --frozen-lockfile'
assert_contains "$MOCK_LOG/commands" 'pnpm db:migrate'
pass 'restore uses the backed-up logical layout for both dump and master key'

new_case
run_script restore.sh
[ "$RC" -eq 0 ]
assert_contains "$MOCK_LOG/commands" 'restic snapshots'
assert_contains "$MOCK_LOG/commands" 'restic restore snapshot-latest'
pass 'restore resolves the latest snapshot without a Python dependency'

new_case
run_script restore.sh RESTIC_SNAPSHOT=snapshot-1 MOCK_RESTORE_OMIT=dump
[ "$RC" -ne 0 ]
assert_not_contains "$MOCK_LOG/commands" 'pg_restore'
pass 'restore refuses to continue when the database dump is absent'

new_case
rm -f "$SEO_ROOT/infra/keys/master.key"
run_script restore.sh RESTIC_SNAPSHOT=snapshot-1 MOCK_RESTORE_OMIT=master
[ "$RC" -ne 0 ]
assert_not_contains "$MOCK_LOG/commands" 'pg_restore'
pass 'restore refuses to import encrypted data without its master key'
