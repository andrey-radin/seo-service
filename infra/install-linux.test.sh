#!/usr/bin/env bash
# Safe installer wiring test: every writable target is redirected to a temp tree.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TEST_ROOT="$(mktemp -d)"
trap 'rm -rf "$TEST_ROOT"' EXIT

# Fail before execution if an older installer would ignore these safety overrides.
INSTALLER_TEXT="$(< "$ROOT/infra/install-linux.sh")"
for required in \
  'SYSTEMD_SYSTEM_DIR="${SYSTEMD_SYSTEM_DIR:-/etc/systemd/system}"' \
  'SEO_CONFIG_DIR="${SEO_CONFIG_DIR:-/etc/seo-service}"' \
  'SEO_USER_CONFIG_DIR="${SEO_USER_CONFIG_DIR:-$SERVICE_HOME/.config/seo-service}"' \
  'SEO_USER_UNIT_DIR="${SEO_USER_UNIT_DIR:-$SERVICE_HOME/.config/systemd/user}"'; do
  if [[ "$INSTALLER_TEXT" != *"$required"* ]]; then
    printf 'ASSERTION FAILED: installer lacks safe override %s\n' "$required" >&2
    exit 1
  fi
done

if [[ "$INSTALLER_TEXT" == *'chmod 700 /etc/seo-service'* ]]; then
  printf 'ASSERTION FAILED: installer bypasses SEO_CONFIG_DIR for permissions\n' >&2
  exit 1
fi

REPO="$TEST_ROOT/repo"
MOCK_BIN="$TEST_ROOT/bin"
SYSTEM_DIR="$TEST_ROOT/systemd/system"
CONFIG_DIR="$TEST_ROOT/config/system"
USER_HOME="$TEST_ROOT/home/owner"
USER_CONFIG_DIR="$TEST_ROOT/config/user"
USER_UNIT_DIR="$TEST_ROOT/config/user-units"
mkdir -p "$REPO/infra/keys" "$MOCK_BIN" "$USER_HOME" "$SYSTEM_DIR"

cp "$ROOT/infra/install-linux.sh" "$REPO/infra/install-linux.sh"
cat > "$REPO/.env" <<'ENV'
NODE_ENV=production
APP_URL=https://seo.example.com
DATABASE_URL=postgres://runtime:runtime-test-secret@db/seo_service
MIGRATION_DATABASE_URL=postgres://migrator:migration-test-secret@db/seo_service
DEPLOYMENT_ADMIN_DATABASE_URL=postgres://admin:admin-test-secret@db/seo_service
BACKUP_DATABASE_URL=postgres://backup:backup-test-secret@db/seo_service
PREFLIGHT_DATABASE_URL=postgres://preflight:preflight-test-secret@db/seo_service
MASTER_KEY_PATH=infra/keys/master.key
BROWSER_VOLUME_ENCRYPTED=1
ENV
printf 'test-master-key\n' > "$REPO/infra/keys/master.key"

cat > "$MOCK_BIN/pnpm" <<'MOCK'
#!/usr/bin/env bash
exit 0
MOCK
cat > "$MOCK_BIN/gitleaks" <<'MOCK'
#!/usr/bin/env bash
exit 0
MOCK
cat > "$MOCK_BIN/psql" <<'MOCK'
#!/usr/bin/env bash
exit 0
MOCK
cat > "$MOCK_BIN/getent" <<'MOCK'
#!/usr/bin/env bash
printf 'owner:x:1000:1000:%s:/bin/bash\n' "$TEST_USER_HOME"
MOCK
cat > "$MOCK_BIN/id" <<'MOCK'
#!/usr/bin/env bash
case "$1" in
  -u) printf '1000\n' ;;
  -gn) printf 'owner\n' ;;
  *) exit 1 ;;
esac
MOCK
cat > "$MOCK_BIN/chown" <<'MOCK'
#!/usr/bin/env bash
exit 0
MOCK
cat > "$MOCK_BIN/install" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
directory=0
positional=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    -d) directory=1; shift ;;
    -m|-o|-g) shift 2 ;;
    *) positional+=("$1"); shift ;;
  esac
done
if [ "$directory" -eq 1 ]; then
  mkdir -p "${positional[@]}"
else
  cp "${positional[0]}" "${positional[1]}"
fi
MOCK
cat > "$MOCK_BIN/systemctl" <<'MOCK'
#!/usr/bin/env bash
printf 'systemctl' >> "$MOCK_LOG"
printf ' %q' "$@" >> "$MOCK_LOG"
printf '\n' >> "$MOCK_LOG"
MOCK
cat > "$MOCK_BIN/runuser" <<'MOCK'
#!/usr/bin/env bash
printf 'runuser' >> "$MOCK_LOG"
printf ' %q' "$@" >> "$MOCK_LOG"
printf '\n' >> "$MOCK_LOG"
exit 0
MOCK
chmod +x "$MOCK_BIN"/*

if ! env -i \
  PATH="$MOCK_BIN:$PATH" \
  HOME="$TEST_ROOT/home" \
  TEST_USER_HOME="$USER_HOME" \
  MOCK_LOG="$TEST_ROOT/commands" \
  SUDO_USER=owner \
  SYSTEMD_SYSTEM_DIR="$SYSTEM_DIR" \
  SEO_CONFIG_DIR="$CONFIG_DIR" \
  SEO_USER_CONFIG_DIR="$USER_CONFIG_DIR" \
  SEO_USER_UNIT_DIR="$USER_UNIT_DIR" \
  bash "$REPO/infra/install-linux.sh" seo.example.com > "$TEST_ROOT/output" 2>&1; then
  printf 'Installer failed:\n%s\n' "$(< "$TEST_ROOT/output")" >&2
  exit 1
fi

assert_contains() {
  local file="$1" text="$2" contents
  contents="$(< "$file")"
  if [[ "$contents" != *"$text"* ]]; then
    printf 'ASSERTION FAILED: %s does not contain %s\n%s\n' "$file" "$text" "$contents" >&2
    exit 1
  fi
}

assert_not_contains() {
  local file="$1" text="$2" contents
  contents="$(< "$file")"
  if [[ "$contents" == *"$text"* ]]; then
    printf 'ASSERTION FAILED: %s unexpectedly contains %s\n' "$file" "$text" "$contents" >&2
    exit 1
  fi
}

[ -f "$SYSTEM_DIR/seo-web.service" ]
[ -f "$SYSTEM_DIR/seo-service-worker.service" ]
[ -f "$USER_UNIT_DIR/seo-browser-worker.service" ]
[ -f "$USER_CONFIG_DIR/runtime.env" ]
assert_contains "$USER_UNIT_DIR/seo-browser-worker.service" 'WORKER_LANE=browser'
assert_contains "$USER_UNIT_DIR/seo-browser-worker.service" 'BROWSER_VOLUME_ENCRYPTED=1'
assert_contains "$USER_UNIT_DIR/seo-browser-worker.service" "EnvironmentFile=$USER_CONFIG_DIR/runtime.env"
assert_contains "$USER_UNIT_DIR/seo-browser-worker.service" 'WantedBy=default.target'
assert_contains "$TEST_ROOT/commands" 'systemctl --user daemon-reload'
assert_contains "$TEST_ROOT/commands" 'systemctl --user enable --now seo-browser-worker.service'
assert_contains "$CONFIG_DIR/runtime.env" 'DATABASE_URL=postgres://runtime:runtime-test-secret@db/seo_service'
assert_not_contains "$CONFIG_DIR/runtime.env" 'MIGRATION_DATABASE_URL'
assert_not_contains "$CONFIG_DIR/runtime.env" 'DEPLOYMENT_ADMIN_DATABASE_URL'
assert_not_contains "$CONFIG_DIR/runtime.env" 'BACKUP_DATABASE_URL'
assert_not_contains "$CONFIG_DIR/runtime.env" 'PREFLIGHT_DATABASE_URL'
assert_not_contains "$USER_CONFIG_DIR/runtime.env" 'preflight-test-secret'
printf 'ok - Linux installer generates an isolated browser-worker user unit\n'
