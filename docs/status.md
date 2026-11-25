# Статус проекта — SEO-center (срез на 2026-11-25)

Единая точка, чтобы понять **что сделано, что частично, а что не реализовано**.
Историческая хроника по фазам — `docs/phase-f0-f2-report.md`, открытые/blocked-пункты
с ID — `docs/open-questions.md`, референс требований —
`Qwen_markdown_20261118_0gp5lwzwy.md` (ТЗ v3.7.1 + патч v3.8.1).

> Правило-doc: статус меняется только вместе с кодом/коммитом; формулировки
> «почти готово» без критерия приёмки не допускаются. `н/д` — это «нет данных»,
> а не нуль и не симуляция (§28 ТЗ).

## 1. Краткая картина

| Показатель | Значение |
| --- | --- |
| Репозиторий | ветка `main`, история с 2026-11-18 (baseline) по 2026-11-25 |
| Ключевой коммит | `6c70115` — переименование «Текарт» → «SEO-center» |
| Тесты | 108 файлов / **1167 тестов** — зелёные |
| Проверки | `pnpm gates` (typecheck, lint, test, gitleaks, license, import-graph, rules-gate) |
| Продукт | «SEO-center», UA `SeoCenterBot/1.0` (старого бренда нет ни в одном трекенном файле) |
| Стек | Next.js 16 (App Router) + Node worker + PostgreSQL 18, Drizzle, pnpm; Redis не используется |
| Релиз | Первый релиз = конец **F3**: 21 из 23 карточек T1 полностью, 2 частично; F4/F5/F5b/F6 готовы, дальше — T3-бэклог и внешние доступы |

**Валидные поверхности:** веб (UI на русском), REST API v1 (read-only), guest share, SSE-уведомления,
Admin UI, фоновый воркер (service-lane + browser-lane), 14 доменных пакетов, 25 инструментов,
7 сценариев, 24 навыка.

## 2. Карта фаз ТЗ

| Фаза | Статус | Что получилось / оговорка |
| --- | --- | --- |
| F0 Фундамент | ✅ готово | монорепо, CI/gates, нативный install, схема+миграции, better-auth/bootstrap, UI-каркас, доноры+NOTICE, спайки, seed, restic/escrow |
| F1 Шасси | ✅ готово | очередь `SKIP LOCKED`, reclaim/DLQ, согласия в двух точках, кредиты (резерв/возврат/ledger), redaction, health, audit-log |
| F2a crawler-core | ✅ готово | реальный обход, SSRF на каждом hop, robots, charset/IDN/PSL, evidence CAS |
| F2b audit-domain | ✅ готово | реестр 14 правил §17.22 + 21 правило `extra_audit`, скоры с версиями, TO DO, идемпотентность |
| F3 Первый релиз | 🟢 почти готово | 21 из 23 карточек T1 полностью; `webmaster_queries`/`region_binding` частично (NET API); остальные обработчики и UI-загрузка файлов сделаны (см. §3) |
| F4 Навыки + LLM + TO DO | ✅ готово | триаж 24 навыков, prompt-injection/evidence/eval/drift, каталог+политика per-task, волна 2 (images/outlinks/конкуренты/metatags/topics). Вопрос приватности провайдера владельцем закрыт (privacy принята) |
| F5 GEO/AEO + нейро v1 | ✅ готово | GEO/AEO Advanced Module (патч v3.8.1 ч.1), нейро Яндекс/AI Overview, честные скоры, wave-2 навыки |
| F5b SERP + T2 + нейро extended | ✅ готово | SERP cloud/browser, 25 карточек T2, 6 движков нейро, cross-project SERP-кэш, `parser_canary`, LLM-уровень citation quality по квоте |
| F6 Прод + SaaS | ✅ готово | REST v1 + ключи (hash/scopes/rate), guest share, **RLS (0104)**, нагрузка 10 000×3 (~58 rps), DR drill (restic, restore <1с), docs final. Оговорка: rate-limit in-memory на процесс; внешние вебхуки не подключены |

## 3. Реализованные блоки (по коду)

**Инструменты (`packages/tools/src/t1.ts|t2.ts|t3.ts`, реестр §15).** Всего 54 карточки.
Статус ниже — по наличию рабочего обработчика, а не по наличию карточки в реестре.

### T1 — базовый (`tier=T1`, 23 карточки)

| Статус | Инструменты |
| --- | --- |
| ✅ реализовано (21) | `topvisor_import`, `list_import`, `list_ops`, `wordstat_collect`, `suggest_collect`, `lemma_group`, `quick_audit` (включая `renderJs`), `text_analyzer`, `zone_relevance`, `seo_tags`, `site_structure`, `tech_checks`, `sitemap_audit`, `generators`, `ai_bot_access`, `traffic_sync` (реальная Метрика), `kpi_calculator`, `project_export`, `project_delete`, `url_groups`, `project_events` |
| 🟡 частично (2) | `webmaster_queries` и `region_binding` — джоба `integration_sync` принимает target, но публичный endpoint поисковых запросов/региона у Вебмастера для этого токена недоступен; результат честно `unavailable`, а не выдумка |

**Как работают импорты (2026-11-25):** `POST /api/import-files` кладёт CSV/TSV/TXT в
`UPLOAD_DIR/imports` и пишет строку `import_files`; в форму запуска передаётся только
`importFileId`. Хендлеры `generic_import`/`topvisor_import` читают файл по id из БД,
не принимая путь от пользователя (§8 import-safety), поддерживают `dryRun` и минус-слова.

### T2 — продвинутый (`tier=T2`, 25 карточек) — ✅ все имеют обработчики

`serp_position_check`, `serp_top`, `serp_metrics`, `competitors_discovery`, `index_check`,
`index_submit`, `bulk_site_analysis`, `cannibalization`, `cluster_by_top`, `query_analysis`,
`competitor_semantics`, `optimization_score`, `copywriting_brief`, `html_editor`,
`full_diagnostics`, `mirrors_subdomains`, `extra_audit_categories`, `yandex_filters`,
`neuro_spot_check`, `neuro_monitoring`, `monitoring`, `seo_tags_by_query`, `psi_bulk`,
`speller_check`, `ai_bot_logs`.

> Оговорки по средам: SERP `method=cloud` требует ключа (есть в `.env`), `browser` — Playwright;
> `index_check` GSC требует OAuth (нет), `webmaster` честно даёт `unknown`; `psi_bulk` требует
> `GOOGLE_PSI_API_KEY`; ИКС и «фильтры Яндекса» по части источников честно `null`/`unavailable`.
> Это честные деградации источников, а не отсутствие кода.

### T3 — контент и ИИ (`tier=T3`, 6 карточек) — ✅ код готов

`seo_article`, `geo_materials`, `seo_metatags`, `seo_topics`, `project_chat`,
`embedding_build` (F-T3-02, pgvector). Один LLM-вызов на запуск, кэш `llm_cache`,
деградация в `unavailable` без провайдера.
**Живое качество генерации не проверено**: EXT-09 (баланс/доступ провайдера).

### Векторный поиск (F-T3-02) — ✅

- `pgvector 0.8.6` установлен в PostgreSQL 18, миграция `0106_embeddings.sql` создаёт
  `embedding_vectors` с HNSW-индексом (`vector_cosine_ops`).
- Провайдер `@seo/llm`: локальный детерминированный feature-hashing (256 измерений,
  без сети и ключа) или OpenAI-совместимый `/embeddings` при `EMBEDDING_PROVIDER=openai`.
- Хендлер `embedding_build` строит подписи фрагментов проекта идемпотентно;
  `project_chat` использует гибрид `BM25 + 0.25 × cosine`, при отсутствии векторов —
  честный BM25.
- Регионы: `REGIONS_SEED` — 7 Яндекс + 3 Google, редактируются в админке; форма
  запуска строит чек-боксы из таблицы `regions`, N регионов → N запусков.

### Сценарии (`packages/tools/src/pipelines.ts`, 7) — ✅

`quick_audit`, `full_diagnostics`, `monitoring`, `neuro_monitoring`, `competitors`,
`semantics`, `seo_tags_by_query`. Оркестратор — `pipeline_orchestrator`, планирование через
`buildPipelinePlan`, резерв кредитов общий на run.

### Инфраструктура и сервисы — ✅

- Очередь на PG `FOR UPDATE SKIP LOCKED`; heartbeat/`worker_down`; reclaim → DLQ; отмена каскадом.
- Лейны: `service` и `browser`; Playwright — только browser-lane (§28.28).
- Evidence CAS `sha256 → data/evidence/xx/<sha>.json.gz` + `evidence_objects`/`report_evidence_refs`; GC по retention.
- Отчёты: CSV UTF-8 BOM, XLSX (anti-formula), DOCX (детерминированный OOXML-писатель), Markdown; скачивание из UI.
- REST v1 `/api/v1/**` (Bearer, scopes=`read`, rate-limit, RLS), guest share `/share/<token>`.
- UI: двухколоночный shell с сайдбаром; `/tools`, `/scenarios`, `/projects` (сводка + чат), `/runs`,
  `/admin`, `/settings` (согласия, ключи, env), `/notifications` (SSE), `/share/<token>`.

## 4. Что НЕ реализовано (явный список)

**Код/функции:**
2. `webmaster_queries`/`region_binding` — endpoint поисковых запросов/региона для
   текущего токена Вебмастера недоступен; результат честно `unavailable` (EXT-02).
3. Wordstat через **Yandex Cloud API** — не реализован; выбран браузерный путь
   (`wordstat_collect`). Ключ `YANDEX_CLOUD_WORDSTAT_API_KEY` при желании владельца.
4. Яндекс.Директ (прогноз бюджета/подбор слов) — EXT-04, T3-01, нет аккаунта.
5. T3-05 «Прочее»: PDF-отчёты (print CSS), Web Push/email, ПФ-аудит Метрики,
   рекламные блоки Директа в SERP, LanguageTool, эмодзи/QR/синтаксис — не начато.
6. Сезонность Wordstat (динамика по месяцам) — накопленной истории нет, честно не считается.
7. ИКС — публичного API нет, поле `null` с пометкой.
8. Контраст/WCAG, field LCP/CLS/INP — не измеряются (только статические a11y/perf-признаки).
9. Общий rate-limit для мульти-инстанса web (сейчас in-memory на процесс).
10. Внешние вебхуки (Uptime Kuma, restic-отчёты) — не подключены.

**Ранее открытые, теперь закрытые пункты** перенесены в `docs/phase-f0-f2-report.md` с указанием ID
(EXT/T3/QA/UI/PH). Открытые — остаются в `docs/open-questions.md`.

## 5. Внешние доступы и блокеры (актуально)

| ID | Что | Статус на 2026-11-25 |
| --- | --- | --- |
| EXT-01 | Yandex Cloud | **частично разблокирован**: Search API v2 работает с AI Studio-ключом (`YANDEX_SEARCH_API_KEY`); cloud Wordstat API не используется — частотность собирает `wordstat_collect` через браузер с куками |
| EXT-02 | GSC / Вебмастер / Метрика OAuth | **Метрика и Вебмастер подключены**: OAuth-токен Метрики работает, найден счётчик `qegg.ru` (95208675), дневные срезы пишутся в `traffic_daily`; токен Вебмастера работает (`user_id=161655272`, host `lapka-online.ru`). GSC OAuth отсутствует; endpoint поисковых запросов/региона Вебмастера для этого токена недоступен |
| EXT-03 | `GOOGLE_PSI_API_KEY` | открыт; `psi_bulk` честно отказывает без ключа |
| EXT-04 | Яндекс.Директ | открыт, «позже» по ТЗ |
| EXT-05 | Провайдер эмбеддингов + pgvector | **закрыт**: `vector 0.8.6` установлен в PostgreSQL 18 (миграция 0106, HNSW `vector_cosine_ops`); локальный провайдер работает без внешнего ключа, OpenAI-совместимый — опция |
| EXT-06 | `playwright-core` | **закрыт для wordstat**: пакет есть в `apps/worker`, хендлер работает; браузерный рантайм проверен на странице Wordstat |
| EXT-07 | TopVisor | **закрыт**: загрузка файла через `/api/import-files`, хендлер `topvisor_import` с `dryRun`, парсер и канонические позиции (`source=topvisor`) работают; маппинг колонок берётся из синонимов |
| EXT-08 | crt.sh | нестабильность внешнего сервиса (`mirrors_subdomains` → `source_unavailable`) |
| EXT-09 | LLM-провайдер | частично: `/v1/chat/completions` отвечает 200; качество генерации и баланс провайдера — под вопросом (живые прогоны контента не проверены) |
| LLM-01 | Privacy LLM-провайдера | **закрыт по решению владельца**: приватность принята, `relaxed` + opt-in для модели допустимы |

## 6. Что появилось после последнего обновления доков (2026-11-23 → 25)

| Дата | Коммит/диапазон | Что |
| --- | --- | --- |
| 23 ноя | `d41c121`…`4565d36` | F6: REST v1 + API-ключи, guest share, RLS, 10k×3 нагрузка, DR drill |
| 23 ноя | `d1ee309` | Yandex Search API v2 с AI Studio-ключом + OAuth-токеном |
| 23 ноя | `e274b63`, `cda9db2` | TopVisor: CSV-парсер + `saveTopvisorPositions`, пример выгрузки (EXT-07) |
| 24 ноя | `2ff3f28`…`2eae539` | UI: сайдбар, hero/KPI проекта, таблица запусков, `/scenarios`, env-настройки |
| 24 ноя | `3f8ea07`, `c96aa1b`, `e996d7e` | F-T2-22 PSI bulk, F-T2-23 внешние ссылки Вебмастера, F-T2-24 Speller |
| 24 ноя | `287d2f6`…`a341aa1` | Патч v3.8.1: GEO/AEO Advanced, cross-project SERP cache, parser_canary, LLM citation quality, UI |
| 25 ноя | `7b5f9c9`…`985a7bd` | Починка lane для pipeline/ai_bot_logs, UI polish |
| 25 ноя | `fa7761f` | Человеческие карточки, фильтр «Находок», скачивание отчётов, списки страниц в TO DO |
| 25 ноя | `94bd739` | Формы: регионы чек-боксами, наборы фраз/промптов, человеческие подписи enum, N регионов → N запусков |
| 25 ноя | `3877273` | `wordstat_collect`: браузерный сбор частот по кукам → `wordstat_results(source=agent)` |
| 25 ноя | `6c70115` | Переименование «Текарт» → «SEO-center», UA `SeoCenterBot/1.0` |
| 25 ноя | документация + исправления | Единый статус `docs/status.md`; актуализация README/users/operations/architecture/open-questions/phase-отчёта, `.env.example`. Честный прогон `pnpm gates` выявил хвосты rename: TS-ошибку в `wordstat-collect.ts` и несогласованные версии §17.22 (`CORE_HELPERS_VERSION` 1.0.21→1.0.22, `img_title_missing` 1.0.0→1.0.1, регенерация `rules-manifest.json`). Исправлено; gates зелёные |
| 25 ноя | ключи | Яндекс.Метрика: OAuth-токен и счётчик `qegg.ru` (95208675) подключены, живой запрос дневных срезов — 24 дня. Яндекс.Вебмастер: рабочий токен (`user_id 161655272`, host `lapka-online.ru`); ClientID зафиксирован в `YANDEX_OAUTH_CLIENT_ID`. Секреты только в `.env` |
| 25 ноя | EXT-05 / T3-02 | pgvector 0.8.6 установлен в PostgreSQL 18 (миграции 0106/0107), HNSW-индекс; провайдер эмбеддингов (`local`/`openai`), хендлер `embedding_build`, гибридный retrieval `BM25 + cosine` в чате |
| 25 ноя | T1-бэклог | Хендлеры `generic_import`/`topvisor_import` + загрузка файлов через `/api/import-files`; `suggest_collect` (Яндекс/Google без ключей); `kpi_calculator` (13 KPI), `url_groups`, `project_events`, `project_export` (zip), `project_delete` (с подтверждением домена); `traffic_sync` пишет реальные дневные срезы Метрики |
| 25 ноя | renderJs | JS-рендер краулера на Playwright + Chrome в browser-lane (`render-transport.ts`), robots.txt — обычный HTTP; E2E на `example.com`: `status=done`, `rendered=t`, 5 находок; хендлер `crawl` пишет `crawl_pages.rendered`; Docker/K8s из документации вычеркнуты |

## 7. Как проверить статус своими руками

```bash
pnpm install
cp .env.example .env                 # заполнить DATABASE_URL, BETTER_AUTH_SECRET, SETUP_CODE, LLM_*
pnpm db:migrate                      # единый runner: advisory-lock, бэкап, транзакция
pnpm gates                           # typecheck + lint + test + gitleaks + license + import-graph + rules
pnpm web:dev                         # http://localhost:3000
pnpm worker:dev                      # service-lane
# browser-lane — отдельный процесс, см. docs/operations.md §7
```

Живая проверка ключевых сценариев — `apps/worker/scripts/e2e-*.ts` (quick audit, tool run, evidence GC,
полная диагностика). Для Wordstat: экспорт куков в файл вне репозитория и `WORDSTAT_COOKIES_PATH`,
подробности — `docs/operations.md`.
