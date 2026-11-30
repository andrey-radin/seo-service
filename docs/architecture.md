# Архитектура SEO-центра «SEO-center»

Платформа SEO/GEO/AEO-аудита и мониторинга. Монорепозиторий TypeScript (strict),
PNPM workspace, Next.js (web), отдельный worker-процесс, PostgreSQL (Drizzle ORM).

Историческое ТЗ v3.7.1 удалено из репозитория как устаревшее; актуальные границы
и отклонения от задуманного — в `docs/status.md` и `docs/open-questions.md`.
Живая детализация — исходники.

## 1. Репозиторий

```
apps/web/                  Next.js 16 (App Router), UI ru, auth, SSE, health
apps/worker/               единственный вычислительный воркер (один процесс — один lane)
packages/core/             SEO-правила + хелперы + манифест правил (rules-manifest.json)
packages/content/          lifecycle статей: plan/brief/draft/fact-check, immutable versions, evidence gates
packages/crawler/          (F2) fetch, robots, sitemap
packages/db/               схема Drizzle + репозитории (seeds/migrations)
packages/importers/        импорт TopVisor/файлов
packages/integrations/     адаптеры Яндекс Cloud / Google PSI / OpenCode Go / GitHub PR
packages/llm/              LLM-провайдеры и политика бюджета
packages/neuro/            нейро-мониторинг (F3/F2b)
packages/reports/          генераторы отчётов «SEO-center»
packages/retrieval/        read-only чат по данным проекта: BM25-lite + цитаты (F-T3-04)
packages/serp/             SERP-движки (wordstat-api.js донор)
packages/shared/           Zod-контракты, env, security, PSL, словари, лемматизатор
packages/skills/           SKILL.md (git-managed) + триаж навыков (F4: тип/волна/зависимости)
packages/tools/            реестр функций + pipeline-шаблоны
infra/                     Caddyfile, install-скрипты, restic, systemd/WinSW-юниты
docs/                      архитектура, эксплуатация, пользовательская
```

Порядок слоёв: `shared` ← `{core, db, tools, content, crawler, llm, neuro, reports, serp,
importers, integrations, skills}` ← `{worker, web}`. Кольцевые зависимости и клиентские
импорты node-only пакетов запрещены и проверяются `scripts/import-graph.mjs`.

## 2. Процессы (нативный деплой, ПК владельца)

- **PostgreSQL** — служба, единый источник данных.
- **Caddy** — обратный прокси + TLS (Let's Encrypt), заголовки безопасности, SSE без буферизации.
- **web** (Next.js) — UI + API; без тяжёлых задач.
- **service-worker** — обработка job лейна `service` (crawl/llm/report/serp/neuro).
- **browser-worker** — лейн `browser`, управляет headed Chromium через PM2 в
  интерактивной пользовательской сессии (§23.1).

Связь: `worker ↔ Postgres (jobs SKIP LOCKED) ↔ web (SSE через LISTEN/NOTIFY)`.
Browser-профили не имеют доступа к БД; наружу не публикуются.

## 3. Очередь джоб (worker + репозитории `packages/db`)

- `enqueueRun/enqueueUnit` — постановка, единый оркестратор пайплайнов
  (`pipeline_orchestrator`, `run_id → runs(kind='pipeline')`). Приёмка согласий и
  подтверждений передачи данных не проверяется: соответствующие UI/API/repository
  функции удалены по решению владельца.
- `claimNextJob` — `FOR UPDATE SKIP LOCKED`, запись `locked_by/locked_at`; узкий
  `SECURITY DEFINER` broker из `0118` разрешает cross-workspace claim при FORCE RLS,
  не расширяя runtime DML-права.
- Heartbeat: worker пишет `worker_heartbeats`, web `/readyz` проверяет БД и живость
  worker-процесса; migration journal относится к deployment-проверке и возвращается
  как `migrations: null`.
- `reclaimStaleJobs` делегирует cross-workspace recovery узкому
  `SECURITY DEFINER` broker из `0121` (PL/pgSQL qualification fixes — `0122`/`0123`): candidate runs блокируются
  `FOR UPDATE SKIP LOCKED`, stale running jobs возвращаются в очередь/DLQ, а уже
  `dead` jobs с `credits_settled=false` включаются отдельно. Worker финализирует
  reclaimed dead jobs в tenant scope до dependency cascade/DLQ-уведомлений.
- `finalizeUnit` — списание кредитов, ретраи (`retried:true`), исчерпание попыток → `dead` (DLQ).
  Claim fencing использует точные `workerId + attempts`; durable `jobs.credits_settled`
  из `0119` не даёт гасить резерв повторно при recovery.
- `failDependentJobs` — рекурсивный транзитивный каскад зависимых unit
  (refund `dependency_failed`), а не только непосредственных children.
- `requestRunCancel` блокирует run до jobs и выставляет durable
  `runs.cancel_requested`; queued/paused jobs immediately получают `cancelled`,
  очищенный lease и zero-spend settlement; running jobs завершаются cooperatively
  через `broker_is_job_cancel_requested` + `releaseJobLock`. Claim/materialization
  проверяют marker, а финализация перекрывает даже успешный результат нулевым spend.
- Admin retry/discard используют тот же run-first lock order. Retry восстанавливает
  резерв уже settled dead job ровно один раз, discard гасит queued/paused reserve at zero.
  Materialized orchestrator нельзя retry/discard напрямую: сначала обрабатываются его units.
  POST определяет владельца через broker и выполняет mutation/audit только в workspace scope.

Кредиты: резерв на orchestrator-юните (`reserveCredits:false` на шагах,
`deferSettlement:true` на финализации). Шаги гасят собственные части резерва.
Frozen plan валидируется рекурсивно; materialized children должны совпадать с owning
project, общей сметой, unit positions, kinds, idempotency keys и стоимости каждого unit.
Cleanup освобождает только непредставленную часть резерва, поэтому отмена orchestrator
не возвращает кредиты одновременно за parent и за уже materialized children.

### SEO operating layer

- Центр действий использует существующую `todo_tasks`: root-cause grouping, ручные статусы,
  assignee/due date и ignore reason; findings остаются immutable evidence.
- `quick_audit` включает zero-cost `todo_build`, поэтому аудит автоматически обновляет действия.
- Проектная KPI-панель агрегирует Метрику, цели и позиции за равные 28-дневные окна; пустой
  источник возвращает `null`/`н/д`.
- Audit snapshots в `project_snapshots` сравниваются чистым `diffAuditSnapshots`: baseline,
  new/resolved/worsened/improved findings, page changes, sitemap diff и root-cause alerts.
- `computeSeoForecast` — детерминированный planning heuristic с диапазонами, confidence и
  явными допущениями; UI не представляет его как гарантию.
- Content gate объединяет near-duplicate и ranking cannibalization, сохраняет план внутренних
  ссылок; refresh score учитывает возраст, verification, gates, facts и position drop.
- Metrika goals сохраняются в monitoring manifest; editorial calendar читает материалы,
  владельцев и расписания без второй системы планирования.
- LLM-настройки остаются per-task: `diagnostics_narrative`, `content_generate`,
  `project_chat`, `citation_quality` образуют сложную группу, `meta_tag_edit` и
  `topics_generate` — простую. Admin-preset назначает две модели сразу, сохраняя
  индивидуальные overrides и fallback-цепочки.
- Project shell — единый layout для `/projects/<id>/*`: общий заголовок, вкладки,
  контекстный запуск с закреплённым проектом и единые results/settings. Каталог
  инструментов содержит только standalone операции; scenario wrappers и project actions
  скрыты из него, но остаются доступны через API.

## 4. Auth и доступ

- **better-auth** (email/password), drizzle-адаптер. Регистрация закрыта: bootstrap
  создаёт admin один раз через `/api/setup` с `SETUP_CODE`; sign-up извне → 403.
- Роли `user`/`admin` и `workspace_id` хранятся в нашей таблице `users`
  (better-auth их не знает). `requireAdmin` защищает admin-API.
- Cookie: HttpOnly, SameSite=Lax, `__Host-` префикс в production.
- **REST API v1** (F6): `/api/v1/**` аутентифицируется Bearer-ключом внутри
  route-handler'а, поэтому `proxy.ts` пропускает этот префикс без cookie. Ключ
  хранится как `sha256`, привязан к `user_id` и `workspace_id`, проверяется на
  `disabled` и `blocked_at` владельца; scopes (`read`) и лимит — в `api_keys`.
  Чтение идёт через `packages/db` (`repos/api.ts`), наружу не отдаётся
  `runs.manifest`. Контракт — `docs/api-v1.md`.
- **Публичные отчёты:** guest-share UI/API и `/share/<token>` удалены. Таблицы
  `share_links`/`share_link_views`, исторические миграции и RLS-контракты сохранены,
  чтобы не выполнять необратимую миграцию; новых публичных ссылок продукт не создаёт.
- **RLS:** исходные `0104` policies расширены миграцией `0108_rls_hardening`: web/worker
  выставляют tenant context через `DbHandle.withWorkspace`/`withSystem`, tenant-таблицы
  используют `FORCE ROW LEVEL SECURITY`, а pre-auth/broker lookup вынесены в узкие
  `SECURITY DEFINER` helpers. Сам `AsyncLocalStorage` хранится в process-wide
  `globalThis`, чтобы отдельные Next.js server/SSR module graphs использовали один
  tenant context. Запросы внутри одного scope последовательны: node-postgres не
  поддерживает concurrent query на checked-out `PoolClient`. `0113_content_tenant_fk_hardening` добавляет composite
  same-workspace/same-item FK и tenant-триггеры для `run_id`, поэтому ошибочный caller
  не может связать контент с чужим проектом, владельцем, версией или run. В репозитории
  есть integration-тесты с двумя workspaces, но без `TEST_DATABASE_URL` они skip;
  фактический прогон PostgreSQL/RLS в текущем рабочем дереве не подтверждён.

## 5. Уведомления (§24)

- Персистентность в БД + дедуп kind+entity+окно; UI — колокольчик/центр `/notifications`.
- Доставка SSE: `LISTEN notifications` → `/api/notifications/stream` (фильтр по userId).
- Durable outbox (`notification_outbox`, retry/lease) отделяет доменное событие от доставки;
  `0114` добавляет defaults `content.published`, `content.rolled_back` и
  `content.publication_failed` существующим workspaces без перезаписи пользовательских правил.
- Внешние источники (Uptime Kuma, restic, cron) → внутренний webhook
  `POST /api/internal/alerts` (shared secret) → notifications admin.

## 6. Безопасность (§8, §28)

- Секреты — только в `.env` (gitignore), master-key файл вне БД/git (0600), escrow offline.
- `gitleaks` в CI и install-скриптах; license-check; import-graph; rules-manifest gate.
- AES-256-GCM at-rest для credentials (порт донорского auth/crypto.ts), fail-closed.

## 7. Правила и манифест (§17.22)

`packages/core` содержит правила (id, impact, effort, severity, deps) и хелперы.
`rules-manifest.json` (генерируется `pnpm --filter @seo/core build:manifest`):
`core_helpers_version` + `shared_reachable_hash` + `rules[source_hash]` → `ruleset_version`.
CI-gate: правка хелперов/правил без bump версии → падение.

## 8. Миграции (§5.9, §23.10)

Единый runner (`packages/db/src/migrate.ts`): advisory-lock (42424242,1),
pre-flight для деструктивных (нет активных runs/jobs), авто-бэкап pg_dump,
транзакции, журнал `schema_migrations`. Дымовые миграции (триггеры/seed) — отдельными
SQL-файлами. `pnpm db:migrate`. `0003_schema_sync` — пустой Drizzle metadata baseline
для ранее добавленных SQL-only миграций; content/operational срез использует `0108`–`0124`
(RLS hardening, lifecycle, publication, scheduling/outbox, growth constraints,
tenant FK hardening, notification defaults). `0115_runtime_role_hardening` разделяет
schema-owner, runtime и deployment admin, `0116_durable_publication_artifact`
сохраняет точный release input до внешнего вызова, `0117_provider_budget_precision`
приводит денежные счётчики к шести знакам. `0118_queue_claim_broker` добавляет узкий
cross-workspace claim broker, `0119_queue_settlement_state` — durable per-unit settlement
fence и quiesced legacy reserve reconciliation; snapshot `0006` отражает metadata-изменение
`credits_settled` без дублирующей SQL-миграции. `0120_queue_run_cancel_state` добавляет
`runs.cancel_requested` и cancellation broker, `0121_queue_reclaim_broker` выносит
cross-workspace stale recovery в pinned helper; `0122`/`0123` исправляют неоднозначные
PL/pgSQL-ссылки в reclaim; snapshot `0007` содержит `cancel_requested`.
`0124_monitoring_schedules` расширяет schedule-kind constraint; snapshot `0008`
синхронизирован с новыми operational kinds.

Источник истины для RLS/FORCE RLS, role memberships и EXECUTE grants — SQL-миграции
и `infra/sql/verify-rls.sql`. Drizzle snapshots описывают metadata-схему, но не
объявляют RLS/policies и не заменяют admin-verifier. После `0115` runtime `seo`
не имеет доступа к `schema_migrations`; журнал и checksum проверяет migration runner,
а готовность приложения — нет.

## 9. Донаторы и лицензии

См. `THIRD_PARTY_NOTICES.md` — пин SHA, путь в HEAD, attribution-заголовки, запись
перед копированием кода (§0).

## 10. Вертикальный срез аудита (F3)

Путь одного `quick_audit`-run:

```
tool quick_audit → pipeline_orchestrator (head-джоба)
   → crawl        (service-lane, @seo/crawler)  + evidence в CAS
   → tool_run     sitemap_audit
   → report_render                              + report_evidence_refs
```

`full_diagnostics` (F-T2-14) — тот же оркестратор, одиннадцать шагов:

```
crawl → sitemap (tool_run) → checks (tech_checks, fromCrawl)
      → integrations (PSI + Вебмастер) → psi_top → extra_audit → filters
      → scores (tool_run score_refresh) → llm (llm_interpret)
      → todo (tool_run todo_build) → report_render
```

Шаг `checks` не знает URL на момент постановки плана: `fromCrawl: true` берёт
2xx/3xx-страницы из `crawl_pages` этого run-а. `scores` ждёт все findings-шаги
(`crawl`, `sitemap`, `checks`, `integrations`, `psi_top`, `extra_audit`, `filters`),
поэтому поздний producer не оставляет частичный скор. `llm` использует результаты PSI
и extra-audit, `todo` строит задачи детерминированно. `integrations`, `psi_top`,
`extra_audit` и `filters` помечены `optional` в frozen plan. Недоступность PSI/
Вебмастера сохраняется как `unavailable`, пустой PSI top и ошибка extra-audit дают
`completeness: 0`, а отсутствие краула для filters — явный `insufficient_data`.
Это не нулевые метрики и не ложный успех; обязательные validation/lane-ошибки
сохраняют обычную retry/DLQ-семантику.

- **Разделение ответственности**: `@seo/crawler` — только транспорт и обход
  (FetchResult: статус, заголовки, байты, TTFB, charset). Извлечение фактов
  (`extractPageFacts`) и правила живут в `@seo/core` — краулер не зависит от парсера.
- **Порт `DomainStore`** (`apps/worker/src/handlers/store.ts`): обработчики не видят
  SQL. `createDbDomainStore` — продовый адаптер, тесты подменяют стором в памяти
  (`test-support.ts`), как `WorkerQueue` для очереди.
- **Идемпотентность**: повторная попытка стирает прошлые результаты своего run
  (страницы, ссылки, findings перечисленных правил, SEO-скор) и пишет заново.
- **Артефакты**: CSV + Markdown на диске (`REPORTS_DIR/<run_id>/`), строки в `reports`;
  tool-результаты без своей таблицы §5.2 — в `runs.manifest` (например, `manifest.sitemap`,
  `manifest.aiBotAccess`).
- **Lane**: `crawl` с `renderJs: true` уходит в browser-lane и рендерит страницу через
  `@seo/worker/src/browser/render-transport.ts` (Playwright + Chrome); robots.txt читается
  обычным HTTP-транспортом, чтобы не ломать разбор строк.
- **Evidence (§7.2)**: `apps/worker/src/evidence` — CAS `sha256 → data/evidence/xx/<sha>.json.gz`
  (bundle: html + redacted headers + redirect chain + final_url + rendered) и запись в
  `evidence_objects` с `refcount`/`expires_at`. `crawl` кладёт sha в
  `crawl_pages.evidence_ref` и `findings.evidence_refs`, `report_render` связывает
  отчёты через `report_evidence_refs`; `evidence_complete` считают триггеры §5.8,
  а не код. Приёмник инжектится (`CrawlHandlerOptions.evidence`, `null` — не писать).
- **Уборка (§7.6)**: `evidence_gc` — отдельная service-джоба, не шаг аудита.
  Удаляет объекты с истёкшим `expires_at` и `refcount = 0`, сначала файл, потом
  строку; путь вне корня CAS не трогает, а пишет в `warnings`. Отчёт — в
  `manifest.evidenceGc`. Триггер §5.8 сам помечает refs недоступными.

### Tool-обработчики `tool_run`

| toolId | Что делает | Куда пишет |
|---|---|---|
| `sitemap_audit` | robots → sitemap/index → сверка с `crawl_pages` | `manifest.sitemap` |
| `ai_bot_access` | robots-политика для AI-ботов (справочник `ai_bots`) + валидация `llms.txt` + покрытие по краулу | `manifest.aiBotAccess` |
| `site_structure` (crawl, `mode`) | обход со scope → дерево по pathname: папки, страницы, глубины, `ownPages`/`pageCount` | `manifest.siteStructure` |
| `seo_tags` | Title/Description/H1 по списку URL, ширина сниппета, дубли, 14 правил §17.22; детерминированный TDH по шаблону (LLM — F4); URL может брать из `manifest.<step>` через `urlsFromStep` (F-T2-21) | `manifest.seoTags` + `findings` |
| `generators` | локальные генераторы `robots`/`sitemap`/`jsonld`/`utm`/`snippet_preview` по `params`; без сети и без выдуманных полей | `manifest.generators` |
| `html_editor` | очистка HTML по whitelist тегов/атрибутов: XSS, Word-мусор (`o:p`, `mso-*`), опасные схемы URL; вход — HTML или текст | `manifest.htmlEditor` |
| `score_refresh` | пересчёт SEO-скора §17.17 по сохранённым findings (шаг `scores` полной диагностики) | `manifest.scoreRefresh` + `scores(kind=seo)` |
| `todo_build` | TO DO из findings прогона: агрегация по правилу, impact/effort из реестра правил, lifecycle-дедуп | `manifest.todo` + `todo_tasks` |

`tech_checks` приходит не как `tool_run`, а как unit-джоба `checks` (так его собирает
`buildToolUnits`). Доп. аудит-категории (F-T2-16) — отдельный kind `extra_audit`:
он читает HTML из evidence прогона краула, поэтому в `checks` его подмешивать
нельзя — у `checks` другие входы (список URL) и другие находки.

| kind | Что делает | Куда пишет |
|---|---|---|
| `checks` | батч URL: статус, TTFB, redirect-цепочка по хопам, TLS, security-заголовки | `manifest.techChecks` |
| `extra_audit` | статические a11y (14 правил WCAG), perf (TTFB/размер HTML/блокирующие ресурсы/размеры картинок) и hreflang (self-ref, BCP 47, абсолютный href) по HTML из evidence конкретного прогона | `manifest.extraAudit` + `findings` + `scores(kind=a11y|perf)` |
| `text_analysis` | метрики §17.11 (тошнота/водность/леммы/объём), облако, сравнение с корпусом краула; `mode=zone_relevance` — распределение запросов по зонам и переоптимизация | `manifest.textAnalysis` / `manifest.zoneRelevance` |
| `lemma` | лемматизация/дедуп/минус-слова и кластеризация фраз по маскам (`lemma`/`mask`) без SERP; `saveAsSet` пишет `keyword_sets`/`keywords` | `manifest.lemmaGroup` + `keyword_sets`/`keywords` |
| `list_ops` | set-операции над списками строк/URL/фраз (`dedupe`/`intersect`/`difference`/`compare`/`normalize`), PSL и лемма-ключ | `manifest.listOps` + файл в `REPORTS_DIR/<run_id>/list-ops-<op>.txt` |
| `serp_collect` / `serp_position_check` | выдача по запросу: organic 1-based, `serp_features` отдельно, наши URL и каннибализация, кэш 24ч; `mode=serp_metrics` — краул-lite TOP-10 и сравнение метрик | `manifest.serp` (массив unit-отчётов) / `manifest.serpMetrics` + `serp_cache` + `positions` (source=serp) |
| `competitor_discovery` | discovery конкурентов по объединению фраз: `queries_seen`, top3/10/50, `V(d)`, SoV, Jaccard-близость, `co_visibility`, `site_type`, `direct_competitor` | `manifest.competitors` + `competitor_positions` + `competitor_candidates` + `competitor_snapshots` |
| `index_check` | индексация URL: `gsc_inspection` (свой домен), `webmaster` (честный `unknown`), `serp_site` (`site:`-оценка с `approximate`) | `manifest.indexCheck` + `index_checks` |
| `index_submit` | отправка на переобход: `indexnow` (только с key-файлом на домене), `webmaster` (квота до отправки), `gsc` (честный отказ) | `manifest.indexSubmit` |
| `domain_fact_check` | массовый анализ доменов: SSL по TLS, дата регистрации (RDAP), первая копия (Wayback), оценка индексации `site:`, зеркало; ИКС — «н/д» | `manifest.domainFacts` + `domain_facts` + `mirrors_cache` |
| `cannibalization` | конфликты URL по запросам (`multi_url`, `ranking_switch`, `multi_target`) + рекомендации перелинковки по графу краула | `manifest.cannibalization` + `todo_tasks` |
| `cluster_by_top` | кластеры набора фраз по пересечению TOP-10 (`soft`/`hard`), лидер по частотности Wordstat; фразы без ТОП — bucket `unclustered` | `manifest.clusterByTop` + `clusters`/`cluster_items` |
| `query_analysis` | интент (эвристика), коммерциализация по TOP+рекламе, конкурентность/геозависимость по overlap двух регионов, тематический словарь | `manifest.queryAnalysis` + `query_metrics` |
| `competitor_semantics` | краул сайта конкурента (≤500 страниц) → n-граммы title/H1/анкоров по леммам → кандидаты фраз; частоты из кэша Wordstat; `saveAsSet` пишет набор | `manifest.competitorSemantics` + `keyword_sets`/`keywords` |
| `optimization_score` | per-page скор URL×запрос: покрытие Title/H1/H2/body, текстовые метрики §17.11, опционально медиана ТОП-10; рекомендации и находки теми же 14 правилами §17.22 | `manifest.optimizationScore` + `scores(kind=optimization, scope=page)` + `findings` |
| `tz_copywriting` | ТЗ копирайтеру по ТОП-10: tf-idf по леммам (термины у ≥40% ТОП), кластеры H2 (≥30%), объём «медиана ±20%», подсветки из сниппетов; опц. наш URL для `underused` | `manifest.copywritingBrief` + `reports(format=docx)` + файл `copywriting-brief.docx` |
| `integration_sync` | срез внешних данных для полной диагностики: PSI по главной странице и история индексации Вебмастера; без ключей — честный отказ, а не пустые цифры | `manifest.integrations` |
| `llm_interpret` | нарратив по агрегатам прогона (скор, находки, техпроверки, интеграции, TO DO); ошибка провайдера → `status=unavailable` и fact-only | `manifest.llm` |
| `mirrors_check` | зеркала домена `http/https × www/non-www`: реальный ответ, цепочка редиректов, sha256 тела для склейки, robots/sitemap origin; главное зеркало — правилом (https + www-префикс входа) | `manifest.mirrors` + `mirrors_cache` + `findings` (`https_missing`/`http_status_error`) + `reports(xlsx)` |
| `subdomains_enum` | поддомены из Certificate Transparency (crt.sh, `%.domain`) → дедуп по apex → DNS-резолв; `indexed` всегда `null`; недоступность crt.sh — `source_unavailable` | `manifest.subdomains` + `subdomains_cache` + `reports(xlsx)` |
| `filters_check` | панель признаков §17.4: ББ-текст и переоптимизация по evidence последнего краула, падение трафика (медиана 4 недель по дням недели) и YoY ≥12 мес, падение показа, ИКС=0; SERP-выпадение честно `unavailable` без провайдера; вердикт «признаки X (уверенность N%)», дедуп 7 дней | `manifest.filters` + `filter_checks` + `todo_tasks` |
| `neuro_check` | нейро spot-check §13: живые сессии `browser_sessions` по 6 движкам, ≤20 промптов на движок, pacing 20–60 с; разбор ответа (sources, brand/domain/competitor mentions по леммам, fanout), evidence `neuro_answer` + `neuro_screenshot`; нет сессии — `session_missing`, отказ движка — `login_required`/`captcha`/`unavailable`/`no_answer` без падения запуска | `manifest.neuroCheck` + `ai_checks` |
| `monitoring_aggregate` | сводный снапшот сценария мониторинга: позиции с дельтой, трафик по источникам, Вебмастер, индексация, фильтры, нейро, статус SERP/`trafficSync`; только чтение БД и манифеста, 0 кредитов | `manifest.monitoring` |
| `wordstat_collect` (browser-lane) | браузерный сбор частот: `wordstat.yandex.ru` открывается `playwright-core` с куками из файла вне репозитория (`WORDSTAT_COOKIES_PATH`, по умолчанию `C:\Temp\opencode\wordstat-session-cookies.json`), таблицы «Топы запросов/Запросы со словами» парсятся из DOM; 1–200 фраз на вызов, `freq_type base|phrase|exact` | `wordstat_results(source=agent, freq_type, region, shows, collected_at)` |
| `psi_bulk` | пакетная проверка PageSpeed Insights по списку URL; без `GOOGLE_PSI_API_KEY` — честный `source_unavailable` | `manifest.psiBulk` + отчёт |
| `speller` | проверка орфографии текста страницы через Яндекс.Спеллер (живой endpoint `spellservice.json/checkText`) | `manifest.speller` + находки |
| `ai_bot_logs` | разбор логов обращений AI-ботов из загруженного файла (file picker в UI), lane добавлен отдельным fix | `manifest.aiBotLogs` |
| `parser_canary` | ежедневная canary-проверка парсеров нейро-ответов: детекция дрейфа разметки движков до массового сбора | `manifest.parserCanary` + уведомление |
| `embedding_build` (F-T3-02) | строит векторные подписи фрагментов проекта (`@seo/llm`: локальный feature-hashing либо OpenAI `/embeddings`) и пишет в `embedding_vectors` (pgvector 0.8.6, HNSW `vector_cosine_ops`) | `manifest.embeddingBuild` + `embedding_vectors(project_id, doc_ref, model)` |
| `generic_import` / `topvisor_import` (F-T1-01/02) | читают загруженный файл по `importFileId` из `import_files` (путь не принимается от пользователя), разбирают CSV/TSV/TXT, применяют минус-слова/`dryRun`, пишут `keyword_sets` или канонические `positions(source=topvisor)` | `manifest.genericImport` / `manifest.topvisorImport` + `import_files.rows_*` |
| `suggest_collect` (F-T1-05) | публичные подсказки Яндекса (`suggest-ya.cgi`) и Google (`complete/search`) с рекурсией 1–3 и минус-словами; при `projectId` — набор фраз `source=suggest` | `manifest.suggest` + `keyword_sets` |
| `project_export` / `project_delete` (F-T1-20) | детерминированный zip с данными проекта через `buildZip`; удаление — только при совпадении `confirmDomain` с доменом проекта | `reports(format=zip)` + `manifest.projectExport` / `manifest.projectDelete` |

`integration_sync` с `target=traffic` теперь запрашивает **реальную** Метрику
(`metrikaDaily`: dimension `ym:s:date`) и upsert'ит дневные строки в `traffic_daily`;
без токена/счётчика — честный `unavailable`. Вебмастер читает число страниц в поиске
из `/search-urls/in-search/history` (`webmasterIndexing`); `/indexing/history` содержит
только HTTP-статусы робота. `webmaster_queries` и `region_binding` остаются частичными
по коду: рабочие query-эндпоинты (/search-queries/popular, /all/history) ещё не
подключены к `integration_sync`, а `/regions/` отдаёт 404.

`project_chat` использует гибридный retrieval: `BM25 + 0.25 × cosine` по `ref`,
взятым из pgvector; без векторов остаётся чистый BM25 (честная деградация).

> Эволюция частотности: изначально сбор отсутствовал и все рубрики читали только
> глобальный кэш `wordstat_results` («данных нет» при пустом кэше, EXT-01). Теперь
> сбор есть — отдельный инструмент `wordstat_collect` в browser-lane. Внутри самого
> инструмента `competitor_semantics`/`cluster_by_top`/LLM-рубрик по-прежнему нового
> сбора нет: они читают кэш, который наполняет `wordstat_collect` (или импорт TopVisor).
> Cloud Wordstat API (`source=cloud`) в коде не используется — по решению владельца.

`mirrors_check` (F-T2-15, §17.5) — четыре варианта строятся из одного apex
(`buildMirrorVariants`), каждый проверяется настоящим HTTP-запросом, а не
догадкой по схеме. Склейка зеркал — по `sha256` тела ответа: одинаковый контент
у `https://example.ru` и `https://www.example.ru` — это одно зеркало, а не два
сайта. Findings пишутся только правилами §17.22 (`https_missing` — http-вариант
отдал 200 без перехода на https, `http_status_error` — 4xx/5xx), новых правил
нет. Главное зеркало выбирается правилом `https` + www-префикс входа: Вебмастера
в контуре нет, поэтому привязка к нему не имитируется.

`subdomains_enum` (F-T2-15, §17.6) — crt.sh CT-логи (`%.domain`, `output=json`)
как единственный источник: брутфорса нет, берём только имена из сертификатов.
Имена фильтруются по apex и registrable domain (SAN соседних сайтов отбрасываются),
дедуплицируются и проверяются DNS-резолвом. `indexed` остаётся `null`: проверка
индексации требует SERP-доступа, которого без облачных ключей нет. Недоступность
crt.sh — `source_unavailable`, а не пустой список: «источник молчит» и «поддоменов
нет» — разные факты.

`extra_audit` (F-T2-16, §17.22) — статический аудит по HTML из evidence
конкретного прогона краула: `crawl_pages.evidence_ref` → CAS → `extractExtraFacts`
→ 21 правило. Правила живут в отдельном реестре `EXTRA_RULES` с той же
дисциплиной §17.22 (модуль на правило, `source_hash`, `deps`), но в `RULES` не
добавлены: иначе a11y-находки попали бы в SEO-скор старых прогонов. Скор
категории считается как доля пройденных проверок «правило × страница», а не по
§17.17: та формула нормирована на 10% покрытия и на a11y/perf всегда даёт 0.
Контраст и полевые LCP/CLS/INP честно не проверяются — это записано в
`manifest.extraAudit.notes`, а не выдано за результат.

`neuro_check` (F-T2-18, §13) — единственный kind, который всегда идёт в
browser-lane: проверка идёт живой сессией из `browser_sessions`, а не HTTP-запросом
(§28.28). Сессия резолвится по движку в порядке `project` → `workspace`; обратный
fallback запрещён (§28.58), при отсутствии — `session_missing` и возврат кредитов.
Так как сессия принадлежит `(purpose, engine, scope)`, инструмент строит по
unit-джобе на движок (`unitSpecSchema.neuroEngine`), а не одну на все.
Домен `packages/neuro` не знает про БД и Playwright: транспорт подключает
`playwright-core` динамически и при отсутствии пакета отдаёт `unavailable`.
Упоминания считаются по леммам («Аврора»/«Аврору» — одно), домены — строкой с
границами слова. Метрики spot считаются только по `ok`; `login_required`, `captcha`,
`unavailable` и `no_answer` пишутся в `ai_checks` отдельными строками и в
знаменатель не входят — при нуле `ok` значения `null`, а не 0%.

`neuro_aggregate` (F-T2-19, §13.5–13.9) — сервисный шаг без браузера: читает
накопленную базу `ai_checks` за дату MSK и пишет `neuro_metrics_daily`. Считает
его чистый домен `packages/neuro/src/aggregate.ts`, поэтому логика проверяется
без БД. Дневная строка идемпотентна по UNIQUE `(project_id, set_id, engine,
date)` — повторный расчёт перезаписывает её. GEO Rank проектно-локален:
знаменатель — максимум цитирований в базе этого проекта за 180 дней, между
проектами значения несравнимы. `trackedSetHash` фиксирует набор «домен +
конкуренты»: при его смене динамика честно становится `null`, а не сравнивает
несравнимое. `neuro_session_health` (browser-lane) открывает точку входа через
`transport.probe()` без отправки промпта; инфраструктурный отказ транспорта не
понижает статус сессии. Отчёт «Нейро-видимость» (`reportKind:
neuro_monitoring`) строится из агрегатов, без данных краула.

`monitoring_aggregate` (F-T2-20, §12.4) — сервисный шаг сценария `monitoring`.
Он не ходит в сеть: читает `traffic_daily`, `webmaster_daily`,
`position_snapshots`, `filter_checks`, `neuro_metrics_daily` и уже записанные
`manifest.serp`/`manifest.indexCheck`/`manifest.trafficSync`, после чего пишет
один `manifest.monitoring` (`MonitoringSnapshot`). `report_render` с
`reportKind: monitoring` зависит только от этого снапшота: без него — `validation`,
а не нули. Пустые источники помечаются «н/д» в `notes`, а не выглядят как
«трафик упал до нуля». SERP-шаг ставится с `partialOk: true`, поэтому полный
отказ источника — деградация (`notes`), а не падение сценария.

`list_ops` — чистые функции без сети: `computeListOps` возвращает отчёт и строки
результата, поэтому юнит-тесты проверяют поведение без БД. В файл уходит полный
результат (100k строк в `runs.manifest` раздули бы jsonb), в манифест — статистика
и preview. Нормализация вида значения решается по самому значению: абсолютный URL
нормализуется `normalizeUrl`, домен при `psl=true` — через `registrableDomain`,
обычная строка — trim/регистр/лемма-ключ.

`generators` — чистые функции (`runGenerator` и его части) без сети: результат
детерминирован по `input.params`, поэтому проверяется юнит-тестами, а в БД попадает
только отчёт. Пороги ширины сниппета берутся из `scoring_config.thresholds`
(`titleMaxPx`/`descriptionMaxPx`), а не из констант в коде.

### SERP (`packages/serp`)

`@seo/serp` — отдельный пакет (ТЗ §11): порт `SerpProvider` (`cloud|browser`),
детерминированные парсеры (`parseYandexSerp`, `parseGoogleSerpHtml`) и фикстуры.
Транспорт (HTTP, ключи) остаётся в `@seo/integrations`; `@seo/serp` зависит от него,
но не наоборот.

- `organic` и `serp_features` — разные поля; реклама/карты/маркет/видео/новости/
  быстрый ответ/Алиса/AI Overview не сдвигают позицию. Позиция — индекс в organic,
  1-based; `not_found` даёт `position=null`, а не 0/100.
- `serp_cache` — TTL 24ч по ключу `(engine, query, region, device, method)`;
  повторный анализ/discovery/отчёт берут кэш, а не делают новый запрос (§11.7).
- `positions(source=serp)`: каноническую строку TopVisor SERP не перезаписывает —
  пишется неканоническая, чтобы импорт оставался основным источником (§12).
- Одна unit-джоба = один запрос; результаты дописываются в `manifest.serp`
  атомарно (`appendRunManifestItem`), поэтому параллельные unit-джобы не теряют
  друг друга.
- Честные отказы: cloud без ключа → `source_unavailable`; browser без Playwright →
  `engine_unavailable`. Фикстуры (тесты/e2e) помечаются `provider: "fixture:*"`.
- `mode=serp_metrics` (F-T2-03) — тот же kind `serp_collect`: выдача из кэша, затем
  краул-lite TOP-10 (один GET на URL, без рендера и обхода). Метрики считает
  `@seo/core` (`extractPageFacts`, `approximatePixelWidth`), поэтому они сопоставимы
  с аудитом. Медианы — только по реально прочитанным страницам; недоступная
  страница остаётся строкой с `error`, а не нулями. Бюджет — 100 страниц на
  unit-джобу, лишнее попадает в `skipped`.

`competitor_discovery` (F-T2-04, §17.14) — **одна unit-джоба на весь список фраз**:
`queries_seen`, `top3/10/50`, `V(d)`, SoV и Jaccard считаются по объединению
фраз, поэтому разбиение по фразам дало бы частичные агрегаты. Формулы:
`V(d) = Σ_q freq_q × w(pos)`, `w = 1/log2(pos+1)`; частот Wordstat в прогоне нет,
поэтому `freq_q = 1` с пометкой в `notes`. `SoV = V / ΣV`; `closeness` — Jaccard
множеств запросов нашего домена и конкурента; `co_visibility` — доля наших
запросов, где конкурент тоже в выдаче. Кандидат — `queries_seen ≥ 2`,
`direct_competitor = commercial ∧ closeness ≥ 0.15`. `site_type` классифицируется
по заголовку/сниппету выдачи (краула конкурентов в инструменте нет), неизвестное
честно остаётся `unknown`. **No-auto-track:** `competitor_candidates.status`
всегда `candidate`, в `project_competitors` попадает только подтверждение
человеком — discovery статус не повышает.

`index_check` / `index_submit` (F-T2-05, §10.6–10.7) — две unit-джобы, обе
работают только по своему домену при API-источнике:

- `gsc_inspection` — авторитетно: `PASS` → `indexed`, `FAIL` → `not_indexed`,
  `NEUTRAL`/`PARTIAL`/пустой verdict → `unknown`. Чужой URL не тратит квоту GSC:
  сразу `no_rights` с подсказкой про `serp_site`.
- `webmaster` — Вебмастер API отдаёт только агрегаты, статуса конкретного URL в нём
  нет. Поэтому результат — `unknown` с пояснением, а не выдуманный статус.
- `serp_site` — `site:<url>` с `approximate: true`. Найденный URL доказывает
  индексацию, отсутствие — нет (`unknown`, а не `not_indexed`).
- `index_submit channel=gsc` — честный `no_rights`: Google Indexing API разрешён
  только для jobPosting/livestream (§28.20).
- `indexnow` — без подтверждённого key-файла на каждом хосте отправки нет вовсе
  (`no_rights`), пачки собираются по хостам (IndexNow не принимает разные хосты).
- `webmaster`-отправка проверяет суточную квоту переобхода (300) **до** запросов:
  превышение → `provider_budget_exhausted`, частичной отправки нет.

`prepareIndexUrls` нормализует URL (`normalizeUrl`: utm срезаются, fragment
убирается), дедуп по `urlDedupKey`, мусор уходит в `invalid` с причиной и в
`index_checks` не пишется.

`domain_fact_check` (F-T2-06) — массовая проверка доменов (§5.5, §11.10):

- SSL считается по реальному TLS-сокету (`fetchPage` → `tls`): `authorized`
  решает `true`/`false`, отсутствие TLS — `null` с причиной. «Сайт открылся» не
  равно «сертификат валиден».
- Дата регистрации — RDAP (`rdap.org`, bootstrap-редиректор). 404 — домен не
  найден, это `null` + пояснение, а не ошибка.
- `first_indexed_hint` — первая копия в Wayback CDX. Это подсказка о возрасте
  сайта, а не подтверждение индексации поисковиком.
- `index` — `site:<domain>` с той же логикой, что в F-T2-05: найденный домен
  доказывает индексацию, отсутствие — нет (`unknown`). SERP-бюджет ограничен.
- `mirrors` — варианты `domain` / `www.domain`; главное зеркало определяется по
  финальному URL, а не по «оба ответили 200».
- **ИКС не измеряется**: публичного API нет (§11.10), `iks` остаётся `null` с
  пометкой в отчёте и `notes`. Подставлять «оценку» нельзя.
- `domain_facts` — upsert: `null` не затирает уже известный факт, `checkedAt`
  обновляется всегда.

`cannibalization` (F-T2-07, §17.15–17.16) — работает только по уже собранным
данным, без сети и кредитов:

- `multi_url` — на последнем срезе в ТОП-10 больше одного нашего URL (warning);
- `ranking_switch` — `ranking_url` менялся ≥3 раз за окно (info): нестабильный
  лидер, а не доказанная проблема;
- `multi_target` — на запрос назначено >1 target в `keyword_targets` (critical);
- TO DO пишутся в `todo_tasks` с lifecycle §16.3: `done`/`resolved_auto`
  переоткрываются, `ignored` автоматика не перетирает.

Перелинковка строится на графе последнего краула: PageRank по внутренним
ссылкам (`damping 0.85`, 20 итераций, сумма equity = 1), orphans и
анкор-распределение. Рекомендация — это `from → to → anchor`, где анкор берётся
из реального заголовка страницы (или последнего сегмента пути), а не
выдумывается. Это модель на нашем крауле, а не «настоящий» Google PageRank.

`cluster_by_top` (F-T2-08, §17.1) — кластеризация набора фраз по фактической
выдаче:

- `soft` — union двух фраз, если |TOP_a ∩ TOP_b| ≥ `threshold` (по умолчанию 3);
  `hard` — то же плюс общий TOP-1. Порог 1..10, `depth` 10..100.
- Выдача берётся из `serp_cache` (TTL 24ч), иначе у провайдера; смета — по числу
  фраз набора (`serp.query`), потому что кэш на этапе постановки не виден.
- Одна unit-джоба на весь набор: union-find по объединению фраз, иначе кластеры
  зависели бы от порядка джоб.
- Фразы без ТОП (капча, квота, пустая выдача) не «докластеризовываются» по одной:
  они уходят в bucket `unclustered`, отчёт получает `status=partial`.
- Лидер — максимальная частотность Wordstat из глобального кэша
  `wordstat_results` (приоритет `exact > phrase > base > source_unspecified`,
  затем свежесть, затем `shows`); без частот — алфавитный tie-break с пометкой.
- `clusters` — строка на кластер (а не на прогон), `cluster_items.status`
  различает `clustered` и `unclustered`. Повторный прогон перезаписывает
  результат по ключу `(project, set, method, region, engine)`.

`query_analysis` (F-T2-09, §17.2–17.3) — метрики спроса по фразам:

- Интент — правило-эвристика по маркерам фразы (`transactional` > `commercial` >
  `navigational` > `informational` при ничьей). LLM-fallback не используется:
  ответ модели нечем проверить, поэтому флаг `useLlmFallback` отклоняется.
- Коммерциализация 0..100 = `0.6 × доля коммерческих сниппетов TOP + 0.4 ×
  вклад рекламы` (реклама нормируется по 3 блокам). Если компонента нет, вес
  перераспределяется, а не подменяется нулём.
- Конкурентность и геозависимость — одна и та же мера §17.2: overlap TOP-10
  двух регионов. `competition = overlap × 100`, `geoDependence = 1 − overlap`,
  `localization` = `local` / `regional` / `federal` по тем же порогам 0.3/0.7.
  При короткой выдаче (<10 результатов) делитель — фактическая длина, иначе
  три одинаковых URL дали бы «0.3 = средняя конкурентность».
- Без `compareRegion` гео-метрики остаются `null` с пометкой: второй выдачи нет.
- Тематический словарь — леммы заголовков/сниппетов TOP без стоп-слов (частота
  ≥2), детерминированный порядок «частота, затем алфавит».
- Сезонность не считается: динамики Wordstat по месяцам в системе нет.
- `query_metrics` пишется только для фраз, найденных в `keywordSetId`: таблица
  ссылается на `keywords.id`; остальные метрики остаются в отчёте с пометкой.

`competitor_semantics` (F-T2-10, §17.8) — расширение ядра из сайта конкурента:

- Краул идёт тем же `crawlSite`, что и `crawl`, но страницы конкурента **не**
  пишутся в `crawl_pages`/`crawl_links`: это чужой сайт, и его страницы не должны
  попадать в наши отчёты и находки. Факты извлекаются в памяти через
  `extractPageFacts`.
- Кандидаты — n-граммы (2–3 слова) из `title`, `H1` и текстов ссылок. Ключ —
  последовательность лемм, поэтому «установка окон» и «установку окон» дают один
  кандидат; поверхностная форма — самый частый вариант написания (при равенстве
  алфавит). Минимум `minPages=2`: заголовок одной страницы — не тема сайта.
- Минус-слова фильтруют по леммам (не по подстроке). `filteredOut` — сколько
  n-грамм отброшено порогом/минус-словами, а не «0 по умолчанию».
- Частоты берутся только из глобального кэша `wordstat_results`; сбора **внутри
  инструмента** нет (он вынесен в `wordstat_collect`), отсутствие — `frequency=null`
  с пометкой. `collectWordstat` в схеме инструмента отклоняется `ToolInputError`.
- Связанные запросы — всегда `related.status=unavailable` с причиной:
  провайдера подсказок/related в системе нет, данные не выдумываются.
- `saveAsSet` пишет `keyword_sets` источником `competitor` (только по явному
  флагу, чтобы прогоны не плодили наборы).

`optimization_score` (F-T2-11, §17.13 + §17.11/12) — per-page скор под запрос:

- Релевантность считается по зонам `Title`/`H1`/`H2`/`body`: покрытие лемм
  запроса, точное вхождение фразы, плотность. Веса компонентов — 0.32/0.22/0.16/0.30;
  текстовые метрики (вода, тошнота, заспамленность, внутренняя уникальность)
  берутся из `@seo/core/text` и порогов `scoring_config.thresholds`.
- Когда `useSerpMedian=true`, собирается TOP-10, читается краул-lite (один GET
  на URL), и медианы покрытия/объёма/длины Title сравниваются с нашей страницей.
  Если выдача или страницы недоступны, медиана остаётся `null`, а в `notes`
  пишется причина: абсолютные пороги не выдаются за сравнение с ТОП.
- Техническая часть — те же 14 правил §17.22: каждое срабатывание даёт штраф
  (critical 10 / warning 4 / info 1, максимум 40). Итог:
  `0.7 × релевантность + 0.3 × техника`, 0..100.
- Скоры пишутся строками `scores(kind=optimization, scope=page)`; находки —
  в общий `findings` теми же `rule_id`, без новых правил.
- Рекомендации детерминированные (по недобранным проверкам), LLM-нарратив не
  вызывается: в ТЗ он опционален, а выдуманный текст хуже его отсутствия.

`tz_copywriting` (F-T2-12, §17.7) — ТЗ копирайтеру из ТОП-10:

- Формулы в `@seo/core/text/copywriting`: `tf(t,d)=count/|terms(d)|`,
  `idf=ln(1+N/df)`, `tfidf=Σ_d tf × idf`; в ТЗ идут термины с `df/N ≥ 0.4`.
  «Недоиспользован» — наша доля (вхождений на 1000 слов) ниже медианной доли
  ТОП; без `ourUrl` поле `underused` равно `null`, а не `false`.
- Структура — кластеры H2 по маске лемм (словоформы склеиваются), порог
  `coverage ≥ 0.3`; объём — медиана слов ТОП ±20%; подсветки — из `snippets`,
  дедуп без учёта регистра и ё/е.
- `@seo/reports` получил минимальный OOXML-писатель (`buildDocx`) без внешних
  зависимостей: ZIP на `node:zlib`, части `[Content_Types].xml`, `_rels`,
  `word/document.xml`, `word/styles.xml`. Даты DOS фиксированы, поэтому
  одинаковый документ даёт одинаковые байты (golden-тест).
- Файл `REPORTS_DIR/<run_id>/copywriting-brief.docx` регистрируется в `reports`
  с `format=docx`; в `manifest.copywritingBrief` — числа и путь к файлу.
- LLM не вызывается: отчёт детерминирован, недоступные данные помечаются
  (`null`/`unavailable` + `notes`), а не подменяются нулём.

`html_editor` (F-T2-13, §15) — санитайзер с whitelist, а не «экранирование на глаз»:

- `@seo/core/html/sanitize` разбирает вход потоково: `>` внутри кавычек и
  незакрытые теги не ломают разбор, как это делает `<[^>]+>`.
- Разрешены только теги из списка и атрибуты из списка (+ `aria-*`, `role`);
  `on*`, `style`, `class` и прочее удаляются и считаются. Опасные блоки
  (`script`, `style`, `iframe`, `svg`, `math`, `object`, …) удаляются вместе
  с содержимым; неизвестные теги разворачиваются, содержимое остаётся.
- URL-атрибуты (`href`/`src`/`cite`) проверяются после раскрытия сущностей и
  удаления управляющих символов: `&#106;avascript:` и `java\tscript:` — одна
  и та же блокировка. Разрешены `http(s)`, `mailto`, `tel`, `ftp` и
  относительные ссылки; `data:`/`javascript:`/`vbscript:` — нет.
- Режим `text` экранирует вход и делит его на абзацы: `<b>` из текста остаётся
  текстом. `html` и `text` взаимоисключающие — иначе непонятно, что чистить.
- Результат идемпотентен и детерминирован; в `manifest.htmlEditor` — очищенный
  HTML, объёмы, `changed` и счётчики удалённого. Сеть не используется,
  кредитов 0; в БД отдельных таблиц нет.

`ai_bot_access` различает три источника решения: `group='specific'` (правило для самого
бота), `'wildcard'` (группа `*`) и `'none'` (бот в robots.txt не упомянут). Только
последнее считается `unknown` — «разрешено по умолчанию» не выдаётся за явное правило.
Пробные GET с UA бота (`fetchWithBotUa`) по умолчанию выключены.

### Content lifecycle, release и scheduler (`content_*`)

Старые T3-рубрики `seo_article`, `geo_materials`, `seo_metatags`, `seo_topics`,
`project_chat`, `embedding_build` остаются для разовых материалов и чата. Публикационный
контур построен отдельно как project-bound lifecycle:

- `packages/content/src/lifecycle` содержит state machine, Zod-снимки `content-article.v1`,
  canonical hash, evidence/fact contracts и 12 gates: ownership, URL uniqueness,
  structure, body hygiene, facts/evidence, sources/links, duplicates, internal links,
  images, GEO/AEO, warning-oriented expertise/E-E-A-T и release preflight. Blocking failure запрещает approval;
  числовые и проверяемые claims требуют verified sources/evidence.
- `content_plan` создаёт plan/brief; `content_produce` запускает pipeline
  `plan → copywriting → brief → draft → edit → fact_check → gate`; `content_refresh`
  требует точные `contentId`, `refreshFromVersionId` и причину. Версии неизменяемы
  на уровне SQL trigger, а `content_reviews`/`content_gate_results` привязаны к
  exact version. Релиз разрешён только для `fact_checked` версии с approval record.
- `content_release` ставит отдельный pipeline с операцией publish/rollback. Цель —
  `publication_targets(adapter='github_pr')`; credential — статическая GitHub-запись
  с tenant/scope preflight. `@seo/integrations/github-pr` создаёт отдельную ветку и PR,
  никогда не пушит в base branch, ограничивает `contentPath`, число/размер файлов и
  проверяет точное совпадение tree/blob. Retry находит прежнюю ветку/PR по стабильному
  publication UUID.
- Статус `published` выставляется только после live verification: robots/noindex,
  canonical, metadata и digest отрендеренного контента. Ошибки публикации и уведомления
  редактируют credentials/tokens. История `publications`/`publication_attempts`
  неизменяема; удаление цели — логический disable, чтобы не ломать audit trail.
- Web API под `/api/projects/[projectId]/content/**` валидирует strict body, строит
  tenant identity на сервере, проверяет owner/domain/keyword set/cluster/item/version/
  target и возвращает allowlist DTO без frozen payload, tenant identity и secrets.
  UI списка и карточки поддерживает lifecycle, review, release/rollback и цели.
- `content_schedules` хранит immutable snapshot `{schemaVersion: 1, run}`. Content API
  заново строит snapshot через реальный `buildToolUnits` registry, operational API —
  через `buildPipelinePlan`; план от клиента не принимается. Durable scheduler использует
  cron/DST, occurrence idempotency, leases, retry/backoff и `FOR UPDATE SKIP LOCKED`;
  UI умеет create/pause/resume/disable. `0124` расширяет kinds на `monitoring` и
  `neuro_monitoring` без второй таблицы расписаний. Raw `timestamptz` из claim нормализуется
  в `Date` перед расчётом следующего occurrence.
  Notification outbox отделяет событие от доставки.
- Growth-инструменты: `near_duplicate_audit` (title/body Jaccard и `<main>` 5-gram),
  локальная SVG-обложка 1200×630 и evidence-based `growth_advice` с истечением срока
  рекомендаций. Они не требуют внешней сети или платных image providers.

LLM budget получает точный `{workspaceId, runId}` через `AsyncLocalStorage` вокруг
каждого handler-вызова; concurrent jobs не делят контекст, а finalize/idle идут без него.
Это нужно для durable reserve/settle/refund по run. Локальные миграции `0108`–`0124`,
RLS-verifier, queue-run, operational schedule integration и UI-smoke выполнены; живые
GitHub PR/deploy и качество LLM-контента не проверялись.

### Метатеги и темы (`seo_metatags`/`seo_topics`, F-T3-05/F-T3-03)

Волна 2 навыков — две separate LLM-рубрики того же образца, что и контент, но с
собственными kind-ами и версиями промптов (а не режимами `content_generate`):

- `packages/content/src/metatags/` — `metaTagEditInputSchema` (страницы с
  кластерами, `useWordstat`), `metaTagEditSchema`, `buildMetaTagMessages`
  (`META_TAG_PROMPT_VERSION = "metatags.v1"`), `metaTagEditCsv`.
- `packages/content/src/topics/` — `topicsInputSchema` (ниша, `count`,
  `excludedTopics`/`competitorTopics`), `topicsOutputSchema`,
  `buildTopicsMessages` (`TOPICS_PROMPT_VERSION = "topics.v1"`), `topicsCsv`.
- kind-ы `meta_tag_edit`/`topics_generate`: `ALWAYS_SERVICE` (браузер не нужен),
  вне `REFERENCE_ALLOWLIST`, входят в
  `LLM_TASKS` — модель задаётся per-task в админке.
- Кэш как у контента: `llm_cache`, `scope=client`, ключ
  `(project_id, input_hash, prompt_version, model)`; promptVersion входит в ключ.
- Честность §28: частоты только из глобального кэша Wordstat (пусто → «данных
  нет»; кэш наполняет отдельный `wordstat_collect`); пропущенная моделью страница → `null` + пометка; расхождение
  `count` → пометка; частота ключа — только по точному совпадению, иначе `null`.
- Отчёты: `<run>/meta-tags.csv` / `<run>/topics.csv`
  (`template=meta_tag_edit|topics_generate`, `format=csv`), полный ответ —
  `manifest.metatags` / `manifest.topics`. Деградация — как у контента:
  `unavailable` + `completeness: 0`, CSV не пишется.

### Agent-чат по данным проекта (`packages/retrieval`, F-T3-04)

Чат read-only: вопрос → retrieval по строкам БД → LLM с цитатами. Модель не
ходит в БД и не меняет данные; её ответ — текст и ссылки на фрагменты.

- `packages/retrieval` — чистый домен: типы фрагментов (`RetrievalDoc` с
  `ref`), Zod-схемы `chatPayloadSchema`/`chatAnswerSchema`, сборка фрагментов
  `buildProjectDocs` из уже прочитанных строк, BM25-lite `retrieve`, промпт
  `buildChatMessages` и отчёт `ChatReport`. Пакет зависит от `@seo/shared`
  (лемматизация) и `@seo/llm` (типы); ни БД, ни сети.
- Поиск **гибридный**: BM25 по леммам `@seo/shared` плюс cosine по pgvector-подписям
  (`embedding_build`, HNSW `vector_cosine_ops`). Вectors отсутствуют — честная деградация
  до чистого BM25, а не имитация смысловой близости.
- Фрагмент строится только из реальных данных: `ref` вида
  `finding:<rule>`, `position:<phrase>`, `neuro:<engine>`, `todo:<taskKey>`.
  Нет данных — нет фрагмента (а не «нули»); `null`-метрики подписаны «нет
  данных».
- `project_chat` — `ALWAYS_SERVICE`; payload валидируется той же схемой, что и
  форма (`validation`), browser-lane — `engine_unavailable`. Обработчик
  дополнительно сверяет `payload.projectId` с проектом запуска: чат не читает
  чужой проект даже при ошибке постановки.
- Цитаты модели — только `ref` из выдачи. Несуществующий `ref` отбрасывается и
  считается в `droppedCitations`; дубликаты схлопываются. Пустая выдача — это
  `insufficientData: true` и детерминированный ответ без вызова LLM, а не
  «всё хорошо» (§28.8).
- Деградация: нет провайдера / ошибка LLM / невалидный ответ →
  `manifest.chat.status = "unavailable"`, `completeness: 0`, причина в
  `reason`; прогон не падает.
- Смета `project_chat` — один `llm.call` (5 кредитов). Кэша нет: вопрос и
  выдача меняются, а `llm_cache` тут не даёт выигрыша.
