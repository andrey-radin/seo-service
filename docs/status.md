# Статус проекта — SEO-center (срез на 2026-11-30)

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
| Репозиторий | HEAD `58ceceb`; content integration и подключение Вебмастера закоммичены и запушены в `origin/main` |
| Ключевой коммит | `58ceceb` — content integration + Вебмастер OAuth + исправление истории индексации |
| Тесты | Без тестовой БД: **194 файла / 1995 passed / 23 skipped**. С `TEST_DATABASE_URL`: **199 файлов / 2017 passed / 1 skipped**, включая operational schedule PostgreSQL integration |
| Проверки | `pnpm gates` с тестовой БД прошёл: typecheck, lint, 2017 tests, gitleaks, license, import-graph, rules-gate; production build и authenticated UI-smoke прошли |
| Продукт | «SEO-center», UA `SeoCenterBot/1.0`; добавлены content lifecycle/review/PR publication/scheduler/growth |
| Стек | Next.js 16 (App Router) + Node worker + PostgreSQL 18, Drizzle, pnpm; Redis не используется |
| Релиз | F0–F6 baseline готов; content integration, центр действий, KPI, инкрементальный мониторинг, recurring monitoring/neuro и SEO-прогноз реализованы; миграции `0108`–`0124` применены к локальной `seo_service` и с нуля к `seo_service_test`; живые GitHub/deploy не проверялись |

**Валидные поверхности:** веб (UI на русском), REST API v1 (read-only), SSE-уведомления,
Admin UI, фоновый воркер (service-lane + browser-lane), 14 доменных пакетов, **61 инструмент**
(23 T1 / 32 T2 / 6 T3; в UI 23 основные + 17 advanced), **9 сценариев**, 24 навыка. Публичные guest-share ссылки и
согласия/риски §25 из продукта удалены.

## 2. Карта фаз ТЗ

| Фаза | Статус | Что получилось / оговорка |
| --- | --- | --- |
| F0 Фундамент | ✅ готово | монорепо, CI/gates, нативный install, схема+миграции, better-auth/bootstrap, UI-каркас, доноры+NOTICE, спайки, seed, restic/escrow |
| F1 Шасси | ✅ готово | очередь `SKIP LOCKED`, reclaim/DLQ, кредиты (резерв/возврат/ledger), redaction, health, audit-log; согласия удалены |
| F2a crawler-core | ✅ готово | реальный обход, SSRF на каждом hop, robots, charset/IDN/PSL, evidence CAS |
| F2b audit-domain | ✅ готово | реестр 14 правил §17.22 + 21 правило `extra_audit`, скоры с версиями, TO DO, идемпотентность |
| F3 Первый релиз | 🟢 почти готово | 21 из 23 карточек T1 полностью; `webmaster_queries`/`region_binding` частично (NET API); остальные обработчики и UI-загрузка файлов сделаны (см. §3) |
| F4 Навыки + LLM + TO DO | ✅ готово | триаж 24 навыков, prompt-injection/evidence/eval/drift, каталог и выбор модели per-task, волна 2 (images/outlinks/конкуренты/metatags/topics). Подтверждения и сбор LLM-политик удалены по решению владельца |
| F5 GEO/AEO + нейро v1 | ✅ готово | GEO/AEO Advanced Module (патч v3.8.1 ч.1), нейро Яндекс/AI Overview, честные скоры, wave-2 навыки |
| F5b SERP + T2 + нейро extended | ✅ готово | SERP cloud/browser, 25 карточек T2, 6 движков нейро, cross-project SERP-кэш, `parser_canary`, LLM-уровень citation quality по квоте |
| F6 Прод + SaaS | ✅ готово | REST v1 + ключи (hash/scopes/rate), **RLS (0104)**, нагрузка 10 000×3 (~58 rps), DR drill (restic, restore <1с), docs final. Guest share удалён из продукта. Оговорка: rate-limit in-memory на процесс; внешние вебхуки не подключены |

## 3. Реализованные блоки (по коду)

**Инструменты (`packages/tools/src/t1.ts|t2.ts|t3.ts|t-content.ts|t-growth.ts`, реестр §15).** Всего 61 карточка.
Статус ниже — по наличию рабочего обработчика, а не по наличию карточки в реестре.

### T1 — базовый (`tier=T1`, 23 карточки)

| Статус | Инструменты |
| --- | --- |
| ✅ реализовано (21) | `topvisor_import`, `list_import`, `list_ops`, `wordstat_collect`, `suggest_collect`, `lemma_group`, `quick_audit` (включая `renderJs`), `text_analyzer`, `zone_relevance`, `seo_tags`, `site_structure`, `tech_checks`, `sitemap_audit`, `generators`, `ai_bot_access`, `traffic_sync` (реальная Метрика), `kpi_calculator`, `project_export`, `project_delete`, `url_groups`, `project_events` |
| 🟡 частично (2) | `webmaster_queries` и `region_binding` — корректные endpoint'ы Вебмастера `/search-queries/popular` и `/search-queries/all/history` отвечают 200 (проверено 2026-11-30), но джоба `integration_sync` их ещё не использует; `/regions/` отдаёт 404. Карточки остаются частичными по коду, а не из-за scopes |

**Как работают импорты (2026-11-25):** `POST /api/import-files` кладёт CSV/TSV/TXT в
`UPLOAD_DIR/imports` и пишет строку `import_files`; в форму запуска передаётся только
`importFileId`. Хендлеры `generic_import`/`topvisor_import` читают файл по id из БД,
не принимая путь от пользователя (§8 import-safety), поддерживают `dryRun` и минус-слова.

**Вебмастер (живое подключение, 2026-11-30):** OAuth-приложение (`YANDEX_OAUTH_CLIENT_ID` /
`YANDEX_OAUTH_CLIENT_SECRET`) и токен записаны только в локальный `.env`; аккаунт
`user_id=167128403`, 160 подтверждённых хостов, рабочий хост `https:qegg.ru:443`
(совпадает с доменом счётчика Метрики `95208675`). Проверено через `@seo/integrations`:
`webmasterHosts` → 160 хостов, `webmasterLinks` → 161 внешняя ссылка,
`webmasterIndexing` → 280 страниц в индексе на 2026-11-22 (было 284 на 13 ноября).
Заодно исправлен разбор истории: число страниц в поиске берётся из
`/search-urls/in-search/history`, а не из `/indexing/history` (там HTTP-статусы робота).
Секреты в репозиторий не попадают.

### T2 — продвинутый (`tier=T2`, 32 карточки) — ✅ все имеют обработчики

`serp_position_check`, `serp_top`, `serp_metrics`, `competitors_discovery`, `index_check`,
`index_submit`, `bulk_site_analysis`, `cannibalization`, `cluster_by_top`, `query_analysis`,
`competitor_semantics`, `optimization_score`, `copywriting_brief`, `html_editor`,
`full_diagnostics`, `mirrors_subdomains`, `extra_audit_categories`, `yandex_filters`,
`neuro_spot_check`, `neuro_monitoring`, `monitoring`, `seo_tags_by_query`, `psi_bulk`,
`speller_check`, `ai_bot_logs`, `content_plan`, `content_produce`, `content_refresh`,
`content_release`, `near_duplicate_audit`, `image_cover`, `growth_advice`.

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

### Сценарии (`packages/tools/src/pipelines.ts`, 9) — ✅

`quick_audit`, `full_diagnostics`, `monitoring`, `neuro_monitoring`, `competitors`,
`semantics`, `seo_tags_by_query`, `content_produce`, `content_release`. Оркестратор —
`pipeline_orchestrator`, планирование через `buildPipelinePlan`, резерв кредитов общий на run.
`content_produce` проходит plan/copywriting/brief/draft/edit/fact_check/gate;
`content_release` выполняет publish или rollback точной версии.

### Инфраструктура и сервисы — ✅

- Очередь на PG `FOR UPDATE SKIP LOCKED`; narrow claim broker при FORCE RLS; heartbeat/`worker_down`;
  run-first reclaim stale + recovery dead/unsettled; tenant finalization; recursive dependency cascade;
  fenced zero-spend cancellation и durable per-unit settlement без двойного refund.
- Лейны: `service` и `browser`; Playwright — только browser-lane (§28.28).
- Evidence CAS `sha256 → data/evidence/xx/<sha>.json.gz` + `evidence_objects`/`report_evidence_refs`; GC по retention.
- Отчёты: CSV UTF-8 BOM, XLSX (anti-formula), DOCX (детерминированный OOXML-писатель), Markdown; единый project results UI. Скачивание проверяет доступ к проекту и корректно отдаёт отчёты worker runs с `runId`.
- REST v1 `/api/v1/**` (Bearer, scopes=`read`, rate-limit, RLS); публичные share
  маршруты удалены, исторические таблицы не дропаются.
- UI: двухколоночный shell с сайдбаром; `/` — attention dashboard, `/tools` —
  23 основные + 17 advanced операций без сценариев, `/scenarios` — «SEO-работы»,
  `/projects/<id>` — единый project shell с вкладками Обзор/План работ/Контент/
  Мониторинг/Результаты/Настройки, `/runs`, `/admin`, `/settings` (фактические env,
  API-ключи только admin, без согласий/share), `/notifications` (SSE).

### Content lifecycle и публикация — ✅ код реализован, локально проверен

- Project-bound API/UI: список и карточка статьи, immutable versions, 12 evidence/quality gates
  (включая warning-oriented `expertise_eeat`), review точной версии, publish/rollback,
  GitHub PR targets и история публикаций.
- GitHub adapter создаёт отдельную ветку и PR без push в base branch; `published` только после
  live verification robots/noindex/canonical/metadata/content digest.
- Durable schedules создают server-side frozen snapshot через реальный tool registry;
  cron/DST, occurrence idempotency, leases, pause/resume/disable и notification outbox.
- Growth: near-duplicate audit, локальная SVG-обложка, evidence-based recommendations с expiration,
  read-only `/projects/[projectId]/recommendations` и `refresh_candidate` для старых live-версий.
- Donor improvements: semantic page plan с freshness/min-shows/used-key фильтрами, competitor
  content gaps только для tracked domains, quick-audit content/link insights, own-page SEO tag
  рекомендации и neuro monitoring с `ai_bot_access`/`llms.txt`.
- Tenant boundary: explicit workspace context, FORCE RLS, composite same-workspace/same-item FK;
  DTO не раскрывают frozen payload, tenant identity или credentials.
- «План SEO-работ» `/projects/[projectId]/actions`: существующие задачи `todo_tasks`
  группируются по правилу, получают статус, исполнителя, срок, причину игнорирования
  и кликабельные затронутые URL; `quick_audit` автоматически запускает `todo_build`.
- KPI-панель проекта сравнивает 28-дневные окна Метрики, целей и позиций; редакционный календарь показывает материалы, владельцев и ближайшие расписания.
- Инкрементальный мониторинг сохраняет audit snapshots и показывает новые/исчезнувшие/ухудшившиеся findings, изменения страниц и групповые алерты.
- Recurring monitoring/neuro использует тот же durable scheduler, что и content schedules:
  frozen pipeline snapshot, cron/DST, occurrence idempotency, leases и retry. UI проекта
  позволяет выбрать частоту/время, prompt set и нейросети, поставить паузу/возобновить/отключить.
  Внешние Telegram/email-дайджесты пока не подключены.
- SEO-прогноз возвращает conservative/base/upside диапазоны, confidence, допущения и missing signals; не выдаёт гарантию.
- Pre-publication gate учитывает каннибализацию и план внутренних ссылок; refresh score использует возраст, live verification, gates, facts и position drop.
- LLM budget context `{workspaceId, runId}` изолирован через `AsyncLocalStorage` между concurrent jobs; tenant/system DB-запросы последовательны на одном checked-out connection.
- LLM поддерживает per-task override и admin-preset «умная + простая» для сложных
  (`diagnostics_narrative`, `content_generate`, `project_chat`, `citation_quality`)
  и рутинных (`meta_tag_edit`, `topics_generate`) задач.
- Главная отвечает на «что требует внимания сейчас», а не дублирует `/projects`.
  Из 61 обработчика каталог показывает 23 основные операции и 17 advanced;
  сценарии вынесены в «SEO-работы», действия проекта — в project shell.
  Health ring без SEO-оценки показывает `—`.
- SQL `0108`–`0124` применены к подтверждённой локальной `seo_service`: `0115` разделяет runtime/schema-owner/
  deployment admin, `0116` сохраняет durable release artifact до GitHub, `0117` выравнивает
  денежную precision, `0118` добавляет claim broker, `0119` — settlement fence и legacy
  reconciliation, `0120` — durable cancellation, `0121` — reclaim broker, `0122`/`0123`
  устраняют неоднозначные PL/pgSQL-ссылки в reclaim, `0124` расширяет schedule kinds.
  Повторный `pnpm db:migrate` сообщает `no pending migrations`, admin RLS-verifier возвращает
  ноль строк. Drizzle snapshots `0006`–`0008` синхронизированы без schema drift. Отдельная
  `seo_service_test` создана и мигрирована с нуля; полный PostgreSQL/RLS/FK/locking/concurrency
  suite — 2017 passed / 1 skipped, включая operational schedule create→claim→frozen-run.
  Живые GitHub/deploy, restic restore drill и LLM quality не проверялись.

## 4. Что НЕ реализовано (явный список)

**Код/функции:**
1. Production-проверка content integration: локальные и fresh-install миграции, RLS-verifier,
   PostgreSQL integration-suite, реальный queue-run и UI-smoke пройдены; живой GitHub PR/deploy,
   restic restore drill и качество LLM-контента не проверены. На другой базе миграции применять
   только после подтверждения окружения и backup.
2. Отдельный глобальный `/monitoring` UI, Telegram/email/Web Push и платные image providers
   не входят в content-срез; проектный `/projects/[projectId]/monitoring` уже добавлен.
3. `webmaster_queries`/`region_binding` — endpoint поисковых запросов/региона для
   текущего токена Вебмастера недоступен; результат честно `unavailable` (EXT-02).
4. Wordstat через **Yandex Cloud API** — не реализован; выбран браузерный путь
   (`wordstat_collect`). Ключ `YANDEX_CLOUD_WORDSTAT_API_KEY` при желании владельца.
5. Яндекс.Директ (прогноз бюджета/подбор слов) — EXT-04, T3-01, нет аккаунта.
6. T3-05 «Прочее»: PDF-отчёты (print CSS), Web Push/email, ПФ-аудит Метрики,
   рекламные блоки Директа в SERP, LanguageTool, эмодзи/QR/синтаксис — не начато.
7. Сезонность Wordstat (динамика по месяцам) — накопленной истории нет, честно не считается.
8. ИКС — публичного API нет, поле `null` с пометкой.
9. Собственные полевые LCP/CLS/INP и полный WCAG-контраст не измеряются; PSI field metrics
   surfaced только когда их возвращает внешний источник, статические a11y/perf-признаки остаются.
10. Общий rate-limit для мульти-инстанса web (сейчас in-memory на процесс).
11. Внутренний `/api/internal/alerts` и restic webhook-ready scripts готовы, но живой Uptime Kuma/restic repository и доставка алертов не настроены.
12. Для маркетолога без CMS/кода ещё нет визуального редактора статьи, импорта
    ручного черновика и готового handoff-пакета (HTML/Markdown/DOCX, title/H1/meta,
    ALT, внутренние ссылки, инструкция для разработчика). Текущая content-цепочка
    ориентирована на LLM/version/gates и GitHub PR, а не на ручной no-code процесс.
13. Нет project-level мастеров OAuth/проверки подключения для Метрики, Вебмастера,
    GSC и CMS: значительная часть интеграций пока настраивается глобальными env.
14. JSON-LD можно проверять как технический признак, но нет пошагового мастера
    схем по типу страницы, инвентаря, объяснений ошибок и preview Rich Results.
15. GSC-данные не синхронизируются; Вебмастер для текущего host возвращает
    индексацию `unknown`, а его ссылки не включены в общий aggregate/report.
16. Нейро-мониторинг умеет выбирать существующий набор промптов, но не создавать
    наборы в UI. Expansion/frequencies семантики не передаются автоматически в `lemma_group`.
17. Нет специализированных recurring-алертов для индексации, позиций/трафика,
    uptime, redirect chains, backlinks и conversion goals; текущий monitoring —
    прежде всего дифф SEO-аудита. Описание `full_diagnostics` не должно читаться
    как полное покрытие Вебмастера/GSC.
18. REST API v1 оставлен для внутренних автоматизаций/BI. Панель ключей доступна
    только администратору; для ручного SEO-маркетолога API-ключ не требуется.

**Ранее открытые, теперь закрытые пункты** перенесены в `docs/phase-f0-f2-report.md` с указанием ID
(EXT/T3/QA/UI/PH). Открытые — остаются в `docs/open-questions.md`.

## 5. Внешние доступы и блокеры (актуально)

| ID | Что | Статус на 2026-11-30 |
| --- | --- | --- |
| EXT-01 | Yandex Cloud | **частично разблокирован**: Search API v2 работает с AI Studio-ключом (`YANDEX_SEARCH_API_KEY`); cloud Wordstat API не используется — частотность собирает `wordstat_collect` через браузер с куками |
| EXT-02 | GSC / Вебмастер / Метрика OAuth | **Метрика и Вебмастер подключены**: счётчик `qegg.ru` (95208675), дневные срезы Метрики пишутся в `traffic_daily`; Вебмастер — `user_id=167128403`, host `https:qegg.ru:443`, 160 хостов, живые индексация/ссылки. GSC OAuth отсутствует; запросы через `/search-queries/*` доступны, но обработчик `webmaster_queries` пока их не читает; `/regions/` → 404 |
| EXT-03 | `GOOGLE_PSI_API_KEY` | открыт; `psi_bulk` честно отказывает без ключа |
| EXT-04 | Яндекс.Директ | открыт, «позже» по ТЗ |
| EXT-05 | Провайдер эмбеддингов + pgvector | **закрыт**: `vector 0.8.6` установлен в PostgreSQL 18 (миграция 0106, HNSW `vector_cosine_ops`); локальный провайдер работает без внешнего ключа, OpenAI-совместимый — опция |
| EXT-06 | `playwright-core` | **закрыт для wordstat**: пакет есть в `apps/worker`, хендлер работает; браузерный рантайм проверен на странице Wordstat |
| EXT-07 | TopVisor | **закрыт**: загрузка файла через `/api/import-files`, хендлер `topvisor_import` с `dryRun`, парсер и канонические позиции (`source=topvisor`) работают; маппинг колонок берётся из синонимов |
| EXT-08 | crt.sh | нестабильность внешнего сервиса (`mirrors_subdomains` → `source_unavailable`) |
| EXT-09 | LLM-провайдер | частично: `/v1/chat/completions` отвечает 200; качество генерации и баланс провайдера — под вопросом (живые прогоны контента не проверены) |
| LLM-01 | Privacy LLM-провайдера | **закрыто удалением функции**: сбор privacy-фактов, режимы `strict/relaxed/custom` и подтверждения модели больше не используются; запросы идут выбранному провайдеру, выбор модели — по каталогу/настройкам |

## 6. Что появилось после последнего обновления доков (2026-11-23 → 27)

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
| 29 ноя | рабочее дерево, без коммита | Content lifecycle/immutable versions/12 gates/review; GitHub PR publish+live verification+rollback; durable schedules/outbox; growth-инструменты; tenant FK/RLS hardening; LLM `{workspaceId, runId}` context; queue claim/reclaim/cancellation/settlement brokers; центр SEO-действий, KPI/воронка, editorial calendar, audit diff/monitoring, SEO-прогноз, cannibalization/internal-link gate, refresh score; production preflight, restic layout и internal alert endpoint; последовательные DB-запросы на одном connection. WOLF: TopVizor 659 запросов, Wordstat 21 515 строк и покрытие 99,85%, Метрика 89 011 визитов, sitemap-aware аудит 372 HTML. Миграции `0108`–`0123` применены к рабочей и fresh test БД, RLS-verifier чист, 21/21 PostgreSQL integration, queue run `done`, UI-smoke 61 инструмент + 9 сценариев + content/recommendations без ошибок. Полный suite: 190 файлов / 1999 passed, 1 skipped; typecheck/lint/gitleaks/license/import-graph/rules зелёные. Последующий cleanup 29 ноя: удалены share/revoke и все acceptance/consent flows, главная стала attention dashboard, инструменты разделены на основной/служебный каталог, добавлен LLM-preset «умная + простая», исправлены `content_release.projectId` и невалидные финальные `report_render` в competitors/semantics; unit-suite — 186 файлов / 1973 passed / 22 skipped; `pnpm gates` и production build зелёные. UI-smoke: 61 инструмент (45 основных + 16 служебных), 9 сценариев, главная/настройки/LLM и 6 проектных страниц WOLF — без ошибок; удалённые share/acceptances маршруты возвращают 404 |

| 29 ноя | UX simplification, без коммита | `/tools` разделён на 23 основные + 17 advanced операций; сценарии убраны из каталога и переименованы в «SEO-работы»; добавлен единый project shell с results/settings; импорт/экспорт/удаление/интеграции перенесены в проект; API-ключи только admin; исправлено скачивание worker-отчётов с `runId`. `pnpm gates`: 191 файл / 1978 passed / 22 skipped; production build и UI-smoke: 40 tool forms + 9 сценариев + 9 проектных страниц, report download 200, без console errors |

| 29 ноя | recurring monitoring, без коммита | `content_schedules` расширена kinds `monitoring`/`neuro_monitoring` (`0124`); добавлен project API и UI частоты/времени/промптов/движков; frozen pipeline валидируется в repository/worker; raw claim `timestamptz` нормализуется в `Date`. Миграция применена к рабочей и test БД; gates с test БД — 199 файлов / 2017 passed / 1 skipped; UI-smoke operational API — 200 |

## 8. Продуктовый аудит для SEO-маркетолога (2026-11-29)

Вывод: движок и обработчики сокращать не нужно. 61 карточка — нормальный технический
реестр, но плоский каталог был перегружен. Правильная единица продукта — рабочий
контур «источник → анализ → план → контент/исправление → проверка результата», а
не число инструментов.

| Область | Решение |
| --- | --- |
| Инструменты | Сохранить все 61 обработчиков, но показывать 23 основные операции по категориям и 17 advanced свёрнутыми; действия проекта вынести в project shell |
| Главная | Только внимание/приоритеты; каталог проектов остаётся на `/projects` |
| Сценарии | Оставить 9 как готовые цепочки, но не добавлять новые, пока не исправлены recurring monitoring, prompt-set neuro и передача семантики в лемматизацию |
| Контент | Следующий продуктовый приоритет — ручной черновик + no-code handoff/CMS workflow, а не ещё один генератор |
| Structured data | Добавить мастер JSON-LD с типом страницы, валидацией и human-readable объяснением |
| Интеграции | Project-level connection/test wizard; GSC sync; честные частичные покрытия Вебмастера |
| Мониторинг | Следующий шаг — настраиваемые деградации индексации/позиций/трафика/uptime/редиректов/целей, затем дифф аудита как один из сигналов |
| API | Сохранить для интеграций и внутренних скриптов; показывать только администратору, не делать обязательным для маркетолога |

Оценка зрелости: операционная основа и доказанная техническая часть уже сильные;
главный продуктовый разрыв — закрыть путь от SEO-рекомендации до внесения изменений
человеком без CMS, GitHub или написания кода.

## 9. Сверка с донорами без SMM (2026-11-29)

Проверены `vasin-k-i/seo-factory-starter` и `andreyradin2017-beep/seo-center`.
Пункты 3–9 starter закрыты; пункты 1–2 и 10–11 остаются открытыми/отложенными.
Из исходного `seo-center` сильнее всего переняты аудит, immutable content versions,
результаты, аналитика и project context; его OpenCode/Python orchestration не копируется.

| Приоритет | Незакрытая возможность | Текущее состояние |
| --- | --- | --- |
| 1 | GSC OAuth, query/page sync, project-level connection/test wizards | Нет OAuth/sync; Вебмастер частично покрыт |
| 2 | Recurring audit/neuro schedules и внешние daily/weekly digests | Monitoring/neuro schedules реализованы на общем durable scheduler; внешние daily/weekly digests отсутствуют |
| 3 | Post-release IndexNow/Webmaster/GSC sitemap ping | Публикация проверяет live URL, но не ставит индексацию |
| 4 | Wordstat dynamics, OpenGraph/Microdata depth, uptime/backlink quality | Базовые частоты и schema checks есть; полные donor-отчёты отсутствуют |
| 5 | Manual draft import, editor и developer/CMS handoff | Immutable versions есть; no-code редактирование и handoff отсутствуют |
| 6 | Result preview/delete/retention, competitor fresh-content watcher, tag/sitemap exclusions | Новый results UI даёт поиск/фильтры; остальные функции отсутствуют |

Сознательно не переносятся: Python second runtime, CSV/JSON orchestration, file locks,
прямой push в main, destructive git rollback, in-place DOCX overwrite, whole-machine
архивы с OpenCode/OmniRoute secrets. Дефект скачивания отчётов с `runId` найден при
сверке и исправлен регрессионным тестом.

## 10. Как проверить статус своими руками

```bash
pnpm install
cp .env.example .env                 # заполнить DATABASE_URL, BETTER_AUTH_SECRET, SETUP_CODE, LLM_*
pnpm db:migrate                      # единый runner: advisory-lock, бэкап, транзакция
pnpm gates                           # typecheck + lint + test + gitleaks + license + import-graph + rules
# При proxy-dependent DNS test: NODE_USE_ENV_PROXY=0 pnpm gates
# Для PostgreSQL integration: задать TEST_DATABASE_URL тестовой БД с ролью, допускающей RLS bypass-probe
pnpm web:dev                         # http://localhost:3000
pnpm worker:dev                      # service-lane
# browser-lane — отдельный процесс, см. docs/operations.md §7
```

Живая проверка ключевых сценариев — `apps/worker/scripts/e2e-*.ts` (quick audit, tool run, evidence GC,
полная диагностика). Для Wordstat: экспорт куков в файл вне репозитория и `WORDSTAT_COOKIES_PATH`,
подробности — `docs/operations.md`.
