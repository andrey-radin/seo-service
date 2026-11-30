#!/usr/bin/env bash
# install-linux.sh — нативный деплой на Linux-сервере (§23.1).
# Службы always-on: PostgreSQL, Caddy, web + service-worker (systemd system units),
# browser-worker через systemd user unit (интерактивная сессия владельца).
#
# Запуск: sudo bash infra/install-linux.sh
# Требует: node >=22, pnpm, PostgreSQL, gitleaks. Секреты — в корневом .env.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DOMAIN="${1:-seo.example.com}"
ENV_FILE="$ROOT/.env"
# Overrides keep installer tests entirely inside a temporary tree.
SYSTEMD_SYSTEM_DIR="${SYSTEMD_SYSTEM_DIR:-/etc/systemd/system}"
SEO_CONFIG_DIR="${SEO_CONFIG_DIR:-/etc/seo-service}"
SERVICE_USER="${SUDO_USER:-root}"
if [ "$SERVICE_USER" != root ] && command -v getent >/dev/null 2>&1; then
  SERVICE_HOME="$(getent passwd "$SERVICE_USER" | cut -d: -f6)"
else
  SERVICE_HOME="${HOME:-/root}"
fi
SEO_USER_CONFIG_DIR="${SEO_USER_CONFIG_DIR:-$SERVICE_HOME/.config/seo-service}"
SEO_USER_UNIT_DIR="${SEO_USER_UNIT_DIR:-$SERVICE_HOME/.config/systemd/user}"

echo "==> Проверка инструментов"
for cmd in node pnpm git gitleaks psql; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "Отсутствует: $cmd"; exit 1; }
done

echo "==> Зависимости (frozen lockfile)"
(cd "$ROOT" && pnpm install --frozen-lockfile)

if [ ! -f "$ENV_FILE" ]; then
  echo "==> Копирую .env из примера. ЗАПОЛНИТЕ СЕКРЕТЫ вручную!"
  cp "$ROOT/.env.example" "$ENV_FILE"
  echo "    Путь: $ENV_FILE"
  echo "    Обязательно: DATABASE_URL, BETTER_AUTH_SECRET, SETUP_CODE, MASTER_KEY_PATH"
  exit 1
fi

# --- systemd system units для web и service-worker (always-on) ---
echo "==> Генерируем systemd units"

# Root .env also serves the migration runner. Give application services a
# separate 0600 file so schema-owner/superuser credentials never enter their env.
RUNTIME_ENV="$SEO_CONFIG_DIR/runtime.env"
mkdir -p "$SEO_CONFIG_DIR"
chmod 700 "$SEO_CONFIG_DIR"
umask 077
while IFS= read -r line || [ -n "$line" ]; do
  if [[ "$line" =~ ^[[:space:]]*(MIGRATION_DATABASE_URL|DEPLOYMENT_ADMIN_DATABASE_URL|BACKUP_DATABASE_URL|PREFLIGHT_DATABASE_URL)= ]]; then
    continue
  fi
  printf '%s\n' "$line"
done < "$ENV_FILE" > "$RUNTIME_ENV"
chown root:root "$RUNTIME_ENV"
chmod 600 "$RUNTIME_ENV"

WEB_UNIT="$SYSTEMD_SYSTEM_DIR/seo-web.service"
cat > "$WEB_UNIT" <<EOF
[Unit]
Description=SEO web (Next.js)
After=network.target postgresql.service
Requires=postgresql.service

[Service]
Type=simple
User=${SUDO_USER:-root}
WorkingDirectory=$ROOT
EnvironmentFile=$RUNTIME_ENV
ExecStart=$(command -v pnpm) --filter @seo/web start
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

SVC_UNIT="$SYSTEMD_SYSTEM_DIR/seo-service-worker.service"
cat > "$SVC_UNIT" <<EOF
[Unit]
Description=SEO service worker (lane=service)
After=network.target postgresql.service
Requires=postgresql.service

[Service]
Type=simple
User=${SUDO_USER:-root}
WorkingDirectory=$ROOT
EnvironmentFile=$RUNTIME_ENV
Environment=WORKER_LANE=service
ExecStart=$(command -v pnpm) --filter @seo/worker start
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now seo-web.service seo-service-worker.service 2>/dev/null || true
echo "    Настроены: seo-web.service, seo-service-worker.service"

# --- browser-worker: user unit, started with the owner's login session ---
# The documented Linux browser pattern is a user unit (not a root service): it
# keeps browser profiles in the owner's session and never receives deployment URLs.
if [ "$SERVICE_USER" != root ] && [ -n "$SERVICE_HOME" ] && command -v runuser >/dev/null 2>&1; then
  USER_GROUP="$(id -gn "$SERVICE_USER")"
  USER_UID="$(id -u "$SERVICE_USER")"
  USER_RUNTIME_ENV="$SEO_USER_CONFIG_DIR/runtime.env"
  BROWSER_UNIT="$SEO_USER_UNIT_DIR/seo-browser-worker.service"
  install -d -m 700 -o "$SERVICE_USER" -g "$USER_GROUP" "$SEO_USER_CONFIG_DIR" "$SEO_USER_UNIT_DIR"
  install -m 600 -o "$SERVICE_USER" -g "$USER_GROUP" "$RUNTIME_ENV" "$USER_RUNTIME_ENV"

  cat > "$BROWSER_UNIT" <<EOF
[Unit]
Description=SEO browser worker (lane=browser)
After=network.target postgresql.service

[Service]
Type=simple
WorkingDirectory=$ROOT
EnvironmentFile=$USER_RUNTIME_ENV
Environment=WORKER_LANE=browser
Environment=BROWSER_VOLUME_ENCRYPTED=1
Environment=NODE_ENV=production
ExecStart=$(command -v pnpm) --filter @seo/worker start
Restart=on-failure
RestartSec=5
TimeoutStopSec=45

[Install]
WantedBy=default.target
EOF
  chown "$SERVICE_USER:$USER_GROUP" "$BROWSER_UNIT"
  chmod 644 "$BROWSER_UNIT"

  if runuser -u "$SERVICE_USER" -- env XDG_RUNTIME_DIR="/run/user/$USER_UID" systemctl --user daemon-reload \
    && runuser -u "$SERVICE_USER" -- env XDG_RUNTIME_DIR="/run/user/$USER_UID" systemctl --user enable --now seo-browser-worker.service; then
    echo "    Настроен: seo-browser-worker.service (user unit, старт при входе $SERVICE_USER)"
  else
    echo "    User unit создан, но user systemd недоступен; после входа выполните systemctl --user enable --now seo-browser-worker.service"
  fi
else
  echo "    Browser worker: запускайте от владельца через PM2 (infra/ecosystem.browser.config.cjs) или user unit вручную."
fi

# --- master-key ---
MK="$ROOT/infra/keys/master.key"
if [ ! -f "$MK" ]; then
  mkdir -p "$(dirname "$MK")"
  umask 077
  openssl rand -hex 32 | tr -d '\n' > "$MK"
  chmod 600 "$MK"
  echo "    Создан master-key: $MK (escrow offline у владельца!)"
fi

echo "==> gitleaks-проверка"
(cd "$ROOT" && gitleaks detect --source . --no-banner || echo "    Есть замечания — проверьте.")

echo "Завершено. Далее: pnpm db:migrate, Caddy (infra/Caddyfile), web bootstrap через /setup."
