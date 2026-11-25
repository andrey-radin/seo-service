# Эксплуатация (operations) — SEO-центр «SEO-center»

Нативный деплой на ПК владельца (Windows или Linux). Целевая среда: §23 ТЗ.

## 1. Установка

1. **Зависимости**: Node >=22, pnpm (используйте `pnpm.cmd` на Windows), PostgreSQL 18, gitleaks. Остальное: restic, PM2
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
- Согласия (§25): каждый пользователь принимает риски сам в `/settings` →
  «Согласия и риски» (`POST /api/acceptances`, отзыв — `DELETE`). Запись идёт от
  имени сессии, «за другого» выдать согласие нельзя. Согласия проверяются в
  `enqueueRun` **и** `enqueueUnit`, поэтому обойти их скриптом не получится:
  запуск упадёт `AcceptanceRequiredError` со списком недостающих пунктов.
  Текущее состояние — `select kind, version from acceptances;`.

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
- Ручная проверка входа в Qwen (артефакт спайка §13.2) — `apps/worker/scripts/smoke-qwen.mjs`:
  headed Chrome, профиль `C:\Temp\opencode\profiles\qwen`, ожидание входа до 180 с, скриншот.
  Это не регулярная джоба, а одноразовый помощник для владельца.

### Сбор частот Wordstat (`wordstat_collect`, browser-lane)

- Инструмент F-T1-04 / `kind=wordstat_collect` открывает `https://wordstat.yandex.ru/`
  через `playwright-core` (динамический import, только в browser-lane; в service-lane —
  `engine_unavailable`). Вход: 1–200 фраз, `region`, `freq_type base|phrase|exact`,
  опционально `projectId`.
- Куки берутся из JSON-файла **`C:\Temp\opencode\wordstat-session-cookies.json`** вне
  репозитория; путь переопределяется переменной `WORDSTAT_COOKIES_PATH`. Формат:
  `{ "cookies": { "<name>": "<value>", … } }`. **Никогда не коммитьте файл куков** и
  не публикуйте его содержимое; при утечке — перевыпустить сессию.
- Для каждой фразы: `goto` → ввод в поле → Enter → ожидание до 8 с → парс таблиц
  «Топы запросов / Запросы со словами» из DOM (колонка «Число запросов»). Результат
  пишется через `store.saveWordstatFrequencies` в `wordstat_results` с
  `source=agent`, `freq_type`, `region`, `shows`, `collected_at`.
- Нет файла куков или нет `playwright-core` → `source_unavailable`, частоты не
  выдумываются. Cloud Wordstat API (`source=cloud`) в коде не используется: по
  решению владельца сначала API (если появится ключ), сейчас — браузер с куками.
- Куки и браузерный профиль живут только на ПК владельца; в бэкап и git не входят.
  Обновление сессии — вручную через экспорт куков из браузера.

### JS-рендер (`renderJs`, F-T1-14)

- Инструменты краула/аудита принимают `renderJs: true`: джоба `crawl` уходит в
  **browser-lane** (`resolveLane`), где транспорт `createRenderTransport` открывает
  страницу в Playwright + Chrome, ждёт `domcontentloaded` и `networkidle`, даёт JS
  исполниться (`settleMs`, по умолчанию 350 мс) и снимает `document.documentElement.outerHTML`.
- Chrome ищется по `RENDER_CHROME_PATH`, затем по стандартным путям Chrome/Edge;
  браузер живёт весь обход и закрывается в `finally`, даже при отмене джобы.
- `robots.txt` читается обычным HTTP-транспортом (иначе HTML-обёртка ломает разбор
  строк); SSRF/DNS-pinnинг по-прежнему делает `@seo/crawler` до вызова транспорта.
- Результат — обычные `crawl_pages`/`findings`/`scores`/evidence, но с
  `crawl_pages.rendered = true`;区别在于 только источник HTML, правила общие.
- Browser-воркер запускается отдельно: `WORKER_LANE=browser BROWSER_VOLUME_ENCRYPTED=1`
  (после принятия риска §28.42). Проверка: `pnpm --filter @seo/worker exec tsx scripts/smoke-render.ts`.
- E2E: `e2e-quick-audit.ts --renderJs true` (нужны оба воркера); живой прогон на
  `https://example.com/` дал `status=done`, `rendered=t`, 1 страницу и 5 находок.

### Векторные подписи (F-T3-02, pgvector)

- pgvector **0.8.6** установлен из `vector.v0.8.6-pg18` в `C:\Program Files\PostgreSQL\18`
  (расширение `lib/vector.dll`, SQL-файлы `share/extension`, заголовки `include/server/extension/vector`).
  При установке PostgreSQL/service останавливался, `CREATE EXTENSION IF NOT EXISTS vector`
  выполнен от суперпользователя; конфиг `pg_hba.conf` возвращён к `scram-sha-256`.
- Проверка: `SELECT extname, extversion FROM pg_extension WHERE extname='vector';` → `vector | 0.8.6`.
- Миграция `0106_embeddings.sql`: таблица `embedding_vectors` (вектор 256) + unique
  `(project_id, doc_ref)` + HNSW `vector_cosine_ops`; `0107_project_export_zip.sql`
  добавляет формат `zip` в `reports_format_chk`.
- Провайдер по умолчанию локальный (`EMBEDDING_PROVIDER=local`, feature hashing 256,
  детерминирован, без сети). Внешний: `EMBEDDING_PROVIDER=openai`,
  `EMBEDDING_BASE_URL`, `EMBEDDING_API_KEY`, `EMBEDDING_MODEL`, `EMBEDDING_DIMENSIONS`.
- Инструмент «Векторные подписи проекта» (`embedding_build`) пересобирает подписи
  идемпотентно; чат использует гибрид `BM25 + 0.25 × cosine`, при пустом векторном
  кэше — честный BM25.

### Импорт файлов (F-T1-01/02)

- `POST /api/import-files` (multipart: `file`, `projectId`, `kind=topvisor|keywords|urls|generic`)
  принимает `.csv/.tsv/.txt` до 50 МБ, кладёт файл в `UPLOAD_DIR/imports` и возвращает
  `importFileId`. Только авторизованный пользователь; путь к файлу в форму не попадает.
- В джобу передаётся `importFileId`; обработчик читает путь из `import_files`, разбирает
  строки, применяет минус-слова и `dryRun`, обновляет `rows_total/rows_ok/rows_error`.
- TopVisor: канонические позиции пишутся с `source=topvisor` и не перезаписывают
  SERP-строку; для проверки маппинга сначала запустите с `dryRun=true`.

### Яндекс.Метрика и Вебмастер (F-T1-07/17/18)

- В `.env` (не коммитится): `METRIKA_OAUTH_TOKEN`, `METRIKA_COUNTER_ID`,
  `YANDEX_WEBMASTER_TOKEN`, `YANDEX_WEBMASTER_USER_ID`, `YANDEX_WEBMASTER_HOST_ID`,
  `YANDEX_OAUTH_CLIENT_ID`. Токен для Метрики рабочий, счётчик `qegg.ru` = 95208675;
  токен Вебмастера рабочий (`user_id=161655272`, host `lapka-online.ru`).
- `traffic_sync` запрашивает дневные срезы (`ym:s:date`) и upsert'ит `traffic_daily`;
  пустые источники помечаются «н/д», а не нулями.
- Endpoint'ы Вебмастера для поисковых запросов/региона текущему токену недоступны —
  честный `unavailable`, не симуляция. GSC OAuth не подключён.

## 8. Инциденты/порядок

- Очередь встала: проверьте `worker_heartbeats`, `/readyz`; перезапустите службу,
  reclaimed-джобы вернутся в пул.
- Пролив секретов (gitleaks): немедленно ротировать ключ, добавить в REDACTED/историю;
  см. политику безопасности.
- SPOF ПК: бэкапы/escrow обязательны, UPS рекомендован (§23.9).

## 9. Обновление

- Patches: `pnpm up --latest --filter` ежемесячно; мажоры — только между фазами (§23.6).
- Раскатка: стоп → миграция (с авто-бэкапом) → старт. Проверка `/readyz`.

## 10. Аудит сайта: краулер и отчёты (§11.2, §16, §17.22)

Вертикальный срез F3 работает на живом сайте: `quick_audit` → `crawl` → `sitemap_audit` →
`report_render`. Джобы ставит `pipeline_orchestrator`, все результаты привязаны к `run_id`.

### Переменные краулера

| Переменная | По умолчанию | Смысл |
|---|---|---|
| `CRAWL_USER_AGENT` | `seo-service-crawler/0.1` | UA для страниц и `robots.txt` (группа выбирается по нему) |
| `CRAWL_MAX_DEPTH` | `5` | Глубина BFS от стартовой страницы |
| `CRAWL_TIMEOUT_MS` | `20000` | Таймаут одного запроса |
| `CRAWL_MAX_BYTES` | `2097152` | Лимит тела ответа (дальше — `truncated`, страница не парсится) |
| `REPORTS_DIR` | `./data/reports` | Куда писать CSV/Markdown (подкаталог на каждый `run_id`) |

### Что соблюдается по умолчанию

- `robots.txt` читается один раз на origin и соблюдается (longest-match `Allow`/`Disallow`,
  `*`/`$`); запрет старта → джоба падает `no_rights`, а не «пустой отчёт».
- SSRF-политика (§8) на каждом hop, включая redirect'ы: private/LAN/metadata блокируются,
  DNS-pinning — коннект только на проверенный адрес.
- Кодировка определяется до метрик (`cp1251`/`koi8-r` поддержаны).
- Только `http(s)`; обход не выходит за scope домена, дедуп по нормализованному URL.

### Отчёты

- `data/reports/<run_id>/quick_audit-pages.csv` — URL, статус, глубина, title, слова, TTFB.
- `data/reports/<run_id>/quick_audit-findings.csv` — правило, важность, URL, сообщение, data.
- `data/reports/<run_id>/quick_audit-summary.md` — сводка: скор, вклад правил, sitemap.
- Записи в `reports` (`format='csv'`, `path`). DOCX/XLSX/PDF — отдельным шагом позже.
- Результат sitemap-сверки живёт в `runs.manifest.sitemap` (своей таблицы §5.2 не даёт).

### Evidence (§7.2, §7.6)

Каждая обойдённая страница сохраняется в content-addressed storage — из неё потом
можно пересчитать правила без сети («Пересчитать» в §7.4).

- Файл: `data/evidence/<2 первых символа sha>/<sha256>.json.gz` — gzip от JSON-bundle
  (`url`, `finalUrl`, `status`, `rendered`, `charset`, `contentType`, `bytes`,
  `truncated`, `ttfbMs`, `redirects`, `headers`, `html`).
- `sha256` считается **по исходному (не сжатому) JSON**, поэтому один и тот же HTML
  даёт один и тот же ключ; файл с тем же sha не перезаписывается.
- `headers` и `redirects` проходят redaction (§8): `Set-Cookie`/`Cookie`/
  `Authorization` и секретные query-параметры не сохраняются даже внутри evidence.
- `evidence_objects`: `sha256`, `kind='page'`, `size` (байт на диске), `path`,
  `refcount`, `expires_at` (по умолчанию +90 дней). Повторный краул того же
  контента повышает `refcount`, а не создаёт файл.
- Строка `crawl_pages.evidence_ref` = sha256 evidence страницы; `findings.evidence_refs`
  ссылаются на неё же. `clearCrawlResults` снимает `refcount` при перекрауле run-а.
- Отчёт связывается с evidence через `report_evidence_refs` (`section` `pages` /
  `findings`). `reports.evidence_complete` **не выставляется кодом** — его считают
  триггеры §5.8, поэтому расхождение флага с реальным наличием данных невозможно.
- Ошибка записи evidence не убивает аудит: страница сохраняется без ссылки, а в лог
  уходит `evidence write failed` и счётчик `evidenceFailures` в `crawl finished`.

Проверка после аудита:

```sql
SELECT count(*) AS objects, sum(size) AS bytes, min(refcount), max(refcount) FROM evidence_objects;
SELECT count(*) FILTER (WHERE evidence_ref IS NOT NULL) FROM crawl_pages WHERE run_id = '<run>';
SELECT section, count(*) FROM report_evidence_refs r
  JOIN reports p ON p.id = r.report_id WHERE p.run_id = '<run>' GROUP BY section;
```

### Уборка evidence (`evidence_gc`, §7.6)

`evidence_gc` — unit-джоба service-lane: удаляет объекты, у которых истёк `expires_at`
и `refcount = 0`. Запускать вручную или по расписанию (cron/планировщик):

```bash
pnpm --filter @seo/worker exec tsx scripts/e2e-evidence-gc.ts \
  --user <admin-uuid> --workspace <workspace-uuid> \
  [--dry true] [--limit 500] [--max-bytes 21474836480]
```

- Порядок удаления — **сначала файл, потом строка**. Если процесс упадёт между
  шагами, останется строка без файла: повторный GC её доберёт и посчитает
  `filesMissing`, восстанавливать нечего.
- `refcount > 0` и неистёкший `expires_at` — не кандидаты: живой отчёт не теряет
  доказательства, пока на объект кто-то ссылается.
- Путь из БД, выходящий за корень `EVIDENCE_DIR`, не удаляется наугад —
  попадает в `warnings`.
- Отчёт прогона — в `runs.manifest.evidenceGc`: `scanned`, `deleted`, `filesRemoved`,
  `filesMissing`, `bytesFreed`, `usage` (`objects`, `bytes`, `maxBytes`, `overLimit`),
  `notes`, `warnings`. `dryRun=true` считает то же самое, но ничего не трогает.
- `usage.overLimit` — алерт по диску (по умолчанию 20 GiB, переопределяется
  `--max-bytes`/`payload.maxBytes`); GC при этом всё равно не удаляет живые объекты.
- Удаление строки срабатывает триггер §5.8: `report_evidence_refs.evidence_available`
  становится `false`, `reports.evidence_complete` пересчитывается — отчёт честно
  показывает, что данные удалены по политике хранения.
- `--limit` ограничивает пачку за прогон; если `scanned === limit`, запустите GC
  повторно (в `notes` будет явная пометка).

### Доступность для нейроботов (`ai_bot_access`, F-T1-16)

Проверяет, что `robots.txt` разрешает AI-ботам, и валиден ли `llms.txt`.

```bash
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts \
  --tool ai_bot_access --url https://www.postgresql.org/ \
  --user <admin-uuid> --workspace <workspace-uuid> [--llms true] [--probe false]
```

- Список ботов — `dictionaries(kind='ai_bots')` (последняя версия); нет строки —
  фолбэк `AI_BOTS_SEED` из `@seo/db`.
- Для каждого бота: `allowed`, правило, определившее решение (`rule`), и группа —
  своя у бота (`specific`), общая `*` (`wildcard`) или никакой (`none`).
  `unknownCount` считает только `group='none'`: это честное «бот в robots.txt не упомянут»,
  а не «разрешено по умолчанию».
- `--probe` (`fetchWithBotUa`) делает GET стартового URL с UA каждого бота: статус или
  текст ошибки попадает в `probeStatus`/`probeError`; по умолчанию выключено,
  чтобы не создавать лишнюю нагрузку на чужой сайт.
- `llms.txt` ищется на origin, валидируется по llmstxt.org (H1, сводка `>`, ссылки,
  лимит размера из `scoring_config.thresholds.llmsTxtMaxBytes`, по умолчанию 100 000 Б).
  Поле `llmsTxtCoverage` заполняется, только если в run уже есть `crawl_pages`.
- Отчёт целиком — в `runs.manifest.aiBotAccess` (своей таблицы §5.2 у tool-результата нет).

### Структура сайта (`site_structure`, F-T1-11)

Инструмент ставит `crawl` с `mode=site_structure` и дополнительно строит дерево.

```bash
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts \
  --tool site_structure --url https://www.postgresql.org/ --limit 40 \
  --user <admin-uuid> --workspace <workspace-uuid>
```

- Scope: `--scope domain|subdomain|folder`, `--subdomains true`, `--folder /docs/`
  (для `folder` путь берётся из payload или из каталога стартового URL).
- Дерево строится по `pathname` без query/fragment: `ownPages` — сколько URL легло
  на узел, `pageCount` — сколько страниц в поддереве, `folderCount` — узлы с ветками.
- Кодировка/SSRF/robots — те же, что у краула: это тот же обход, а не второй транспорт.
- Результат — `runs.manifest.siteStructure`; страницы по-прежнему в `crawl_pages`.

### SEO-теги списка URL (`seo_tags`, F-T1-10)

Выгружает Title/Description/H1 по списку адресов (≤1000), считает ширину сниппета,
находит дубли и сработавшие правила §17.22.

```bash
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts \
  --tool seo_tags \
  --urls https://site.ru/,https://site.ru/about/ \
  --generate true --template "PostgreSQL" \
  --user <admin-uuid> --workspace <workspace-uuid>
```

- Таблица строк — `manifest.seoTags.rows`: `title`/`titlePx`, `description`/`descriptionPx`,
  `h1`, `h1Count`, `status`, `error`, `issues` (id сработавших правил).
- Дубли ищутся по нормализованному значению (регистр/пробелы) и живут в
  `manifest.seoTags.duplicates`: правило §17.22 одностраничное, поэтому дубли — свойство списка.
- Findings по пустым/длинам пишутся в `findings` теми же 14 правилами, что и краул.
- `generate=true` + `template` — детерминированный генератор TDH: первая строка шаблона —
  Title, вторая (опц.) — Description; плейсхолдеры `{title}` `{description}` `{h1}` `{path}` `{host}`.
  Без шаблона строк генерации нет, в `note` прямо сказано, что нужен `template`;
  **LLM-генерация (F4) не имитируется**.
- Пустой H1 в шаблоне и выход длины за `scoring_config.thresholds` попадают в `generation.rows[].issues`.

### Технические проверки URL (`tech_checks`, F-T1-12)

Батч-проверка адресов: код ответа, TTFB, размер, redirect-цепочка по хопам,
TLS-сертификат и security-заголовки. Ставится через `kind: checks` (не `tool_run`).

```bash
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts \
  --tool tech_checks \
  --urls https://site.ru/,https://site.ru/about \
  --redirects true --ssl true --headers true \
  --user <admin-uuid> --workspace <workspace-uuid>
```

- Цепочка снимается вручную: каждый хоп — отдельный GET с `maxRedirects: 0`, поэтому
  в `manifest.techChecks.rows[].redirects` видно статус и цель каждого перехода.
  `--redirects false` — один запрос, и 301/302 остаётся результатом (метрики есть).
- TLS-поля (`authorized`, `validTo`, `daysRemaining`, `subject`, `issuer`, `protocol`)
  берутся из TLS-сокета; в отчёте `tls.issues`: просрочен, истекает ≤ `tlsWarningDays`
  (по умолчанию 30), не прошёл проверку. Для `http://` TLS нет — это не ошибка, а
  отдельный issue «HTTP без HTTPS».
- Security-заголовки: HSTS, CSP, `X-Frame-Options`, `X-Content-Type-Options`,
  `Referrer-Policy` — в `rows[].securityHeaders`, сводка отсутствующих — в
  `summary.missingHeaders`.
- Порог «медленного» TTFB — `thresholds.ttfbWarnMs` из `scoring_config` (по умолчанию 1500 мс);
  фактически применённые лимиты всегда в `manifest.techChecks.options`.
- `renderJs: true` → browser-lane: рендер через Playwright/Chrome, см. раздел «JS-рендер» ниже.
  `mode=extra_categories` (F-T2-16) честно не реализован и не имитируется.

### Текстовые анализаторы (`text_analyzer`, F-T1-08)

Тошнота, водность, частотность лемм, объём, облако, внутренняя уникальность.
Ставится как unit-джоба `text_analysis`; исходник — страница или готовый текст.

```bash
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts \
  --tool text_analyzer --url https://site.ru/page/ \
  --shingle 3 --compare true --dropStopwords true \
  --user <admin-uuid> --workspace <workspace-uuid>

# готовый текст вместо страницы
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts \
  --tool text_analyzer --text "текст для анализа" \
  --user <admin-uuid> --workspace <workspace-uuid>
```

- Формулы — только `@seo/core/text` (§17.11), обработчик их не пересчитывает:
  `classicNausea = f_max`, `academicNausea = sqrt(f_max)`, водность и заспамленность
  как доли токенов, `internalUniqueness` — по шинглам самого текста (`--shingle 3..5`).
- Пороги (`waterMax`, `nauseaMax`, `academicNauseaMax`, `spamMax`, `minInternalUniqueness`)
  берутся из `scoring_config.thresholds`; фактически применённые — в `report.thresholds`,
  флаги — в `report.flags`.
- `--dropStopwords true` влияет только на **облако** (`report.cloud`), формулы и пороги
  не трогает: иначе история метрик была бы несопоставима.
- `--compare true` — сравнение с корпусом **реальных** страниц краула этого run
  (`crawl_pages`), до 20 документов; результат в `report.corpus` (Jaccard с корпусом,
  максимум с документом, ближайший URL). Нет страниц — `corpus.note` с причиной,
  а не нули без объяснений. Для прямого `--text` сравнение не выполняется и это
  написано в `notes`.
- Не-HTML по `url` — ошибка `validation`, а не пустые метрики. `renderJs: true` — рендер страницы в browser-lane перед извлечением метрик.

### Релевантность зон (`zone_relevance`, F-T1-09)

Как запрос распределён по зонам документа и есть ли признаки переоптимизации.
Тот же unit-kind `text_analysis`, различается по `mode`.

```bash
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts \
  --tool zone_relevance --url https://site.ru/page/ \
  --queries "пластиковые окна,монтаж окон" \
  --user <admin-uuid> --workspace <workspace-uuid>
```

- Зоны: `title`, `description`, `h1`, `h2`, `body` (весь текст страницы, включая
  заголовки — разделение по DOM не выполняется, это сказано в `notes`).
- По каждому запросу: `lemmas` (без стоп-слов), `coverage` (доля лемм запроса в зоне),
  `occurrences`, `densityPct` (на 100 лемм зоны), `phraseMatch` (полное вхождение),
  `topZone`, а также признаки переоптимизации: `titleRepeats`, `h1Repeats`,
  `densityHigh` (плотность в тексте выше `zoneDensityMax`, по умолчанию 5 %).
- Пороги — из `scoring_config.thresholds`; применённые значения в `thresholds`.
- `useSerpMedian` честно игнорируется: SERP-медианы конкурентов (F-T2) не собираются,
  причина пишется в `notes` — подменять пороги «средним по выдаче» нельзя.
- Запрос из одних стоп-слов пропускается с объяснением, а не даёт нулевое покрытие.

### Лемматизация и группировка (`lemma_group`, F-T1-06)

Нормализация, дедуп, минус-слова и кластеризация фраз по маскам лемм — без SERP.
Ставится как unit-джоба `lemma`; результат — `manifest.lemmaGroup`.

```bash
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts \
  --tool lemma_group --phrases "пластиковые окна,монтаж пластиковых окон,окна под ключ" \
  --method lemma --minus "купить" \
  --project <project-uuid> \
  --user <admin-uuid> --workspace <workspace-uuid>
```

- `--method lemma`: фразы объединяются, если маска одной — подмножество маски другой
  (`окна пластиковые` / `пластиковые окна`). `--method mask`: только строгое равенство
  отсортированной маски лемм.
- `--minus` отбрасывает фразы, в которых есть **все** леммы минус-фразы; отброшенные
  попадают в `excludedByMinus`, а не исчезают молча.
- `threshold` (0..1) — порог SERP-кластеризации (F-T2); для `lemma`/`mask` он не
  применяется, и это прямо сказано в `notes`.
- `--save true` (по умолчанию) требует `--project`: результат пишется в
  `keyword_sets` (source `manual`, имя `lemma_group <дата>`) и `keywords`
  (`lemma_key` = маска кластера). Без projectId набор не создаётся, причина — в
  `save.reason`.
- Фразы из одних стоп-слов уходят в `unclustered` и в набор не пишутся.

### Работа со списками (`list_ops`, F-T1-03)

Детерминированные set-операции над строками, URL и фразами: `dedupe`, `intersect`,
`difference`, `compare`, `normalize`. Сети нет; полный результат — в файле,
в `manifest.listOps` — статистика и preview (50 строк).

```bash
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts \
  --tool list_ops --op compare \
  --left "a,b,c" --right "b,c,d" --lemmatize true \
  --user <admin-uuid> --workspace <workspace-uuid>
```

- `dedupe` сохраняет **исходное** написание первого вхождения; `normalize` отдаёт
  нормализованное представление (без кавычек/регистра для строк, без tracking-параметров
  для URL).
- Абсолютный `http(s)`-URL нормализуется: хост в нижнем регистре, tracking-параметры
  и fragment отбрасываются. **Путь остаётся регистрозависимым**: `/Page` и `/page` —
  разные ресурсы, склеивать их молча нельзя.
- `psl=true` сводит домен/URL к registrable domain по PSL; значение, которое PSL
  не распознал, остаётся строкой, попадает в `stats.invalid` и в `warnings`.
  Лемматизация для доменов не применяется.
- `lemmatize=true` — русский baseline (§17.11) и влияет только на ключ сравнения;
  сама выдача не переписывается леммами.
- `compare` помечает строки префиксами: `+` появилось справа, `-` пропало, `=`
  есть в обоих; статистика — в `stats.common/added/removed`.
- Пустые значения после trim отбрасываются (в `notes` видно, сколько), а не считаются
  дублями. Лимит — 100 000 строк на список.
- Строка в файле — одно значение; переводы строк внутри значения заменяются пробелом,
  чтобы файл остался построчным.

### Генераторы (`generators`, F-T1-15)

Пять локальных генераторов: `robots`, `sitemap`, `jsonld`, `utm`, `snippet_preview`.
Сетевых вызовов нет — на вход идёт `params`, на выход `manifest.generators`.

```bash
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts \
  --tool generators --gen robots --domain site.test \
  --allow "/" --disallow "/admin/,/search/" --sitemaps "https://site.test/sitemap.xml" \
  --user <admin-uuid> --workspace <workspace-uuid>

pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts \
  --tool generators --gen snippet_preview --domain site.ru \
  --url https://site.ru/catalog/okna/ --title "..." --description "..." \
  --user <admin-uuid> --workspace <workspace-uuid>
```

- `robots`: группы из `params.groups` (`userAgent`, `allow`, `disallow`, `crawlDelay`)
  либо одна политика `User-agent: *` из корневых `allow`/`disallow`; `sitemaps`
  принимаются только абсолютными http(s). Путь без ведущего `/` не додумывается —
  строка отбрасывается с предупреждением.
- `sitemap`: `params.urls` — строки или объекты `{loc, lastmod, changefreq, priority}`;
  URL вне `domain`, не http(s), невалидные `changefreq`/`priority` отбрасываются
  с предупреждениями, `loc` экранируется. Нет ни одного валидного URL — `validation`,
  а не пустой `<urlset>`. Лимит — 50 000 URL.
- `jsonld`: `params.type` + `params.data`. Обязательные поля известных типов
  (`Organization`, `WebSite`, `BreadcrumbList`, `Article`, `Product`, `FAQPage`,
  `LocalBusiness`) проверяются: недостающие не досочиняются — `validation`.
- `utm`: обязательны `url` (абсолютный http(s)), `source`, `medium`, `campaign`;
  `term`/`content` — по желанию. Существующие в URL `utm_*` перезаписываются,
  остальные query-параметры сохраняются.
- `snippet_preview`: `title`/`description` обрезаются по пиксельной ширине
  (`scoring_config.thresholds.titleMaxPx` / `descriptionMaxPx`, дефолты 580/990)
  с многоточием; исходная ширина и флаги `titleTruncated`/`titleTooLong` — в отчёте.
  Крошки берутся из `params.breadcrumbs`, а если их нет — из pathname с пометкой
  в `notes` (подписи не нормализуются).

### SERP: позиции и ТОП-URL (`serp_position_check` / `serp_top`, F-T2-01/02)

Сбор идёт через `@seo/serp`: `cloud` (Yandex Search API v2) или `browser`
(Playwright, ещё не реализован). Google — только browser. Метод фиксируется при
постановке run (`method` в форме/`--method` в e2e), в отчёте и `serp_cache.method`.

Ключи cloud (в `.env`, не коммитить):

```
YANDEX_SEARCH_API_KEY=...
YANDEX_FOLDER_ID=...
```

Без ключа `cloud` честно отдаёт `source_unavailable`; `browser` — `engine_unavailable`.
Фикстуры для e2e/тестов включаются только явным файлом:

```
SERP_FIXTURE_FILE=apps/worker/scripts/fixtures/serp-sample.json
```

Провайдер в таком прогоне помечается `fixture:*`, поэтому строки отличимы от
живого сбора. Формат файла — объект `"engine|region|device|query": { organic, features }`;
дополнительно поддерживаются ключ `"engine|query"` и `"*"` (fallback).

```powershell
# worker должен быть запущен с SERP_FIXTURE_FILE
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts `
  --tool serp_position_check --queries "seo audit" --domain example.com `
  --region 213 --device desktop --engine yandex --method cloud --depth 10 `
  --project <project-uuid> --user <admin-uuid> --workspace <workspace-uuid>

pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts `
  --tool serp_top --queries "seo audit" --region 213 --device desktop `
  --engine yandex --method cloud --depth 10 `
  --user <admin-uuid> --workspace <workspace-uuid>
```

Что попадает куда:

- `manifest.serp` — массив unit-отчётов: `status` (`found`/`not_found`/`unavailable`),
  `organicPosition` (1-based, null для not_found), `ourUrls`, `cannibalization`,
  `cached`, `depthChecked`, `features`, `organic`.
- `serp_cache` — выдача на 24ч; повторный запуск с теми же ключами даёт
  `cached: true` и не делает новый запрос.
- `positions(source=serp)` — только для `serp_position_check` при наличии
  `projectId`/домена проекта. Каноническую позицию TopVisor SERP не затирает.

Режим `mode=tracked_keywords` (мониторинг) берёт фразы из `keyword_sets` проекта,
а домен — из `projects.domain`.

### Анализ ТОП-10 по показателям (`serp_metrics`, F-T2-03)

Тот же kind `serp_collect`, но `payload.mode = "serp_metrics"`. Выдача берётся из
кэша (или собирается как обычно), затем каждый URL из organic TOP-10 читается
одним GET (краул-lite: без рендера JS и без обхода). Результат —
`manifest.serpMetrics`:

```powershell
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts `
  --tool serp_metrics --queries "postgresql" `
  --region 213 --device desktop --engine yandex --method cloud `
  --project <project-uuid> --user <admin-uuid> --workspace <workspace-uuid>
```

- `queries[]` — по фразе: `rows[]` (домен, позиция, `ours`, title/description и их
  ширина в px, H1, объём, schema.org, TTFB, коммерческие сигналы, `issues`,
  `error`), `medians`, `our` (наш лучший URL), `checked`/`failed`/`skipped`.
- Медианы считаются **только по реально прочитанным страницам**; недоступная
  страница остаётся строкой с `error` и в медианы не попадает. `schemaCoverage` —
  доля прочитанных страниц со schema.org.
- Бюджет — 100 страниц на unit-джобу (`SERP_METRICS_LIMITS.maxPages`); лишние URL
  попадают в `skipped` и в `notes`, а не молча теряются.
- Если нашего домена нет в organic TOP-10, это `notes`-запись, а не ошибка.
- Домен берётся из `payload.domain` или `projects.domain`; без него — `validation`.

### Конкуренты: discovery и SoV (`competitors_discovery`, F-T2-04)

Инструмент собирает выдачу по списку фраз и агрегирует её по доменам за один
unit-джоб (разбивать по фразам нельзя: `queries_seen`/SoV/Jaccard считаются по
объединению).

```powershell
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts `
  --tool competitors_discovery --queries "seo audit,seo services,seo pricing" `
  --region 213 --device desktop --engine yandex --method cloud `
  --project <project-uuid> --user <admin-uuid> --workspace <workspace-uuid>
```

Результат — `manifest.competitors`:

- `candidates[]` — домены с `queries_seen ≥ 2`: `top3Count`/`top10Count`/`top50Count`,
  `weightedVisibility` (`V(d) = Σ freq_q × 1/log2(pos+1)`), `sov`,
  `closeness` (Jaccard), `coVisibility`, `siteType`, `directCompetitor`,
  `bestPosition`, `queries`, `urls`.
- `belowThreshold[]` — домены ниже порога; в БД не пишутся, но видны в отчёте.
- `ourQueries` — фразы, где наш домен вообще есть в выдаче (база для closeness).
- `tracked` — подтверждённые человеком конкуренты из `project_competitors`,
  `trackedSetHash` — sha256 их отсортированного набора (для сравнимости снимков).
- `frequencyWeight: 1` и запись в `notes`: частот Wordstat в прогоне нет, вес
  каждой фразы = 1 (§17.14). Подставлять «оценку частотности» нельзя.
- `error` — только когда выдача недоступна по **всем** фразам; частичный отказ
  виден в `unavailable` и `notes`.

Побочные записи: `competitor_positions` (source=serp, по строке на фразу×домен),
`competitor_candidates` (status всегда `candidate`), `competitor_snapshots`
(снимок видимости на дату с `tracked_set_hash`).

**Кандидат не становится конкурентом автоматически.** Подтверждение — ручное
действие человека (`project_competitors`); discovery только предлагает.

### Индексация: проверка и отправка (`index_check` / `index_submit`, F-T2-05)

Проверка статуса — своя страница через API, чужая/без прав — через `site:`:

```powershell
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts `
  --tool index_check --urls "https://example.com/,https://example.com/missing" `
  --source serp_site --method cloud `
  --project <project-uuid> --user <admin-uuid> --workspace <workspace-uuid>
```

- `source=gsc_inspection` — авторитетно (`PASS`→`indexed`, `FAIL`→`not_indexed`,
  остальное→`unknown`). Нужны `GSC_ACCESS_TOKEN` и `GSC_SITE_URL` (по умолчанию
  `sc-domain:<домен проекта>`), иначе — `no_rights`.
- `source=webmaster` — честный `unknown`: Вебмастер API отдаёт только агрегаты,
  статуса конкретного URL в нём нет. Это не сбой.
- `source=serp_site` — `site:<url>` с `approximate: true`. Найденный URL доказывает
  индексацию, отсутствие — нет (`unknown`).
- Чужой домен при `gsc_inspection`/`webmaster` → `no_rights` **без** запроса:
  платный SERP без сметы не тратится.

Отправка на переобход:

```powershell
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts `
  --tool index_submit --urls "https://example.com/" --channel indexnow `
  --project <project-uuid> --user <admin-uuid> --workspace <workspace-uuid>
```

- `channel=indexnow` — требует `INDEXNOW_KEY` и рабочий key-файл
  `https://<host>/<key>.txt` на **каждом** хосте отправки; без него — `no_rights`,
  ни одного запроса в IndexNow.
- `channel=webmaster` — квота 300 URL/сутки проверяется **до** отправки;
  превышение → `provider_budget_exhausted`, частичной отправки нет. Нужны
  `YANDEX_WEBMASTER_TOKEN`, `YANDEX_WEBMASTER_USER_ID`, `YANDEX_WEBMASTER_HOST_ID`.
- `channel=gsc` — честный `no_rights`: Google Indexing API разрешён только для
  jobPosting/livestream (§28.20); обычные URL — через sitemap и GSC.

Результат проверки — `manifest.indexCheck` (`rows[]` с `status`/`approximate`/
`detail`, счётчики, `persisted`); строки пишутся в `index_checks` (append-only,
история сохраняется). Результат отправки — `manifest.indexSubmit` (`submitted`/
`refused`/`failed`, `batches`, `keyLocation`).

### Массовый анализ доменов (`bulk_site_analysis`, F-T2-06)

```powershell
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts `
  --tool bulk_site_analysis `
  --domains "https://example.com/,www.postgresql.org" `
  --checks "domain_facts,ssl,mirrors,index" `
  --user <admin-uuid> --workspace <workspace-uuid>
```

- `domain_facts` — RDAP (дата регистрации) и Wayback (первая копия). Оба
  источника бесплатные и публичные; недоступность даёт `null` + причину.
- `ssl` — реальный TLS-сокет: `authorized=true/false`, отсутствие TLS — `null`.
- `index` — `site:<domain>` (оценка, не подтверждение). Тратит SERP-кредиты,
  бюджет ограничен; в смете инструмента это отдельная строка.
- `mirrors` — `domain` / `www.domain`; главное зеркало — по финальному URL.
- **ИКС — «н/д».** Публичного API нет (§11.10), значение не симулируется:
  `iks=null` и пометка в `notes`.

Результат — `manifest.domainFacts`: `rows[]` (`ssl`, `whoisCreated`,
`firstIndexedHint`, `indexHint`, `mirror`, `errors`), `degraded`, `persisted`.
Строки пишутся в `domain_facts` (upsert: `null` не затирает известное),
зеркала — в `mirrors_cache`.

### Каннибализация и перелинковка (`cannibalization`, F-T2-07)

Инструмент не ходит в сеть: он читает срезы `positions`, назначенные
`keyword_targets` и граф последнего краула. Поэтому смета — 0 кредитов.

```powershell
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts `
  --tool cannibalization --project <project-uuid> --window-days 28 `
  --user <admin-uuid> --workspace <workspace-uuid>
```

Признаки (§17.15):

- `multi_url` — на последнем срезе в ТОП-10 больше одного нашего URL;
- `ranking_switch` — `ranking_url` менялся ≥3 раз за окно;
- `multi_target` — на запрос назначено больше одного target.

Результат — `manifest.cannibalization`: `conflicts[]` (kind/severity/urls/dates/
detail), `counts`, `todo` (задачи `todo_tasks`), `linking` (PageRank, orphans,
анкоры, рекомендации `from → to → anchor`), `notes`.

Перелинковка строится только при наличии краула: без графа `linking=null` с
пометкой в `notes` — рекомендации не выдумываются. Анкор — реальный заголовок
страницы или последний сегмент пути.

### Кластеризация по ТОП (`cluster_by_top`, F-T2-08)

Инструмент работает по набору фраз: `keywordSetId` разрешается до постановки
запуска, чтобы посчитать смету (1 кредит `serp.query` на фразу набора).

```powershell
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts `
  --tool cluster_by_top --project <project-uuid> `
  --keyword-set <set-uuid> --region 213 `
  --cluster-method soft --threshold 3 --depth 10 `
  --user <admin-uuid> --workspace <workspace-uuid>
```

Как считается:

- `soft` — фразы в одном кластере, если пересечение TOP-`depth` ≥ `threshold`;
  `hard` дополнительно требует общий TOP-1. `threshold` зажимается в 1..10,
  `depth` — в 10..100.
- Выдача идёт через кэш 24ч; повторный прогон не делает новых запросов
  (`cached` в отчёте).
- Лидер кластера — по частоте Wordstat (глобальный кэш, без `project_id`);
  без частот — алфавитный tie-break, это видно в `notes`.
- Фразы, по которым выдача недоступна, попадают в `unclustered`, а отчёт
  становится `partial`. Если недоступны все фразы — честная ошибка
  `source_unavailable`, кластеры не пишутся.

Результат — `manifest.clusterByTop`: `clusters[]` (leader/mainUrl/frequency/
keywordIds/phrases), `unclustered`, `status`, `cached`, `unavailable`,
`persisted`, `notes`. В БД: `clusters` (строка на кластер; bucket `unclustered` —
отдельная строка с `threshold=null` и `status=partial`) и `cluster_items`
(`clustered`/`unclustered`). Повторный прогон заменяет прошлый результат той же
комбинации `(project, set, method, region, engine)`, дублей не появляется.

### Анализ спроса (`query_analysis`, F-T2-09)

Метрики по фразам: интент, коммерциализация, конкурентность, геозависимость,
локализация и тематический словарь. Фразы берутся из `phrases` или из набора
`keywordSetId`; смета — 1 кредит `serp.query` на фразу и регион.

```powershell
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts `
  --tool query_analysis --project <project-uuid> `
  --keyword-set <set-uuid> --region 213 --compare-region 2 `
  --user <admin-uuid> --workspace <workspace-uuid>
```

- Интент — правило-эвристика по маркерам (`transactional` > `commercial` >
  `navigational` > `informational`). `useLlmFallback` отклоняется: LLM-ответ
  нечем проверить, поэтому флаг возвращает ошибку входа.
- Коммерциализация — `0.6 × доля коммерческих сниппетов TOP + 0.4 × реклама`
  (реклама нормируется по 3 блокам). Считается по выдаче основного региона.
- Конкурентность/геозависимость/локализация требуют `--compare-region`: это
  overlap TOP-10 двух регионов (§17.2). Без второго региона поля `null`, а
  причина — в `notes`.
- Сезонность не считается: динамики Wordstat по месяцам в системе нет.
- Выдача недоступна по всем фразам — `source_unavailable`; частично — метрики
  по фразе `null` и `completeness < 1`.

Результат — `manifest.queryAnalysis`: `rows[]` (`intent`, `commerciality`,
`competition`, `competitionLevel`, `overlap`, `geoDependence`, `localization`,
`themeWords`, `frequency`, `regions`), `analysed`, `unavailable`, `cached`,
`seasonality` (всегда `null`), `persisted`, `notes`. Метрики пишутся в
`query_metrics` (upsert по `keyword_id` + `region`) только для фраз, найденных
в наборе: таблица ссылается на `keywords.id`.

### Семантика конкурента (`competitor_semantics`, F-T2-10)

Инструмент обходит сайт конкурента и собирает кандидаты фраз из его заголовков,
`H1` и текстов ссылок. Лимит страниц — 50..500 (по умолчанию 300), смета —
0.1 кредита `crawl.page` за страницу лимита.

```powershell
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts `
  --tool competitor_semantics --project <project-uuid> `
  --domain www.postgresql.org --limit 100 --region 213 `
  --user <admin-uuid> --workspace <workspace-uuid>
```

- Страницы конкурента **не** пишутся в `crawl_pages`/`crawl_links`: это чужой
  сайт, его страницы не должны попадать в наши отчёты и находки.
- Кандидаты — n-граммы 2–3 слова по леммам (разные падежи склеиваются),
  минимум на двух страницах. `--minus` (через запятую) фильтрует по леммам.
- Частоты — только из кэша `wordstat_results`: сбор вынесен в отдельный инструмент
  `wordstat_collect`, поэтому при отсутствии данных `frequency=null`.
  `collectWordstat` внутри этого инструмента отклоняется.
- Связанные запросы всегда `related.status=unavailable` с причиной: провайдера
  подсказок/related в системе нет.
- `--save-as-set` сохраняет кандидатов набором фраз (источник `competitor`);
  без флага наборы не создаются.

Результат — `manifest.competitorSemantics`: `candidates[]` (`phrase`, `lemmaKey`,
`size`, `pageCount`, `occurrences`, `sources`, `frequency`), `pagesFetched`,
`htmlPages`, `limitReached`, `errors`, `blockedByRobots`, `filteredOut`,
`related`, `savedSetId`, `notes`. robots-запрет → `no_rights`, полное
отсутствие HTML-страниц → `source_unavailable`.

### Оценка оптимизации URL×запрос (`optimization_score`, F-T2-11)

Инструмент считает per-page скор под запрос и, по желанию, сравнивает покрытие
и объём с медианой ТОП-10. Смета — 0.1 кредита `tech.url` за пару; при
`--serpMedian true` добавляется 1 кредит `serp.query` за пару.

```powershell
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts `
  --tool optimization_score --project <project-uuid> `
  --url https://www.postgresql.org/ --query "postgresql documentation" `
  --serpMedian false --user <admin-uuid> --workspace <workspace-uuid>
```

- `--pairs "url1|query1,url2|query2"` задаёт несколько пар; без него берётся
  `--url` + `--query`.
- `--serpMedian false` — только абсолютные пороги, без запроса к SERP.
  `true` (по умолчанию) собирает TOP-10 и читает страницы; недоступная выдача
  или страницы дают `medians=null` и пометку в `notes`, а не нули.
- `--region`, `--device`, `--engine` — параметры выдачи; Google в service-lane
  честно отказывает `engine_unavailable` (нужен browser-lane).
- Скор пишется в `scores(kind=optimization, scope=page, url)`; находки — теми же
  14 правилами §17.22. `renderJs: true` уходит в browser-lane и рендерит страницу
  через Playwright/Chrome, не падая.

Результат — `manifest.optimizationScore`: `rows[]` (`url`, `query`, `score`,
`relevance`, `technical`, `rulePenalty`, `components`, `recommendations`,
`medians`, `serp`, `findings`, `notes`), `pairs`, `scored`, `failed`,
`medianPages`, `notes`.

### ТЗ на SEO-копирайтинг (`copywriting_brief`, F-T2-12)

Инструмент собирает ТОП-10 по каждому запросу, читает страницы выдачи
(краул-lite, один GET на URL) и отдаёт ТЗ: термины по tf-idf, структуру H2,
рекомендуемый объём и подсветки из сниппетов. Смета — 1 кредит `serp.query`
за запрос + 0.1 `crawl.page` × 100 страниц на джобу.

```powershell
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts `
  --tool copywriting_brief --project <project-uuid> `
  --queries "postgresql documentation,postgresql backup" `
  --our-url https://www.postgresql.org/docs/ `
  --user <admin-uuid> --workspace <workspace-uuid>
```

- `--queries "a,b"` (или `--query "..."`) — до 10 запросов; `--depth` — глубина
  ТОП (по умолчанию 10).
- `--our-url` опционален: без него колонка «У нас /1000» и `underused` остаются
  `null`. Если наша страница не читается, это тоже пометка в `notes`, а не ноль.
- Порог терминов — `coverage ≥ 40%` ТОП, кластеров H2 — `≥ 30%`, объём —
  медиана ТОП ±20%. Недоступная выдача или непрочитанные страницы помечаются;
  если не прочитано ни одной страницы — `source_unavailable`.
- Google в service-lane — `engine_unavailable`; `renderJs: true` — рендер в browser-lane
  (browser-lane не реализован).

Результат — `manifest.copywritingBrief`: `queries[]` (`query`, `serp`,
`documents`, `volume`, `headings`, `terms`, `highlights`, `notes`), `ourUrl`,
`document` (`format=docx`, `path`, `bytes`), `notes`. Файл
`REPORTS_DIR/<run_id>/copywriting-brief.docx` дополнительно регистрируется
в `reports(format=docx)`; документ детерминирован (фиксированные даты ZIP),
поэтому его можно сверять побайтно.

### Очистка HTML (`html_editor`, F-T2-13)

Инструмент принимает HTML (включая вставку из Word) или текст и отдаёт
разметку, прошедшую whitelist тегов и атрибутов. Сети нет, кредитов 0.

```powershell
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts `
  --tool html_editor --project <project-uuid> `
  --html-file C:\Temp\opencode\html-editor-input.html `
  --user <admin-uuid> --workspace <workspace-uuid>
```

- `--html "<p>…</p>"` или `--html-file <путь>` — входная разметка; `--text "..."`
  — чистый текст (экранируется, абзацы по пустой строке). `--html` и `--text`
  одновременно — ошибка валидации.
- `--url` опционален и только подписывает результат; страница не читается.
- Разрешены `p`, `h1`–`h6`, списки, таблицы, `a`, `img`, `strong`/`em`, `code`
  и т.п.; атрибуты — `href`/`src`/`alt`/`title`/`colspan`/`aria-*`. `on*`,
  `style`, `class`, `javascript:`/`data:` вырезаются.
- `script`/`style`/`iframe`/`svg`/`math` удаляются вместе с содержимым;
  незнакомые теги (`o:p` из Word) разворачиваются — текст остаётся.

Результат — `manifest.htmlEditor`: `html` (очищенная разметка), `mode`,
`changed`, `inputBytes`/`outputBytes`, `removedTags[]`, `removedAttributes[]`,
`blockedUrls[]`, `notes`. Отдельных таблиц в БД нет: результат run-scoped.

### Доп. аудит-категории (`extra_audit_categories`, F-T2-16)

Статический аудит a11y / perf / hreflang по HTML **уже выполненного** краула:
сети нет, кредитов 0, evidence читается из CAS прогона-источника.

```powershell
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts `
  --tool extra_audit_categories --project <project-uuid> `
  --run <crawl-run-uuid> --categories a11y,perf,hreflang `
  --user <admin-uuid> --workspace <workspace-uuid> --timeout 900
```

- `--run` — прогон краула, чьи `crawl_pages.evidence_ref` разбираются. Без него
  берётся run самого tool-запуска, и шаг честно упадёт `dependency_failed`:
  «нет страниц» — это не «всё хорошо».
- `--categories` — подмножество `a11y`, `perf`, `hreflang`; по умолчанию все три.
- Findings пишутся в **свой** run (`tool_run`), а не в прогон краула: аудит —
  отдельная работа со своим следом.
- Скор есть только у `a11y` и `perf` (схема §5.2 не знает `kind=hreflang`).
  Формула — доля пройденных проверок «правило × страница», а не §17.17: на
  a11y/perf проблемы есть почти у каждой страницы, и нормировка §17.17 даёт
  стабильный 0. В `scores.breakdown` лежат `totalChecks`/`failedChecks`.
- Что не проверяется — в `manifest.extraAudit.notes`: контраст (WCAG 1.4.3,
  нужен рендер), полевые LCP/CLS/INP (нужен PSI-ключ), взаимность hreflang.
- Пропуски считаются отдельно: 4xx/5xx (`skippedNonHtml`), PDF и прочее
  не-HTML (`skippedForeignContent`), нечитаемый evidence (`skippedUnreadable`),
  отсутствие evidence (`skippedNoEvidence`).

### Фильтры Яндекса (`yandex_filters`, F-T2-17)

Панель признаков по уже собранным данным: трафик — `traffic_daily` (Метрика),
показы — `webmaster_daily`, текст — evidence последнего краула проекта, ИКС —
`domain_facts`. Сети нет, кредитов 0.

```powershell
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts `
  --tool yandex_filters --project <project-uuid> `
  --period-days 28 `
  --user <admin-uuid> --workspace <workspace-uuid> --timeout 600
```

- `--period-days` — 7…365, по умолчанию 28. `--urls a,b` сужает проверку до
  конкретных адресов; без него панель считается по сайту целиком.
- Вердикт всегда «признаки X (уверенность N%)» либо «недостаточно данных».
  Слова «фильтр применён» в отчёте нет: это панель признаков, а не диагноз.
- База трафика и показов — медиана 4 недель **по дням недели**: сравнивать
  сумму периода с прошлой суммой нельзя, в периоде разное число выходных.
  YoY включается только при истории ≥ 12 месяцев (те же даты год назад).
- Порог §17.4: меньше 100 визитов в неделю — сигнал не считается
  (`insufficient_data`), а не «падение».
- `confidence` — взвешенная сумма по **проверенным** признакам, поэтому рядом
  всегда лежит `coverage`. Ниже 40% покрытия вердикт не выдаётся.
- Текстовые признаки считаются только по русскоязычным страницам: метрики
  §17.11 (стоп-слова, лемматизация) русские, на английском тексте они дают
  ложный «ББ-текст» (частые `the`/`of` превращаются в тошноту). Язык
  определяется по `html lang` и доле кириллицы; остальные страницы попадают
  в `pages.skippedForeignLang`.
- Переоптимизация без ТОП-10 не оценивается (`unavailable`): плотность не с
  чем сравнивать. Выпадение из выдачи — тоже `unavailable`, пока нет
  SERP-провайдера.
- Дедуп 7 дней: если по этой же цели (сайт или URL) проверка была меньше
  недели назад, она переиспользуется (`deduped: true`), новая строка в
  `filter_checks` не пишется.
- Результат: `manifest.filters`, `filter_checks` (append-only), до 3 задач в
  `todo_tasks` по сработавшим признакам с силой ≥ 0.5.

### Нейро-проверка (`neuro_spot_check`, F-T2-18)

Разовый spot-check появляемости сайта/бренда в нейроответах шести движков
(§13.1): Яндекс Нейро, Google AI Overview, ChatGPT, Perplexity, DeepSeek, Qwen.

```powershell
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts `
  --tool neuro_spot_check --project <project-uuid> `
  --engines yandex,perplexity `
  --prompts "кто делает seo в Москве,лучшие агентства" `
  --region 213 --lang ru `
  --user <admin-uuid> --workspace <workspace-uuid> --timeout 1200
```

- **Нужны живые сессии.** Перед запуском создайте нейро-сессию в Admin UI
  (`browser_sessions`, `purpose=neuro`, `engine=<движок>`). Без сессии запуск
  падает с `session_missing` (кредиты возвращаются) — выдумывать ответ нельзя.
- **Нужен `playwright-core`.** Пакет подключается динамически: если его нет,
  проверки получают `unavailable` с инструкцией, а не падают при импорте.
  Живой браузер идёт headed persistent profile из `browser_sessions`; прокси не
  используются (§28.15).
- `--prompts a,b` — до 20 промптов на движок; `--prompt-set <uuid>` берёт
  набор из БД. Без набора промпты складываются в набор проекта `ad-hoc`.
- `--engines` — до 6 движков. Для каждого резолвится своя сессия
  (`project` → `workspace`, обратного fallback нет).
- Pacing 20–60 с между запросами, растёт после отказа: движки не любят
  пачки запросов, а капча обнуляет весь запуск.
- Статусы `login_required`, `captcha`, `unavailable`, `no_answer` пишутся в
  `ai_checks` и видны в `manifest.neuroCheck`, но запуск не роняют. В метрики
  (доля упоминаний, доля цитирований, средняя позиция источника) входят только
  `ok`; при нуле `ok` — `null` («н/д»), а не 0%.
- Упоминания считаются по леммам: «Аврора» и «Аврору» — одно упоминание.
  Evidence: `neuro_answer` (html + text + links) и `neuro_screenshot` (PNG).
- Кредиты: 2 за проверку (`neuro.check`), то есть `движки × промпты`.
- **browser-worker требует `BROWSER_VOLUME_ENCRYPTED=1`** (§28.42): без него
  воркер падает на старте, а джобы остаются в `queued`. Флаг ставится после
  принятия риска `profile_encryption_risk`; на локальном стенде профили лежат
  в `C:\Temp`.
- **Кириллица в `--prompts` под PowerShell 5.1** ломается, если `.ps1` сохранён
  без BOM: аргументы приходят mojibake и попадают в `neuro_prompts`. Сохраняйте
  скрипт в UTF-8 **с BOM** (`[System.IO.File]::WriteAllText($p,$c,(New-Object
  System.Text.UTF8Encoding($true)))`) либо передавайте набор через
  `--prompt-set`.

### Нейро-мониторинг (`neuro_monitoring`, F-T2-19)

Регулярный сценарий: `neuro_check` (проверки) → `neuro_aggregate` (пересчёт
базы за дату) → отчёт «Нейро-видимость». Проверки идут в browser-lane, агрегат
и отчёт — сервисные (кредитов не тратят).

```powershell
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts `
  --tool neuro_monitoring --project <project-uuid> `
  --prompt-set <set-uuid> --engines yandex,perplexity `
  --region 213 --user <admin-uuid> --workspace <workspace-uuid> --timeout 1800
```

- **Агрегат считает только `ok`.** `login_required`, `captcha`, `unavailable`,
  `no_answer` — это отсутствие данных, а не ноль упоминаний. Если за дату нет
  ни одной успешной проверки, метрики — `null` («н/д»), а не 0.
- **GEO Rank проектно-локален**: цитирования нашего домена / максимум
  цитирований в базе этого проекта за 180 дней × 100 (§13.9). Сравнивать
  значения между проектами нельзя — это записано в `notes`.
- **Идемпотентность**: UNIQUE `(project_id, set_id, engine, date)` в
  `neuro_metrics_daily`; повторный расчёт за ту же дату перезаписывает строку.
  Пересчитать можно отдельным `neuro_aggregate` с `payload.date`.
- **Динамика** считается к предыдущему агрегату того же набора. Если набор
  отслеживаемых («домен + конкуренты», `trackedSetHash`) изменился, динамика
  честно `null` с пометкой — сравнивать несравнимое нельзя.
- **Отчёт** `reportKind: neuro_monitoring` пишет `neuro_monitoring-metrics.csv`
  и `neuro_monitoring-summary.md`; пустая база не роняет отчёт, а помечается
  «данных для метрик нет».
- **Health-check сессий** (`neuro_session_health`, browser-lane) открывает точку
  входа без отправки промпта. Если `playwright-core` не установлен, статусы
  сессий не меняются: отказ окружения — не доказательство выхода из аккаунта.
  Статус понижается только по `login_required`/`captcha`.
- Применить миграцию F-T2-19: `pnpm --filter @seo/db migrate` (создаёт UNIQUE
  `neuro_metrics_daily_uq`; runner делает авто-бэкап).

### Мониторинг (`monitoring`, F-T2-20)

Регулярная сводка проекта: `traffic` → `positions` (SERP) → `index` → `filters`
→ `monitoring_aggregate` → отчёт. Агрегат и отчёт сервисные (0 кредитов);
SERP-шаг может идти в cloud/browser по `method`.

```powershell
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts `
  --tool monitoring --project <project-uuid> --period 28 `
  --user <admin-uuid> --workspace <workspace-uuid> --timeout 1800
```

- **Агрегат — только чтение.** Он собирает `manifest.monitoring` из
  `traffic_daily`, `webmaster_daily`, `position_snapshots`, `filter_checks`,
  `neuro_metrics_daily` и манифеста прогона. Отчёт читает **только** снапшот:
  нет снапшота — `validation`.
- **Честное «н/д».** Клиента Метрики в сервисе нет: шаг `traffic` пишет
  `manifest.trafficSync` со `status: "unavailable"` и пометками, а отчёт
  показывает «н/д», а не нулевой трафик. То же для пустого Вебмастера.
- **Индексация по целям.** `index` работает в `mode: "tracked_urls"` и берёт URL
  из `keyword_targets` проекта. Нет целей — пустой отчёт с пометкой, шаг не падает.
- **SERP — partial degradation.** Шаг ставится с `partialOk: true`: полный отказ
  источника логируется и попадает в `notes`, сценарий продолжается (§12.4).
- **Отчёт**: `<run>/monitoring.xlsx` (Сводка, Позиции, Трафик, Вебмастер,
  Индексация, Фильтры, Нейро), `monitoring-positions.csv`, `monitoring-summary.md`.

### SEO-теги по запросу (`seo_tags_by_query`, F-T2-21)

Пайплайн `serp` → `tags` → `report`: SERP-выдача по запросам, затем проверка
тегов по полученным URL.

```powershell
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts `
  --tool seo_tags_by_query --project <project-uuid> `
  --queries "купить котёл,котёл цена" --region 213 --depth 10 `
  --user <admin-uuid> --workspace <workspace-uuid> --timeout 1200
```

- URL для `seo_tags` берутся из `manifest.serp` (`organic`), дедуп по
  `urlDedupKey`, порядок выдачи сохраняется (`urlsFromStep`).
- Пустая выдача SERP — `completeness: 0` и пометка «SERP-шаг не дал URL», а не
  ошибка и не «всё хорошо». Явно переданный пустой список URL по-прежнему
  `validation`.
- Без ключа Yandex Cloud Search API SERP даёт `source_unavailable`; сценарий
  завершается с пустым отчётом тегов и пометкой.
- Отчёт: `<run>/seo_tags.xlsx` (Теги, Дубли, Находки), `seo_tags.csv`,
  `seo_tags-summary.md`.

### SEO-статья и GEO-материалы (`seo_article` / `geo_materials`, F-T3-03)

Два инструмента одного сервисного kind `content_generate` (0.0 браузера, один
вызов LLM): статья и пакет GEO/AEO-материалов. Оба возвращают `.docx`.

```powershell
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts `
  --tool seo_article --project <project-uuid> `
  --topic "продвижение сайта в Москве" --brand "SEO-center" `
  --semantic-core "продвижение сайта,seo москва,seo агентство" `
  --word-count 1500 --wordstat true `
  --user <admin-uuid> --workspace <workspace-uuid> --timeout 1200
```

Для GEO те же флаги плюс `--count 5 --engines "chatgpt,perplexity"` и
`--prompts "промпт1,промпт2"` (необязательно).

- **Входы.** `--topic` обязателен; `--brand` (по умолчанию `Example`),
  `--region`, `--semantic-core`, `--wordstat`. Для статьи: `--article-type`
  (`informational`/`commercial`), `--word-count` (1200–6000), `--tone`.
- **Wordstat не собирается внутри рубрики.** При `--wordstat true` частоты читаются
  из глобального кэша (`wordstat_results`, ключ `phrase+region`); сбор делает отдельный
  инструмент `wordstat_collect`. Нет данных — пометка «частотность недоступна»,
  материал строится без неё; кредитов за Wordstat нет.
- **Кредиты:** один логический вызов LLM = `llm.call` ×1 = 5. Кэш-хит кредитов
  не тратит.
- **Кэш:** `llm_cache`, `scope=client`, ключ
  `(project_id, input_hash, prompt_version, model)`. `PROMPT_VERSION` сейчас
  `content.v2`; правка промпта или схемы обязана поднимать версию. Хэш
  нормализует порядок/регистр семядра и промптов, но учитывает частотность.
- **Деградация (§9.6, §28.8):** нет `LLM_API_KEY`/`LLM_BASE_URL`, ошибка
  провайдера или невалидный ответ после ретраев — `manifest.content.status =
  "unavailable"`, `completeness: 0`, причина в `reason`/`notes`; `.docx` не
  создаётся. Это не падение прогона.
- **Reasoning-модели.** При `finish_reason=length` и пустом `content` шаг
  честно пишет `provider_unavailable` — лимит `max_tokens` мал для
  рассуждения. Сейчас запас: статья `min(32000, max(16000, wordCount×6))`,
  GEO 16000, таймаут 300 с.
- **Схема ответа.** Раздел статьи без абзаца и без списка считается невалидным
  (это оглавление, а не статья), провайдер переспрашивается. Точная JSON-форма
  перечислена в системном промпте — structured output у провайдера выключен.
- **Отчёты:** `<run>/seo-article.docx` (`template=seo_article`) или
  `<run>/geo-materials.docx` (`template=geo_materials`), `format=docx`;
  метаданные, структура, FAQ/ключевые фразы либо темы/промпты/цитируемый блок и
  `llms.txt`-фрагмент; `manifest.content` содержит полный ответ и путь к файлу.

### Метатеги по семантике (`seo_metatags`, F-T3-05)

Title и description по кластерам семантического ядра. Отдельный сервисный kind
`meta_tag_edit` (0.0 браузера, один вызов LLM), результат — CSV.

```powershell
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts `
  --tool seo_metatags --project <project-uuid> `
  --brand "SEO-center" `
  --pages "https://site.test/|запрос1,запрос2;https://site.test/about|о компании" `
  --wordstat true --user <admin-uuid> --workspace <workspace-uuid> --timeout 600
```

- **Входы.** `--pages` — страницы через `;`, внутри каждая
  `url|кластер|title|description` (title/description необязательны — честный
  `null`); без `--pages` — одна страница из `--url` + `--queries`. Также
  `--brand`, `--region`, `--wordstat`, `--tone`.
- **Частотность только из кэша.** `--wordstat true` читает глобальный кэш
  `wordstat_results`; наполняет его отдельный инструмент `wordstat_collect` в
  browser-lane. Пустой кэш — пометка «данных нет», запросы не ранжируются по
  несуществующей частоте.
- **Честность (§28).** Каждая страница из входа покрывается ровно один раз и в
  порядке входа; если модель пропустила URL, `newTitle/newDescription = null`
  + пометка «рубрика не вернула» — метатеги не выдумываются.
- **Кэш:** `llm_cache`, `scope=client`, ключ
  `(project_id, input_hash, prompt_version=metatags.v1, model)`; рубрика
  требует `projectId`.
- **Деградация (§9.6, §28.8):** нет провайдера или ошибка LLM (например,
  HTTP 402 без баланса — EXT-09) → `manifest.metatags.status = "unavailable"`,
  `completeness: 0`, причина в `reason`; CSV не создаётся.
- **Отчёт:** `<run>/meta-tags.csv` (`template=meta_tag_edit`, `format=csv`),
  полный ответ — `manifest.metatags`.

### Темы для статей (`seo_topics`, F-T3-03)

Уникальные темы по нише и семантическому ядру: H2-структура, ключи из ядра,
intent, обоснование уникальности. Сервисный kind `topics_generate` (0.0
браузера, один вызов LLM), результат — CSV.

```powershell
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts `
  --tool seo_topics --project <project-uuid> `
  --brand "SEO-center" --topic "продвижение сайта" --count 10 `
  --semantic-core "продвижение сайта,seo москва" `
  --excluded-topics "Старая тема" --wordstat true `
  --user <admin-uuid> --workspace <workspace-uuid> --timeout 900
```

- **Входы.** `--project` и `--topic` обязательны; `--count` (1–50, по умолчанию
  10), `--semantic-core`, `--excluded-topics`, `--competitor-topics`,
  `--wordstat`. Sitemap/статьи/конкуренты донорского навыка приходят как
  списки или честно отсутствуют.
- **Частотность только из кэша** (см. `seo_metatags`): точное совпадение с
  кэшем — число, иначе честный `null`; ноль не подставляется.
- **Честность (§28).** Если модель вернула не столько тем, сколько просили, —
  пометка «Запрошено N, рубрика вернула M»; темы без частот не удаляются
  (иначе на пустом кэше локально не осталось бы ничего).
- **Кэш:** `llm_cache`, `scope=client`, ключ
  `(project_id, input_hash, prompt_version=topics.v1, model)`.
- **Деградация:** как у `seo_metatags`; `manifest.topics.status = "unavailable"`,
  CSV не создаётся.
- **Отчёт:** `<run>/topics.csv` (`template=topics_generate`, `format=csv`):
  название, H2-структура, запросы с частотой (или без неё), intent, whyUnique.

Оба kind-а маршрутизируются только в service-lane (§6) и по §25 требуют
согласий `llm_data_policy`/`go_tos`.

### Чат по проекту (`project_chat`, F-T3-04)

Read-only вопрос по данным проекта: retrieval по строкам БД → LLM с цитатами.
Данные не меняются, поэтому подтверждение не требуется.

```powershell
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts `
  --tool project_chat --project <project-uuid> `
  --question "Какие критичные находки и что с позициями?" `
  --user <admin-uuid> --workspace <workspace-uuid> --timeout 300
```

- **Входы.** `--project` и `--question` обязательны; `--top-k` (1–30, по
  умолчанию 12) — сколько фрагментов отдать модели.
- **Что читается.** Последний краул (страницы/ссылки), находки его run-а
  (агрегированы по правилу), позиции за 30 дней, проверки фильтров,
  нейро-метрики, конкуренты и открытые TO DO. Это не «весь проект», а
  релевантная выдача: сначала фрагменты собираются, потом ранжируются.
- **Цитаты.** В `manifest.chat.citations` — только `ref`, реально бывшие в
  выдаче (`finding:…`, `position:…`, `neuro:…`, `todo:…`). Выдуманные моделью
  `ref` отбрасываются и считаются в `droppedCitations`.
- **Пустые данные.** Если ни один фрагмент не подошёл, LLM не вызывается:
  `status: "done"`, `insufficientData: true`, в `answer` — честное «по данным
  проекта ничего не найдено». Кредиты за такой ответ не тратятся.
- **Кредиты:** один `llm.call` = 5; кэша нет.
- **Деградация (§9.6, §28.8):** нет провайдера, ошибка LLM или невалидный
  ответ → `manifest.chat.status = "unavailable"`, `completeness: 0`, причина
  в `reason`. Это не падение прогона.
- **Поиск лексический** (BM25 по леммам), без эмбеддингов: провайдер
  эмбеддингов пока не выбран. Вопросы формулируйте словами, которые есть в
  данных проекта.
- **Отчёт:** `manifest.chat` — вопрос, ответ, `model`, `usage`, `costUsd`,
  `retrieval` (`docs`/`hits`/`byKind`), `citations`, `droppedCitations`,
  `insufficientData`, `followUps`, `promptVersion`, `generatedAt`.

### Полная диагностика (`full_diagnostics`, F-T2-14)

Сценарий из восьми шагов: краул → sitemap → техпроверки → интеграции →
пересчёт скора → LLM-нарратив → TO DO → отчёт (CSV/Markdown + XLSX).

```powershell
pnpm --filter @seo/worker exec tsx scripts/e2e-full-diagnostics.ts `
  --url https://www.postgresql.org/ --limit 500 `
  --project <project-uuid> `
  --user <admin-uuid> --workspace <workspace-uuid> --timeout 1500
```

- `limit` — от 500 до 20 000: полная диагностика рассчитана на весь сайт,
  маленький лимит даёт несопоставимый скор.
- Шаг `checks` берёт URL из `crawl_pages` этого run-а (2xx/3xx, `finalUrl`):
  передавать список URL вручную не нужно.
- `integrations` без `GOOGLE_PSI_API_KEY`/`YANDEX_WEBMASTER_*` пишет честный
  отказ в `manifest.integrations` и не роняет прогон.
- `llm` при отсутствии `LLM_API_KEY`/`LLM_BASE_URL` (или ошибке провайдера)
  пишет `status=unavailable`; отчёт остаётся полным, но без нарратива.
- `todo` создаёт задачи в `todo_tasks` (по умолчанию `scope=site`, лимит 50) и
  дублирует их в `manifest.todo` — отчёт читает манифест, а не таблицу.
- Отчёт: `<run>/full_diagnostics-{pages,findings}.csv`, `-summary.md` и
  `full_diagnostics.xlsx` (листы «Сводка», «Страницы», «Находки», «Скоры»,
  «TO DO»); в `reports` появляется строка `format=xlsx`.

### Зеркала и поддомены (`mirrors_subdomains`, F-T2-15)

Инструмент проверяет четыре варианта домена (`http/https × www/non-www`) и
поддомены из Certificate Transparency.

```powershell
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts `
  --tool mirrors_subdomains --domain example.org --max-subdomains 30 `
  --user <admin-uuid> --workspace <workspace-uuid> --timeout 600
```

- `--mirrors false` / `--subdomains false` отключают половину работы; по умолчанию
  выполняются обе.
- `--max-subdomains` (10–1000, по умолчанию 100) — и лимит DNS-проверок, и база
  сметы `subdomain.check`; сколько реально проверено, видно в
  `manifest.subdomains.checked`.
- Зеркала: каждый вариант — настоящий запрос; склейка по `sha256` тела, findings
  только `https_missing`/`http_status_error`. Главное зеркало выбирается правилом
  (`https` + www-префикс входа) — Вебмастера в контуре нет.
- Поддомены: crt.sh (`%.domain`) → дедуп → DNS. `indexed` всегда `null` (нет
  SERP-доступа), недоступность crt.sh — `source_unavailable`, а не пустой список.
- Отчёты: `<run>/mirrors.xlsx` и `<run>/subdomains.xlsx` (лист «Сводка» + данные);
  кэш — `mirrors_cache` и `subdomains_cache`.
- crt.sh нестабилен: 502/таймаут дают `source_unavailable` — это ожидаемое
  поведение источника, а не поломка воркера.

### Ручная проверка среза

```bash
pnpm --filter @seo/worker exec tsx scripts/e2e-quick-audit.ts \
  --url https://www.example.org/ --limit 100 \
  --user <admin-uuid> --workspace <workspace-uuid> --timeout 300
```

Скрипт ставит run, ждёт терминального статуса и печатает фактические строки
`crawl_pages`/`crawl_links`/`findings`/`scores`/`reports` и `manifest.sitemap`.

### Ограничения, которые нельзя путать с поломками

- `renderJs: true` уходит в browser-lane: `page.goto` + ожидание networkidle + снятие DOM,
  результат пишется в `crawl_pages.rendered = true`. См. раздел «JS-рендер» ниже.
- `example.com` не годится для проверки ссылок — на нём нет `<a>`.
- `quick_audit` требует `limit` ≥ 100 (схема инструмента).
- Медленный сайт + `limit` 5000 на dev-машине: смотрите `CONCURRENCY_CRAWL`.

## 11. REST API v1 и ключи (F6)

Контракт и примеры — `docs/api-v1.md`. Эксплуатационные детали:

- Ключи выпускаются в `/settings` → «API-ключи». Секрет показывается один раз;
  в БД лежит только `sha256`, поэтому «посмотреть ключ ещё раз» невозможно —
  при утере выпускается новый, старый отзывается.
- `api_keys.user_id` привязывает ключ к владельцу. Блокировка пользователя
  (`/admin/users` → «Заблокировать») отключает его ключи и удаляет сессии;
  это записывается в `audit_log` (`admin.user.block`, `meta.keysDisabled`).
- Создание/отзыв ключа пишутся в `audit_log` (`api_key.create`,
  `api_key.revoke`) без секрета — только id, prefix, scopes и лимит.
- `last_used_at` обновляется не чаще раза в минуту на ключ, чтобы не греть БД
  на каждом запросе.
- Лимит (`rate_limit`, запросов/мин) — in-memory на процесс web. На одном узле
  этого достаточно; при горизонтальном масштабировании нужен общий счётчик.
- Проверка «ключ жив» без доменных данных:
  `curl -H "Authorization: Bearer $SEO_API_KEY" http://localhost:3000/api/v1/me`.
- Диагностика: `401` — ключ отозван/неверен или владелец заблокирован;
  `403` — у ключа нет scopes; `429` — смотрите `X-RateLimit-*` и `Retry-After`.
- Перед миграцией F6 на стенде ключей не было; `0002` добавляет `user_id`,
  `prefix`, `last_used_at`. Legacy-строки без владельца миграция не удаляет, но
  аутентификация их отклоняет (fail-closed).

## 12. Guest share — ссылки на отчёты (F6)

- Только `report`: ссылка создаётся для `reports` в workspace (проверка через
  `runs`/`projects`); для других `target_type` ответ честно `400 unsupported_target`.
- Секрет — `base64url` 32 символа; в БД — `sha256`, в UI — не отображается.
  Пароль хранится как `password_hash` (better-auth/scrypt); сам пароль не логируется.
- Срок: умолчание **7 дней**, максимум 30 дней (`ttlMs` в `POST /api/shares`);
  истёкшие ссылки не отдают контент (`404`).
- Публичная страница `/share/<token>`; API: `GET/POST /api/shares/token/<token>`
  (`GET` без пароля засчитывает просмотр, `POST` с `{"password":"..."}`).
- Метрики: `viewCount`, `lastViewAt`; просмотры фиксируются в `share_link_views`
  с ip/ua. Ссылка отзывается (`revokedAt`); строка сохраняется для истории.
- Управление: `GET/POST/DELETE /api/shares` (сессия): создание, список по workspace,
  отзыв; аудит в `audit_log` (`share.create`, `share.revoke`).
- Гости получают только метаданные отчёта (template/format/path/createdAt);
  админ видит `createdByEmail` и отозванные ссылки в списке из настроек.
