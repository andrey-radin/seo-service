# Эксплуатация (deployment) — SEO-центр «SEO-center»

Нативный деплой на сервере владельца (Windows или Linux), без Docker и Redis.
Подробности по внешним источникам и ключам — [integrations.md](integrations.md),
архитектура — [architecture.md](architecture.md).

## 1. Установка

1. **Зависимости**: Node >=22, pnpm (на Windows используйте `pnpm.cmd`), PostgreSQL 18, gitleaks.
   Опционально: restic (бэкапы), PM2 (только browser-worker).
2. **Код**: `git clone <repo> && cd seo-service && pnpm install --frozen-lockfile`.
3. **Окружение**: скопируйте `.env.example` → `.env`, заполните секреты (см. `.env.example`
   и [integrations.md](integrations.md)). Обязательные: `DATABASE_URL`, `BETTER_AUTH_SECRET`
   (32+ байт base64), `SETUP_CODE` (>=8 символов).
4. **Master-key**: `infra/keys/master.key` (32 байта base64, `chmod 600`). Создаётся при первой
   генерации `.env`; держите offline-копию (escrow) отдельно от машины.
5. **Установка служб**: `infra/install-win.ps1` (Windows) или `sudo bash infra/install-linux.sh`.

Службы always-on: PostgreSQL, web, service-worker. browser-worker — отдельно через PM2
в интерактивной пользовательской сессии (Task Scheduler at-logon / systemd user unit),
запуск: `WORKER_LANE=browser BROWSER_VOLUME_ENCRYPTED=1`.

### PostgreSQL 18 (Windows, нативно)

- Установка по умолчанию: `C:\Program Files\PostgreSQL\18`, служба `postgresql-x64-18`,
  данные — `C:\Program Files\PostgreSQL\18\data`.
- Клиентские утилиты (`psql`, `pg_dump`, `pg_restore`, `createdb`) в PATH не попадают.
  Runner миграций ищет их сам: `PG_BIN` → `C:\Program Files\PostgreSQL\<PG_MAJOR|18>\bin`
  → `pg_dump` из PATH. Если PostgreSQL стоит в нестандартном каталоге, задайте `PG_BIN`.
- Runtime и миграции используют разные роли. От `postgres` для новой БД:

  ```sql
  CREATE ROLE seo_migrator LOGIN PASSWORD '<migration password>'
    NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
  CREATE ROLE seo LOGIN PASSWORD '<runtime password>'
    NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
  CREATE DATABASE seo_service OWNER seo_migrator;
  ```

  Deployment-переменные runner:
  - `DATABASE_URL` — только runtime `seo`; web/worker не получают остальные URL;
  - `MIGRATION_DATABASE_URL` — `seo_migrator` для обычных миграций;
  - `DEPLOYMENT_ADMIN_DATABASE_URL` — `postgres`/другой суперпользователь; только `CREATEROLE`
    недостаточно для создания `BYPASSRLS` helper. Используется только для privileged-миграций;
  - `BACKUP_DATABASE_URL` — admin или `BYPASSRLS` с полными правами для `pg_dump`;
  - `PREFLIGHT_DATABASE_URL` — admin/`BYPASSRLS` для проверки активных runs/jobs перед
    деструктивными миграциями. Может совпадать с backup URL, но runner открывает отдельное
    подключение и выполняет `BEGIN READ ONLY`.

  Для существующей БД, где владельцем ещё является `seo`, admin создаёт только `seo_migrator`
  с атрибутами выше. **Не выдавайте `seo_migrator` роли `seo`.** Если есть более ранние
  pending-миграции, `MIGRATION_DATABASE_URL` временно указывает на прежнего владельца.

## 2. Миграции БД

```bash
pnpm db:migrate        # advisory-lock, privileged backup/preflight, транзакции
pnpm db:generate       # генерация новой миграции (drizzle-kit)
```

- `MIGRATION_DATABASE_URL` обязателен; fallback на runtime `DATABASE_URL` отсутствует.
- На новой БД до runner admin создаёт `CREATE EXTENSION IF NOT EXISTS vector;` в `public`;
  миграции только добавляют таблицы/индекс. Установка и обновление extensions от
  `seo_migrator` не предполагается.
- `pg_dump` перед миграцией требует `BACKUP_DATABASE_URL`; `SKIP_DB_BACKUP=1` допустим только
  в dev. `seo_migrator NOBYPASSRLS` не может сделать полный dump FORCE-RLS таблиц;
  `--enable-row-security` не заменяет admin/`BYPASSRLS`-подключение.
- **RLS.** Миграция hardening включает RLS + `FORCE` на критические tenant-таблицы; runtime
  `seo` остаётся только DML внутри RLS без schema/database `CREATE` и `TRUNCATE`. Создаётся
  роль `seo_rls_helper NOLOGIN NOINHERIT BYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOREPLICATION` с явным `EXECUTE` только на узкие broker-функции и `SELECT` на
  `api_keys`, `users`, `share_links`, `runs`, `projects`. Изменение/drop broker-helpers
  требует admin. Объекты, принадлежащие другой роли, не переписываются; extensions ставьте
  и обновляйте от admin, не от `seo_migrator`.
- **Деструктивные миграции** требуют остановки очереди: отдельный privileged preflight
  проверяет отсутствие активных runs/jobs в read-only транзакции и берёт общий advisory-lock.
  Без `PREFLIGHT_DATABASE_URL` runner отказывается применять такие миграции.
- Drizzle snapshots не объявляют RLS и не являются источником истины для policies/ролей.

Проверка после деплоя — от admin, ожидаемый результат ноль строк:

```bash
psql "$DEPLOYMENT_ADMIN_DATABASE_URL" -v ON_ERROR_STOP=1 -f infra/sql/verify-rls.sql
```

### Production preflight и алерты

Перед релизом — read-only проверка окружения, БД/ролей, heartbeats service и browser worker,
master-key, restic snapshot freshness, Wordstat/Метрики/Вебмастера/LLM:

```bash
pnpm --filter @seo/worker exec tsx scripts/production-preflight.ts --json
```

Скрипт не печатает секреты и не меняет БД. Restic backup использует стабильный logical path
`postgresql/<database>.dump`; restore восстанавливает его и master-key по тому же `MASTER_KEY_PATH`.
Успех и ошибка отправляются раздельными `backup_succeeded`/`backup_failed`.
Endpoint `/api/internal/alerts` принимает `X-Internal-Secret` и создаёт уведомления администраторам.

### Отдельная тестовая БД

Для RLS/FK/locking/concurrency используется отдельная БД, не рабочая `seo_service`:

```bash
TEST_DATABASE_URL=postgres://seo:<runtime-password>@127.0.0.1:5432/seo_service_test \
TEST_DATABASE_ADMIN_URL=postgres://postgres:<admin-password>@127.0.0.1:5432/seo_service_test \
pnpm test
```

Перед первым прогоном admin создаёт `seo_service_test OWNER seo_migrator`, устанавливает
`CREATE EXTENSION vector` и применяет миграции runner'ом с URL тестовой БД.

Все tenant/system repository и page-чтения выполняются последовательно на одном checked-out
PostgreSQL connection. `Promise.all` допустим только между независимыми scopes/пулами;
concurrent `PoolClient.query` запрещён.

## 3. Bootstrap и доступ

- Первый запуск: `pnpm web:dev` (dev) или служба web → откройте `APP_URL/setup`, введите
  `SETUP_CODE` из `.env`, email и пароль admin (>=12 символов).
- После создания admin регистрация закрыта (403 на sign-up).
- Создание новых пользователей — из Admin UI (роль/сброс/блокировка).

## 4. Доступ коллег

Текущая схема — **локальная сеть**: стенд на сервере владельца, коллеги заходят браузером
по LAN-адресу (`http://<LAN-IP>:3000`).

- `APP_URL` в `.env` — канонический адрес; дополнительные origin'ы (LAN-адрес, домен)
  перечислите через запятую в `AUTH_TRUSTED_ORIGINS` — без этого better-auth отклонит вход
  с `INVALID_ORIGIN`.
- Порт 3000 должен быть разрешён в брандмауэре для частной сети.
- Внешний доступ (белый IP + reverse-proxy с TLS, Cloudflare Tunnel, Tailscale Funnel) не
  обязателен; при необходимости добавляется отдельным каналом без изменения приложения.

## 5. Бэкапы и DR

- `infra/restic/backup.sh` — `pg_dump` + evidence/reports/profiles + master-key, шифрование
  (`RESTIC_PASSWORD`), restic `forget`/`prune` (7d/4w/12m), `restic check`.
  `PGHOST`/`PGUSER`/`PGPASSWORD` должны указывать admin/`BYPASSRLS`-роль с полными правами
  dump, не runtime `seo` и не `seo_migrator`.
- Расписание: cron/systemd timer (Linux) или Task Scheduler (Windows).
- Результат → `POST /api/internal/alerts` (webhook) → уведомление admin.
- `infra/restic/restore.sh` — восстановление на новой машине (RPO ≤24h, RTO ≤1h).
- SPOF сервера: бэкапы/escrow master-key обязательны, UPS рекомендован.

## 6. Мониторинг

- `GET /api/healthz` — живость процесса (без БД).
- `GET /api/readyz` — готовность: `SELECT 1` к БД и хотя бы один живой worker-процесс;
  503 + список проблем при деградации. Поле `migrations` намеренно `null`; применённость/
  checksum миграций проверяют `pnpm db:migrate` и `infra/sql/verify-rls.sql`. Опционально
  Uptime Kuma.
- Heartbeat worker'ов в `worker_heartbeats`; просрочка → `worker_down`-уведомление.
- Метрики (System UI): queue depth/stuck/DLQ, disk, captcha_rate, LLM cost, session health.

## 7. Сессии браузера (browser-worker)

- Профили: `wordstat`, `serp`, `neuro`, `render` — в шифрованном томе.
  `BROWSER_VOLUME_ENCRYPTED=1` подтверждает, что том зашифрован (BitLocker/LUKS);
  без флага browser-worker падает на старте.
- Render-профиль: BrowserContext per project (incognito); cache очищается при смене project_id.
- Капча/сессия: timeout 12ч → честный статус, уведомление `captcha_pause`/`captcha_timeout`.
- Ручной вход в нейро-движки и Wordstat — `apps/worker/scripts/neuro-session.ts`
  (`login --engine <id>` / `warmup --engine <id>` / `--wordstat`): headed-браузер,
  профиль вне репозитория, закрытие окна сохраняет сессию. Старый
  `scripts/smoke-qwen.mjs` — одноразовый помощник для Qwen.
- `NEURO_BROWSER_PROXY` — прокси для антибот-защиты нейро-движков (gigachat/chatgpt
  блочат по IP); `TWOCAPTCHA_API_KEY` — платный fallback для SmartCaptcha;
  `NEURO_WARMUP=false` отключает прогрев профиля. Подробности —
  [integrations.md](integrations.md), раздел «Нейро-движки».
- Куки и браузерные профили живут только на машине владельца; в бэкап и git не входят.
  **Никогда не коммитьте** файлы куков/сессий; при утечке — перевыпустить сессию.
  Подробности по источникам — [integrations.md](integrations.md).

### JS-рендер (`renderJs`)

- Инструменты с `renderJs: true` уходят в browser-lane: `crawl` (`site_structure`, `quick_audit`,
  `full_diagnostics`), `text_analyzer`, `zone_relevance`, `seo_tags`, `tech_checks`,
  `optimization_score`. Транспорт открывает страницу в Playwright + Chrome, ждёт `domcontentloaded`
  + `networkidle`, даёт JS исполниться (`settleMs`, по умолчанию 350 мс) и снимает
  `document.documentElement.outerHTML`.
- `tech_checks` с `renderJs` сохраняет HTTP-поля (статус, TLS, редиректы, security-заголовки)
  и дополнительно пишет `row.rendered` по финальной странице после JS.
- Chrome ищется по `RENDER_CHROME_PATH`, затем по стандартным путям Chrome/Edge; браузер живёт
  весь обход и закрывается в `finally`, даже при отмене джобы.
- `robots.txt` читается обычным HTTP-транспортом; SSRF/DNS-pinning выполняет `@seo/crawler`
  до вызова транспорта.
- Результат — обычные `crawl_pages`/`findings`/`scores`/evidence, но `crawl_pages.rendered = true`;
  отличается только источник HTML, правила общие.
- Browser-lane инструменты с SERP (`optimization_score`, `copywriting_brief`,
  `competitor_discovery`, `cluster_by_top`, `index_check` с `serp_site`) используют
  браузерную выдачу только при `SERP_BROWSER_ENABLED=true`; без флага — честный `engine_unavailable`.
- Проверка: `pnpm --filter @seo/worker exec tsx scripts/smoke-render.ts`.

### Импорт файлов

- `POST /api/import-files` (multipart: `file`, `projectId`, `kind=topvisor|keywords|urls|generic`)
  принимает `.csv/.tsv/.txt` до 50 МБ, кладёт файл в `UPLOAD_DIR/imports` и возвращает
  `importFileId`. Только авторизованный пользователь; путь к файлу в форму не попадает.
- В джобу передаётся `importFileId`; обработчик читает путь из `import_files`, разбирает строки,
  применяет минус-слова и `dryRun`, обновляет `rows_total/rows_ok/rows_error`.
- TopVisor: канонические позиции пишутся с `source=topvisor` и не перезаписывают SERP-строку;
  для проверки маппинга сначала запустите с `dryRun=true`.

## 8. Инциденты

- **Очередь встала**: проверьте `worker_heartbeats`, `/readyz`; перезапустите службу, stale
  running jobs вернутся в пул/DLQ. `dead` jobs с `credits_settled=false` попадают в recovery
  отдельно, чтобы незавершённый резерв был погашен до уведомления.
- Admin retry/discard работают только в workspace владельца job. Retry восстанавливает резерв
  settled dead job ровно один раз; discard queued/paused job гасит его at zero. Materialized
  `pipeline_orchestrator` нельзя переоткрыть или отменить напрямую — Admin API вернёт conflict,
  пока не обработаны его units.
- **Секреты**: все секреты (OAuth-токены, client secret, `MASTER_KEY`, API-ключи,
  `BETTER_AUTH_SECRET`) хранятся только в локальном `.env`, который игнорируется git; в
  `.env.example` — пустые значения. Pre-commit/pre-push-хуки и CI-gitleaks блокируют случайный
  коммит. При утечке (gitleaks): немедленно **ротировать** ключ.

## 9. Обновление

- Patches: `pnpm up --latest --filter` ежемесячно; мажоры — только между фазами.
- Раскатка: стоп → миграция (с авто-бэкапом и preflight) → admin-проверка
  `infra/sql/verify-rls.sql` → старт. `/api/readyz` подтверждает БД и worker, но не заменяет
  проверку migration journal/RLS.
- Перед production-включением queue hardening на отдельной `TEST_DATABASE_URL` проверить
  реальные PostgreSQL-сценарии: cross-workspace claim при FORCE RLS, recursive dependency CTE,
  run-first `SKIP LOCKED`, reclaim dead/unsettled jobs, concurrent cancel/retry без двойного
  списания. Mocked tests эти гарантии не доказывают.

## 10. Аудит сайта: краулер и отчёты

Вертикальный срез работает на живом сайте: `quick_audit` → `crawl` → `sitemap_audit` →
`report_render`. Джобы ставит `pipeline_orchestrator`, все результаты привязаны к `run_id`.
Список всех инструментов — [tools.md](tools.md).

### Переменные краулера

| Переменная | По умолчанию | Смысл |
| --- | --- | --- |
| `CRAWL_USER_AGENT` | `seo-service-crawler/0.1` | UA для страниц и `robots.txt` (группа выбирается по нему) |
| `CRAWL_MAX_DEPTH` | `5` | Глубина BFS от стартовой страницы |
| `CRAWL_TIMEOUT_MS` | `20000` | Таймаут одного запроса |
| `CRAWL_MAX_BYTES` | `2097152` | Лимит тела ответа (дальше — `truncated`, страница не парсится) |
| `REPORTS_DIR` | `./data/reports` | Куда писать отчёты (подкаталог на каждый `run_id`) |
| `CONCURRENCY_CRAWL` | `2` | Ограничение одновременности краула |

### Что соблюдается по умолчанию

- `robots.txt` читается один раз на origin и соблюдается (longest-match `Allow`/`Disallow`,
  `*`/`$`); запрет старта → джоба падает `no_rights`, а не «пустой отчёт».
- SSRF-политика на каждом hop, включая redirect'ы: private/LAN/metadata блокируются,
  DNS-pinning — коннект только на проверенный адрес.
- Кодировка определяется до метрик по BOM, заголовку `Content-Type` и `meta charset`
  (UTF-8, `windows-1251`/`cp1251`; битый UTF-8 при заявленном utf-8 откатывается на `windows-1251`;
  `utf-16` по BOM).
- Только `http(s)`; обход не выходит за scope домена, дедуп по нормализованному URL.

### Отчёты

- `data/reports/<run_id>/quick_audit-pages.csv` — URL, статус, глубина, title, слова, TTFB.
- `data/reports/<run_id>/quick_audit-findings.csv` — правило, важность, URL, сообщение, data.
- `data/reports/<run_id>/quick_audit-summary.md` — сводка: скор, вклад правил, sitemap.
- Записи в `reports`. Результат sitemap-сверки живёт в `runs.manifest.sitemap`.
- Форматы отчётов: CSV / Markdown / DOCX / XLSX / JSON.

### Evidence

Каждая обойдённая страница сохраняется в content-addressed storage — из неё потом можно
пересчитать правила без сети.

- Файл: `data/evidence/<2 первых символа sha>/<sha256>.json.gz` — gzip от JSON-bundle
  (`url`, `finalUrl`, `status`, `rendered`, `charset`, `contentType`, `bytes`, `truncated`,
  `ttfbMs`, `redirects`, `headers`, `html`).
- `sha256` считается по исходному (не сжатому) JSON; файл с тем же sha не перезаписывается.
- `headers` и `redirects` проходят redaction: `Set-Cookie`/`Cookie`/`Authorization` и секретные
  query-параметры не сохраняются даже внутри evidence.
- `evidence_objects`: `sha256`, `kind='page'`, `size`, `path`, `refcount`, `expires_at`
  (по умолчанию +90 дней). Повторный краул того же контента повышает `refcount`.
- `crawl_pages.evidence_ref` = sha256 evidence; `findings.evidence_refs` ссылаются на неё же.
- Отчёт связывается с evidence через `report_evidence_refs` (`section` `pages`/`findings`).
  `reports.evidence_complete` считают триггеры; расхождение флага с реальным наличием данных
  невозможно.
- Ошибка записи evidence не убивает аудит: страница сохраняется без ссылки, в лог уходит
  `evidence write failed` и счётчик `evidenceFailures`.

Проверка после аудита:

```sql
SELECT count(*) AS objects, sum(size) AS bytes, min(refcount), max(refcount) FROM evidence_objects;
SELECT count(*) FILTER (WHERE evidence_ref IS NOT NULL) FROM crawl_pages WHERE run_id = '<run>';
SELECT section, count(*) FROM report_evidence_refs r
  JOIN reports p ON p.id = r.report_id WHERE p.run_id = '<run>' GROUP BY section;
```

### Уборка evidence (`evidence_gc`)

`evidence_gc` — unit-джоба service-lane: удаляет объекты с истёкшим `expires_at` и
`refcount = 0`. Запускать вручную или по расписанию:

```bash
pnpm --filter @seo/worker exec tsx scripts/e2e-evidence-gc.ts \
  --user <admin-uuid> --workspace <workspace-uuid> \
  [--dry true] [--limit 500] [--max-bytes 21474836480]
```

- Порядок удаления — сначала файл, потом строка; повторный GC доберёт «строку без файла».
- `refcount > 0` и неистёкший `expires_at` — не кандидаты.
- Путь из БД, выходящий за корень `EVIDENCE_DIR`, не удаляется наугад — попадает в `warnings`.
- Отчёт — в `runs.manifest.evidenceGc`. `usage.overLimit` — алерт по диску (по умолчанию 20 GiB,
  `--max-bytes`); GC при этом не удаляет живые объекты. `--limit` ограничивает пачку за прогон.
- `dryRun=true` считает то же самое, но ничего не трогает. При удалении строки
  `reports.evidence_complete` пересчитывается — отчёт честно показывает, что данные удалены
  по политике хранения.

### Ограничения, которые нельзя путать с поломками

- `renderJs: true` уходит в browser-lane; результат `crawl_pages.rendered = true`. См. «JS-рендер».
- `example.com` не годится для проверки ссылок — на нём нет `<a>`.
- `quick_audit` требует `limit` ≥ 100 (схема инструмента).
- Медленный сайт + `limit` 5000 на dev-машине: смотрите `CONCURRENCY_CRAWL`.

### Ручная проверка среза

```bash
pnpm --filter @seo/worker exec tsx scripts/e2e-quick-audit.ts \
  --url https://www.example.org/ --limit 100 \
  --user <admin-uuid> --workspace <workspace-uuid> --timeout 300
```

Скрипт ставит run, ждёт терминального статуса и печатает фактические строки
`crawl_pages`/`crawl_links`/`findings`/`scores`/`reports` и `manifest.sitemap`.

## 11. REST API v1 и ключи

Контракт и примеры — [api.md](api.md). Эксплуатационные детали:

- Ключи выпускаются в `/settings` → «API-ключи» (только admin). Формат `seo_<8 hex>_<32 base64url>`;
  секрет показывается один раз, в БД лежит только `sha256`; при утере выпускается новый,
  старый отзывается. В списке — безопасный `prefix` `seo_<8 hex>`.
- `api_keys.user_id` привязывает ключ к владельцу. Блокировка пользователя (`/admin/users` →
  «Заблокировать») отключает его ключи и удаляет сессии; пишется в `audit_log`
  (`admin.user.block`, `meta.keysDisabled`).
- Создание/отзыв ключа пишутся в `audit_log` (`api_key.create`, `api_key.revoke`) без секрета —
  только id, prefix, scopes и лимит.
- `last_used_at` обновляется не чаще раза в минуту на ключ.
- Лимит (`rate_limit`, запросов/мин) — in-memory на процесс web. На одном узле достаточно;
  при горизонтальном масштабировании нужен общий счётчик.
- Проверка «ключ жив» без доменных данных:
  `curl -H "Authorization: Bearer $SEO_API_KEY" http://localhost:3000/api/v1/me`.
- Диагностика: `401` — ключ отозван/неверен или владелец заблокирован; `403` — нет scopes;
  `429` — смотрите `X-RateLimit-*` и `Retry-After`.
