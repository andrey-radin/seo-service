# Интеграции

Внешние источники данных и LLM, ключи и настройка. Операционные детали запуска —
[deployment.md](deployment.md).

## Принципы

- **Ключи.** Ключи внешних систем шифруются **AES-256-GCM**; master-key хранится вне
  репозитория (`infra/keys/master.key` или переменная `MASTER_KEY*`, 32 байта base64,
  `chmod 600`); в базе — только шифртекст. Секреты не коммитятся; в `.env.example` — пустые
  значения.
- **Два способа настройки.** Глобально — переменные окружения (в том числе Google; глобальные
  ключи можно менять через `/api/admin/env-keys`) либо per-project через
  `/api/projects/[id]/integrations` + `/test-connection`, шифрованные `credentials` и
  `project_integrations`, с fallback на env. Admin UI показывает ключи маскированно.
- **Честность данных.** Нет ключа или прав — явный отказ с причиной (`no_rights` /
  `source_unavailable` / `unavailable`) и возврат резерва кредитов, а не пустой результат или
  выдуманные данные. Нет данных в кэше — `null`/«н/д», а не 0%. Капча, страница входа, пустой
  ответ и недоступность источника — различимые статусы.
- **Внешние данные недоверенные.** HTML санитизируется по белому списку; содержимое страниц
  не интерпретируется как инструкция. SSRF-защита на каждом переходе обхода.
- **Стоимость.** Стоимость каждой единицы работы известна до запуска; смета резервируется
  заранее, списывается по факту, возвращается при отказе.

## Источники и ключи

| Источник | Переменные | Что даёт |
| --- | --- | --- |
| **Yandex Search API v2** (SERP) | `YANDEX_SEARCH_API_KEY`, `YANDEX_FOLDER_ID` | Сбор выдачи `cloud`, `serp_position_check` / `serp_top` / `serp_metrics` и др. Без ключа `cloud` честно отдаёт `source_unavailable` |
| **SERP через браузер** | `SERP_BROWSER_ENABLED=true`, Playwright + Chrome, `SERP_PACING_MS`, браузерный профиль `serp`, `BROWSER_VOLUME_ENCRYPTED=1` | `method=browser`, Google-выдача; по умолчанию выключено; честные отказы `captcha`/`login`; см. [deployment.md](deployment.md), раздел «Сессии браузера» |
| **Wordstat** (browser-lane) | `WORDSTAT_COOKIES_PATH`, Playwright (`playwright-core`), профиль `wordstat`, `BROWSER_VOLUME_ENCRYPTED=1` | `wordstat_collect`, частотность `base`/`phrase`/`exact` по региону. Куки — JSON `{ "cookies": { "<name>": "<value>", … } }` либо полный `storageState` Яндекс ID, файл **вне репозитория**, не коммитить. Cloud Wordstat API не используется. Нет файла/пакета/входа → `source_unavailable`, частоты не выдумываются; обновление сессии вручную |
| **Яндекс.Метрика** | `METRIKA_OAUTH_TOKEN`, `METRIKA_COUNTER_ID`, `YANDEX_OAUTH_CLIENT_ID`, `YANDEX_OAUTH_CLIENT_SECRET` (+ per-project) | `traffic_sync`, `traffic_daily`, дневные срезы `ym:s:date`; пустые источники «н/д» |
| **Яндекс.Вебмастер** | `YANDEX_WEBMASTER_TOKEN`, `YANDEX_WEBMASTER_USER_ID`, `YANDEX_WEBMASTER_HOST_ID`, `YANDEX_OAUTH_CLIENT_ID`, `YANDEX_OAUTH_CLIENT_SECRET` (+ per-project) | `webmaster_queries`, `region_binding`, индексация, ссылки, `index_submit channel=webmaster` (квота 300 URL/сутки). API v4 не отдаёт region-привязку сайта; `/pro/regions` — справочник регионов |
| **Google PageSpeed Insights** | `GOOGLE_PSI_API_KEY` | `psi_bulk`, `integrations.psi`; без ключа честный отказ. Полевые данные CrUX, если нет — только lab-метрики |
| **Google Search Console** (OAuth) | `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GSC_ACCESS_TOKEN`, `GSC_REFRESH_TOKEN`, `GSC_SITE_URL`, `GSC_OAUTH_PORT` | `webmaster_queries source=gsc/both`, `traffic_sync source=gsc`, `index_check source=gsc_inspection`, `integration_sync target=queries`. Нужен OAuth-токен (API-ключ/Unique ID сервисного аккаунта не подходят); scope `webmasters.readonly`. См. ниже |
| **LanguageTool** | `LANGUAGETOOL_BASE_URL`, `LANGUAGETOOL_API_KEY` | `languagetool_check` (проверка текста); честный `source_unavailable`. См. также `speller_check` |
| **LLM** (OpenAI-совместимый) | `LLM_API_KEY`, `LLM_BASE_URL`, выбор модели per-task в `/admin/llm`, `PROMPT_VERSION` | Генерация контента, `project_chat`, метатеги, темы, нарратив. Нет провайдера/ошибка/невалидный ответ → `unavailable`, `completeness: 0`, без падения прогона; кэш `llm_cache`. Публичные данные проекта → модель; согласия не требуются |
| **Эмбеддинги + pgvector** | `EMBEDDING_PROVIDER=local\|openai`, `EMBEDDING_BASE_URL`, `EMBEDDING_API_KEY`, `EMBEDDING_MODEL`, `EMBEDDING_DIMENSIONS`; PostgreSQL extension `vector` (0.8.6) | `embedding_build`, гибридный поиск чата `BM25 + 0.25 × cosine`. По умолчанию локальный детерминированный провайдер (feature hashing, без сети); при пустом векторном кэше честный fallback на BM25. См. [deployment.md](deployment.md), раздел «Миграции БД» |
| **TopVisor** | `POST /api/import-files`, `.csv/.tsv/.txt` ≤50 МБ | `topvisor_import`, канонические позиции `source=topvisor`, `dryRun`. XLSX/CP1251 не поддержаны. См. [deployment.md](deployment.md), раздел «Импорт файлов» |
| **IndexNow** | `INDEXNOW_KEY` + key-файл `https://<host>/<key>.txt` на каждом хосте | `index_submit channel=indexnow`; без ключа — `no_rights`, ни одного запроса. Google Indexing API разрешён только для jobPosting/livestream; обычные URL — через sitemap и GSC |
| **JS-рендер / Playwright** | `playwright-core`, Chrome/Edge, `RENDER_CHROME_PATH`, `SERP_BROWSER_ENABLED`, профили browser-worker, `BROWSER_VOLUME_ENCRYPTED=1`, `BROWSER_SESSIONS_MAX` | `renderJs`, browser-lane, нейро-проверки (`neuro_spot_check`, `neuro_monitoring`), Wordstat, SERP-browser. Нейро-сессии (`browser_sessions`, `purpose=neuro`) создаются в Admin UI; без сессии `session_missing`. См. [deployment.md](deployment.md), раздел «Сессии браузера» |
| **Нейро-движки** | `NEURO_BROWSER_PROXY`, `TWOCAPTCHA_API_KEY`, `NEURO_WARMUP` | `neuro_spot_check`, `neuro_monitoring`. Браузерные сессии per-engine; антибот (SmartCaptcha) — 2captcha-fallback; `NEURO_BROWSER_PROXY` — прокси `http(s)://`/`socks5://` для движков за анти-DDoS (gigachat, chatgpt); `NEURO_WARMUP` — прогрев профиля перед первым ask. Ручной вход/прогрев — `apps/worker/scripts/neuro-session.ts`. См. раздел «Нейро-движки» ниже |

## Нейро-движки (GEO/AEO)

Набор движков зафиксирован в `packages/neuro/src/engines.ts`: каждый движок описывает
tочку входа, селекторы поля промпта и ответа, признак `requiresLogin` и профиль браузера.
Сессии хранятся в `browser_sessions` (`purpose=neuro`) и живут только на машине владельца.

- **Ручной вход.** `pnpm --filter @seo/worker exec tsx scripts/neuro-session.ts login --engine <id>`
  открывает headed-браузер на точке входа; после входа окно закрывается, профиль сохраняет
  cookies/localStorage. `warmup` — короткий обход homeUrl для прогрева профиля без логина.
  Для Wordstat — `--wordstat` (профиль `WORDSTAT_PROFILE_DIR`, выгрузка storageState).
- **Прокси.** `NEURO_BROWSER_PROXY` применяется ко всем нейро-браузерам: нужен для движков
  за анти-DDoS по IP (Сбер/SynGX у gigachat, Cloudflare у chatgpt). Резидентский IP даёт
  лучший результат; датацентровые прокси обычно уже в бан-листах.
- **Капча.** SmartCaptcha Яндекса при обнаружении уходит в 2captcha (`TWOCAPTCHA_API_KEY`);
  без ключа статус `captcha` честно возвращается, замер не выдумывается.
- **Статусы.** `ok`, `no_answer`, `captcha`, `login_required`, `unavailable`,
  `session_missing` — различимые исходы; «не проверено» не выглядит как «не найден».
- **Серии и точность.** `neuro_spot_check` и `neuro_monitoring` принимают `repeats` (1–25,
  дефолт 1): каждый повтор — отдельная строка `ai_checks`. Доля упоминаний/цитирований
  сопровождается интервалом Уилсона 95% (`mentionRateCi`/`citationRateCi` в сводке и
  `neuro_metrics_daily.breakdown`). Для погрешности ±10 п.п. нужно ~97 повторов на промпт
  (`repeatsNeeded` в `packages/neuro/src/stats.ts`, спецификация
  `docs/specs/neuro-visibility-stats.md`).
- **Drift селекторов.** Вёрстка движков меняется; при массовых `no_answer`/`unavailable`
  сначала проверьте селекторы движка реальным прогоном и обновите `engines.ts` —
  canary-механизм drift уже помечает парсеры.

## Google Search Console: OAuth

- OAuth-приложение регистрируется в Google Cloud; Web OAuth-клиент. В GCP-режиме **Testing**
  доступ разрешён только аккаунтам из **Test users** (иначе `403 access_denied`); для продакшена
  приложение публикуется. Consent — в **обычном Chrome/Edge** (встроенный браузер может быть
  заблокирован Google); redirect идёт на `localhost:<GSC_OAUTH_PORT>`, порт — `GSC_OAUTH_PORT`.
- `GSC_SITE_URL` — точное имя verified-property. Скрипты:

  ```bash
  pnpm --filter @seo/worker exec tsx scripts/gsc-oauth.ts           # consent → токены в .env
  pnpm --filter @seo/worker exec tsx scripts/gsc-oauth.ts refresh   # короткий токен истёк
  pnpm --filter @seo/worker exec tsx scripts/smoke-gsc.ts           # property + запросы вживую
  ```

- Scope `webmasters.readonly`, `access_type=offline` + `prompt=consent` дают `refresh_token`.
  Токены пишутся в `.env`, в консоль выводятся маскированно; в git не попадают.
- `GSC_ACCESS_TOKEN` живёт ~час. Если заданы `GSC_REFRESH_TOKEN`, `GOOGLE_OAUTH_CLIENT_ID` и
  `GOOGLE_OAUTH_CLIENT_SECRET`, worker сам обновляет access-токен по `expires_in` и один раз
  повторяет запрос при `HTTP 401` — ручной `gsc-oauth.ts refresh` больше не обязателен.
  Без refresh-токена после истечения `integration_sync source=gsc/both` и
  `index_check source=gsc_inspection` честно сообщают о недоступности. Обновлённый токен
  живёт в памяти процесса и не пишется в `.env`. API-ключ и Unique ID сервисного аккаунта не
  подходят — нужен OAuth-токен. Обычные URL для отправки — через sitemap и GSC, не Indexing API.

## LLM

Вызов модели — только там, где без неё не обойтись (генерация текста, чат по данным, разметка);
проверяемые метрики считаются детерминированным кодом. Ответы кэшируются по хэшу входа, версии
промпта и модели; `PROMPT_VERSION` — часть ключа. Каталог моделей и выбор per-task — `/admin/llm`
(пресет «умная + простая» + переопределения + fallback-цепочки). Ключи провайдера хранятся
зашифрованными. Чат по проекту — read-only, цитаты только на реальные данные, выдуманные ссылки
отбрасываются.

## Уведомления (Telegram и email)

- Внешние каналы настраиваются переменными окружения инсталляции (редактируются
  в «Настройки» → ключи, маскированно; после сохранения нужен перезапуск):
  `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`, `SMTP_HOST`, `SMTP_PORT`,
  `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `SMTP_TO` (получатели
  через запятую). Незаполненный канал пропускается.
- Каждое уведомление центра (запуски, DLQ, публикации, готовый отчёт,
  `source_unavailable`, `parser_drift`, `neuro_visibility_drop`) ставит в outbox
  по событию на канал; доставка идёт тиком maintenance с ретраями/backoff.
  Порты 465 (implicit TLS) и 587 (STARTTLS) поддерживаются; AUTH по открытому
  каналу запрещён. Секреты не пишутся в текст ошибок outbox.

## Согласия

Согласия/риски и подтверждения передачи данных LLM отсутствуют: перед запуском проверяйте
доступность источника в `/settings` → «Интеграции»; недоступный ключ или сессия дают понятную
ошибку, а не выдуманные данные.
