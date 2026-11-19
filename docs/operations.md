# Эксплуатация (operations) — SEO-центр «Текарт»

Нативный деплой на ПК владельца (Windows или Linux). Целевая среда: §23 ТЗ.

## 1. Установка

1. **Зависимости**: Node >=22, pnpm (используйте `pnpm.cmd` на Windows), PostgreSQL 18
   (нативно; Docker не используется — §28 ТЗ), gitleaks. Остальное: restic, PM2
   (только browser-worker).
2. **Код**: `git clone <repo> && cd seo-service && pnpm install --frozen-lockfile`.
3. **Окружение**: скопируйте `.env.example` → `.env`, заполните секреты
   (см. `docs/architecture.md §6`). Обязательные: `DATABASE_URL`, `BETTER_AUTH_SECRET`
   (32+ байт base64), `SETUP_CODE` (>=8 символов).
4. **Master-key**: `infra/keys/master.key` (32 байта base64, chmod 600). Создаётся при
   первой генерации `.env`; держите offline-копию (escrow) у владельца.
5. **Установка служб**: `infra/install-win.ps1` (Windows) или `sudo bash infra/install-linux.sh`.

Службы always-on: PostgreSQL, web, service-worker. browser-worker — через PM2
в интерактивной пользовательской сессии (Task Scheduler at-logon / systemd user unit).

### PostgreSQL 18 (Windows, нативно)

- Установка по умолчанию: `C:\Program Files\PostgreSQL\18`, служба `postgresql-x64-18`,
  данные — `C:\Program Files\PostgreSQL\18\data`.
- Клиентские утилиты (`psql`, `pg_dump`, `pg_restore`, `createdb`) в PATH не попадают.
  Runner миграций ищет их сам: `PG_BIN` → `C:\Program Files\PostgreSQL\<PG_MAJOR|18>\bin`
  → `pg_dump` из PATH. Если PostgreSQL стоит в нестандартном каталоге, задайте `PG_BIN`.
- Роль и БД под `.env.example`: `CREATE ROLE seo LOGIN PASSWORD 'seo' CREATEDB;`
  и `CREATE DATABASE seo_service OWNER seo;` от суперпользователя (`postgres`).

## 2. Миграции БД

```
pnpm db:migrate        # единый runner: advisory-lock, авто-бэкап, транзакции
pnpm db:generate       # генерация новой миграции (drizzle-kit)
```

Деструктивные миграции требуют остановки очереди: runner проверяет отсутствие
активных runs/jobs и берёт advisory-lock (при занятости — честный отказ).

## 3. Bootstrap и доступ

- Первый запуск: `pnpm web:dev` (dev) или служба web → откройте `APP_URL/setup`,
  введите `SETUP_CODE` из `.env`, email и пароль admin (>=12 символов).
- После создания admin регистрация закрыта навсегда (403 на sign-up).
- Создание новых пользователей — из Admin UI (роль/сброс/блокировка).

## 4. Доступ коллег (§23.2)

Текущая схема — **локальная сеть**: стенд развёрнут на ПК владельца, коллеги заходят
браузером по LAN-адресу (`http://<LAN-IP>:3000`, например `http://192.168.1.193:3000`).

- `APP_URL` в `.env` — канонический адрес; дополнительные origin'ы (LAN-адрес, домен)
  перечислите через запятую в `AUTH_TRUSTED_ORIGINS` — без этого better-auth отклонит
  вход с `INVALID_ORIGIN`.
- Порт 3000 должен быть разрешён в брандмауэре Windows для частной сети.
- VPN-клиенты коллегам не нужны.

Внешний доступ (белый IP + reverse-proxy с TLS, Cloudflare Tunnel, Tailscale Funnel)
не используется и не обязателен: при необходимости добавляется позже как отдельный
канал, без изменения приложения.

## 5. Бэкапы и DR (§23.3)

- `infra/restic/backup.sh` — pg_dump + evidence/reports/profiles + master-key,
  шифрование (RESTIC_PASSWORD), restic forget/prune (7d/4w/12m), `restic check`.
- Расписание: cron/systemd timer (Linux) или Task Scheduler (Windows).
- Результат → `POST /api/internal/alerts` (webhook) → уведомление admin.
- `infra/restic/restore.sh` — восстановление на новой машине (RPO ≤24h, RTO ≤1h).
- Учебное восстановление — на F6.

## 6. Мониторинг (§23.4)

- `GET /api/healthz` — живость процесса (без БД).
- `GET /api/readyz` — готовность: БД доступна, миграции применены, есть живой worker.
  Отдаёт 503 + список проблем при деградации. Используется Uptime Kuma (опционально).
- Heartbeat worker'ов в `worker_heartbeats`; окно просрочки → `worker_down`-уведомление.
- Метрики (System UI): queue depth/stuck/DLQ, disk, captcha_rate, LLM cost, session health.

## 7. Культуры сессий браузера (browser-worker)

- Профили: `wordstat`, `serp`, `neuro`, `render` — в шифрованном томе
  (`BROWSER_VOLUME_ENCRYPTED=1` подтверждает принятие риска §28.42).
- Render-профиль: BrowserContext PER PROJECT (incognito), cache очищается при смене project_id.
- Капча/сессия: timeout 12ч → честный статус, уведомление `captcha_pause`/`captcha_timeout`.

## 8. Инциденты/порядок

- Очередь встала: проверьте `worker_heartbeats`, `/readyz`; перезапустите службу,
  reclaimed-джобы вернутся в пул.
- Пролив секретов (gitleaks): немедленно ротировать ключ, добавить в REDACTED/историю;
  см. политику безопасности.
- SPOF ПК: бэкапы/escrow обязательны, UPS рекомендован (§23.9).

## 9. Обновление

- Patches: `pnpm up --latest --filter` ежемесячно; мажоры — только между фазами (§23.6).
- Раскатка: стоп → миграция (с авто-бэкапом) → старт. Проверка `/readyz`.
