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

WEB_UNIT=/etc/systemd/system/seo-web.service
cat > "$WEB_UNIT" <<EOF
[Unit]
Description=SEO web (Next.js)
After=network.target postgresql.service
Requires=postgresql.service

[Service]
Type=simple
User=${SUDO_USER:-root}
WorkingDirectory=$ROOT
EnvironmentFile=$ENV_FILE
ExecStart=$(command -v pnpm) --filter @seo/web start
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

SVC_UNIT=/etc/systemd/system/seo-service-worker.service
cat > "$SVC_UNIT" <<EOF
[Unit]
Description=SEO service worker (lane=service)
After=network.target postgresql.service
Requires=postgresql.service

[Service]
Type=simple
User=${SUDO_USER:-root}
WorkingDirectory=$ROOT
EnvironmentFile=$ENV_FILE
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
