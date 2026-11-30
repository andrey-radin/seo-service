# План интеграции «SEO-машины» в D:\template

Дата плана: 2026-11-25 · обновлено: 2026-11-28

Статус: основной вертикальный срез реализован в рабочем дереве; финальные gates/review и production-проверки фиксируются в §3.1 и §16.

Основание: текущий код и документация `D:\template`, локальный `seo-mashina-pro.md` v3.2-pro, read-only аудит `vasin-k-i/seo-factory-starter` на commit [`73e6be50217d905e1f02a6c3383953d149c6e4ec`](https://github.com/vasin-k-i/seo-factory-starter/commit/73e6be50217d905e1f02a6c3383953d149c6e4ec).

## 1. Итоговое решение

Расширять существующую TypeScript-платформу, а не объединять репозитории целиком и не добавлять второй Python production runtime.

Текущий проект уже содержит более зрелую основу, чем внешний CLI: PostgreSQL-очередь, retry/DLQ/idempotency, credits и ledger, evidence CAS, SSRF/DNS-pinning, auth, REST API, SSE, tool registry, pipelines, семантику, SERP, Wordstat, LLM adapter, retrieval, отчёты и Next.js UI. Замена этих компонентов файловым Python-контуром будет регрессом.

Внешний репозиторий использовать как источник отдельных алгоритмов, prompt-идей и проверок. Локальный гайд использовать как продуктовую карту: content lifecycle, prepublish gates, публикация, расписания, уведомления, refresh и advisor.

Дополнительный аудит покрытия показал, что одной архитектурной схемы недостаточно: наличие карточки инструмента не означает, что механика подключена к рабочему сценарию. На момент аудита в реестре было 55 карточек (23 T1, 26 T2, 6 T3) и 7 pipelines. Часть инструментов полезна как standalone, но `semantics` и `full_diagnostics` имели дефекты runtime-контрактов, а content lifecycle, публикация, durable scheduling и refresh отсутствовали. Поэтому сначала ремонтировались существующие pipelines, затем добавлялись только два действительно новых pipeline — `content_produce` и `content_release`. Drift, GEO-видимость, growth review и refresh стали режимами существующих сценариев, а не параллельными копиями.

Гайды `vasinki.ru/guides/` пропущены по просьбе пользователя. Закрытые 64 механики «Цеха» по публичным материалам не восстанавливались. Публичный гайд описывает 29 механик, 9 команд и 0 тестов; это продуктовая спецификация, а не готовый проверенный движок. Live API и качество LLM-ответов в этой сессии не проверялись.

### 1.1 Фактический результат на 2026-11-28

В рабочем дереве реализован сквозной контентный контур внутри существующей TypeScript-платформы: 61 карточка инструментов (23 T1, 32 T2, 6 T3), 9 pipelines и новые job kinds только при наличии реальных handlers.

- **P0:** явный workspace/transaction context, RLS/FORCE RLS и tenant FKs, project create/update API и onboarding UI, durable LLM reserve/settle/refund с `runId`, capability-aware SERP, исправленные `semantics`/`full_diagnostics`, frozen pipeline context, tenant-scoped `importFileId` для `ai_bot_logs`, surfaced PSI field metrics и исправленный CI rules-gate. Queue hardening: narrow claim broker, run-first reclaim с recovery dead/unsettled jobs, recursive dependency failure, fenced cancellation/settlement, admin retry reserve restoration и tenant-scoped queue mutations.
- **P1:** `content_items`/immutable `content_versions`, sources/facts/reviews/gate results, ownership/URL preflight, 12 quality gates (включая expertise/E-E-A-T warning), `content_plan`, `content_produce`, `content_refresh`, evidence-backed fact-check, карточка статьи и ручной review точной версии.
- **P2:** publication targets с encrypted credential reference, immutable publication/attempt records, GitHub branch+PR adapter без push в base branch, live verification, publish/rollback и UI целей/релиза. Статус `published` выставляется только после подтверждения живой страницы.
- **P3:** durable `content_schedules`/`schedule_occurrences`, claim с idempotency и lease recovery, cron/DST/pause/resume/disable, transactional notification outbox, service-lane maintenance timer и project-bound schedules API/UI. DTO расписания не раскрывает frozen payload, tenant identity или credentials.
- **P4:** `near_duplicate_audit` с title/body Jaccard и `<main>` 5-gram containment, локальная SVG-обложка `image_cover`, идемпотентные `strategy_recommendations` с evidence/expiration и `growth_advice`; refresh создаёт новую версию, не перезаписывая live.

Это результат реализации, а не свидетельство production-проверки. Миграции `0108`–`0119` не применялись к неподтверждённой базе; `TEST_DATABASE_URL` не задан, поэтому PostgreSQL/RLS/FK/lease integration-тесты остаются непроверенными. `0115` требует отдельного deployment-admin и меняет владение объектами, поэтому не является обычной runtime-миграцией. Живые GitHub PR/deploy, IndexNow/Webmaster, GSC OAuth, Webmaster queries, cloud Wordstat, платные image providers и качество LLM-контента не проверялись. Отдельные `/monitoring` и `/recommendations` UI, Telegram/email/Web Push и платные обложки в этот срез не входят; их статус нельзя считать закрытым только наличием backend-компонентов.

## 2. Что сохраняем без переписывания

| Область | Существующая опора | Решение |
|---|---|---|
| Исполнение | `apps/worker`, `packages/db/src/repos/runs.ts` | Оставить PostgreSQL-очередь, lease/heartbeat/reclaim, retry/backoff/jitter, DLQ и cancellation |
| Постановка | `packages/tools/src/registry.ts`, `pipelines.ts`, `apps/web/src/app/api/runs/route.ts` | Добавлять инструменты и pipelines только через существующие registry и `enqueueRun` |
| Данные | Drizzle, PostgreSQL, pgvector | Новые таблицы добавлять в `packages/db`; не создавать файловый source of truth |
| Tenant isolation | RLS и `app.workspace_id` | Сначала исправить lifecycle GUC и bypass-риски, затем включить RLS на всех новых tenant-таблицах |
| Семантика | `keywordSets`, `keywords`, `keywordTargets`, `clusters`, `positions`, `queryMetrics` | Переиспользовать как реестр «страница/кластер ↔ ключи» |
| Краулинг | `packages/crawler` | Сохранить robots, SSRF, DNS-pinning, лимиты и evidence |
| LLM | `packages/llm`, `llmSettings`, usage tables | Сохранить adapter, structured output, prompt/cache policy; заменить только in-process budget на durable. Privacy-факты и confirmation policy удалены |
| Контент | `articleSchema`, `geoMaterialSchema`, `content_generate`, DOCX | Расширить lifecycle вокруг существующей генерации, а не создавать второй генератор |
| Отчёты | CSV/XLSX/DOCX/ZIP | Подключать content/publication artefacts к существующему report/evidence слою |
| UI | Next.js App Router | Добавить content/review/release-разделы в текущем dashboard |

## 3. Фактическое состояние и обязательные P0

### 3.1 Проверки проекта

Предыдущий полный `NODE_USE_ENV_PROXY=0 pnpm gates` до review-батча #33–#37 прошёл:
typecheck, lint, **159 тестовых файлов / 1857 тестов**, gitleaks, license-check,
import-graph и rules-gate. Ещё 4 файла / 22 теста skip: PostgreSQL integration-тесты
требуют `TEST_DATABASE_URL`, а отдельные browser/source-dependent сценарии помечены
skip. Production `next build` завершился успешно. `pnpm db:generate` подтверждал
`No schema changes, nothing to migrate` (95 таблиц); snapshot `0006` отражает
`jobs.credits_settled` из SQL-миграции `0119`. После review-батча #33–#37 счётчики
и schema-drift проверку нужно повторить; прежний результат не переносится на новые
изменения автоматически.

Обычный запуск без `NODE_USE_ENV_PROXY=0` может зависеть от proxy environment в
DNS-pinning тесте краулера; это не меняет production SSRF-проверки, но финальный gate
выполнен с отключённым env proxy. Независимые статические reviews новых schedule/UI/
tenancy-тестов завершены ACCEPT; production review и его repairs фиксируются в §16.

### 3.2 Первоначальный аудит P0-рисков (исторический список)

Ниже зафиксированы дефекты, обнаруженные до реализации. Они не описывают текущее
состояние как открытые: исправления перечислены в §1.1, проверки — в §3.1 и §16.

1. **RLS/GUC lifecycle.** `packages/db/src/client.ts` вызывает `set_config(..., true)` в pool `connect`. `true` означает transaction-local значение, а `connect` не является прикладной транзакцией; значение не гарантированно сохраняется для следующих запросов. Ошибка проглатывается. В `0104_rls.sql` RLS включён лишь на шести таблицах и нет `FORCE ROW LEVEL SECURITY`; owner/superuser обходят RLS.
2. **Project onboarding отсутствует.** В `packages/db/src/repos/projects.ts` есть чтение, удаление и экспорт, но нет create/update. Без этого новый пользователь не может пройти основной продуктовый путь.
3. **CI сломан.** `.github/workflows/ci.yml` вызывает `pnpm gate:rules-manifest`, а в `package.json` есть только `gate:rules`.
4. **LLM budget не durable.** `packages/llm/src/budget.ts` хранит spent в памяти процесса. При нескольких worker-процессах лимит не является атомарным. Таблицы `providerBudgets` и `providerUsageLedger` уже есть, но enforcing runtime path не найден.
5. **Browser SERP — честный stub, но auto его выбирает.** `createBrowserSerpProvider()` возвращает `engine_unavailable`, однако `packages/db/src/repos/runs.ts` и `apps/worker/src/handlers/pipeline.ts` передают `browserAvailable: true`. В результате `auto` может деградировать в заведомо нерабочий метод. Наличие browser-lane для Wordstat/neuro не равно наличию browser SERP.
6. **`semantics` не выполняет свой контракт.** Pipeline передаёт в `lemma` только `mode/projectId/sourceSteps/method`, но `apps/worker/src/handlers/lemma-group.ts` требует непустой `payload.phrases` и `sourceSteps` не резолвит. Опциональный `cluster_by_top` получает `keywordSetId: null` и не получает обязательный `region`; report не ждёт `cluster`, а SERP-стоимость оценена в ноль.
7. **`full_diagnostics` считает неполные данные.** `scores` зависит только от `crawl`, хотя `score-refresh.ts` читает findings этого run. `checks`, `integrations`, `psi_top`, а также существующие `extra_audit` и `filters_check` могут завершиться позже. `llm` не ждёт PSI, `todo` наследует неполный score. Комментарий о том, что extra-audit/filters handlers не существует, устарел.
8. **`ai_bot_logs` читает произвольный серверный путь.** Job payload принимает `filePath`, handler делает `stat` и `createReadStream` без allowlisted root, canonicalization, symlink-проверки или uploaded-file indirection. `projectId` опционален, поэтому tenant boundary не задан. Это P0 trust-boundary дефект.
9. **PSI field metrics теряются в bulk-отчёте.** `packages/integrations/src/google.ts` уже разбирает field LCP/CLS/INP, но `apps/worker/src/handlers/psi-bulk.ts` оставляет в строке только lab-метрики. Нужно либо surfaced field data с источником происхождения, либо явный `unavailable`, а не молчание.
10. **План pipeline пересобирается с другим контекстом.** `pipeline.ts` не передаёт `keywordSetSize`/`promptSetSize`, доступные при API-side планировании, и пробрасывает только `wordstatSource` из lane context. Смета, выбранный метод и набор units могут измениться между постановкой и исполнением.
11. **Тест зависит от proxy environment.** Нужна детерминированная изоляция тестов без ослабления SSRF/DNS-pinning.
12. **Документация расходится с кодом.** `docs/status.md` указывает 25 T2-карточек вместо 26; описание `monitoring` обещает нейро и конкурентов, которых нет в его pipeline. PSI field metrics описаны как отсутствующие, хотя adapter их уже читает.

## 4. Целевая архитектура

```text
apps/web
  UI + auth + API + SSE + review/approval actions
        |
        v
packages/tools
  Zod inputs, tool registry, pipeline plans, credit estimates
        |
        v
enqueueRun -> PostgreSQL queue -> apps/worker
                                  |
        +-------------------------+-------------------------+
        |                         |                         |
packages/content           packages/integrations      packages/db
  lifecycle/gates          publishing/notifications   schema/repos
  prompt registry          adapters                  RLS/transactions
        |                         |
        +----------> packages/llm / crawler / retrieval / serp
```

Правила границ:

- `apps/worker` остаётся единственным вычислительным worker. Playwright — только browser-lane.
- UI и API не выполняют длинные операции напрямую; они создают jobs через существующий путь.
- Любая новая операция получает Zod-схему, смету, job kind, handler, тесты и карточку в registry.
- Внешние эффекты — публикация, IndexNow, Telegram, платные API — идут через adapter и durable attempt/outbox.
- PostgreSQL остаётся источником истины. MDX/JSON/DOCX — экспортируемые представления или evidence, не состояние orchestration.
- Человеческое approval не моделируется как автоматически проходящий worker step.

## 5. Контентная модель

### 5.1 Item и версии

`content_item` — долгоживущая сущность: проект, тип, язык, slug, владелец, статус, текущая draft-версия, текущая live-версия.

`content_version` — неизменяемый снимок контента и метаданных с номером версии, hash, schema version, prompt/model provenance.

Refresh создаёт новую версию. Старая live-версия остаётся опубликованной до успешного переключения. Это исключает ситуацию, когда неудачный refresh убирает с сайта рабочую страницу.

### 5.2 State machine

```text
planned -> reserved -> briefed -> drafting -> draft
       -> fact_check -> review -> approved -> publishing -> published
```

Дополнительные состояния:

- `blocked` — блокирующий content gate;
- `rejected` — решение редактора;
- `failed` — техническая ошибка с возможностью retry;
- `archived` — снят с публикации;
- `rolled_back` — создана новая live-версия из предыдущего проверенного снимка.

Переходы выполняются транзакционно и проверяют ожидаемую версию/статус. Повторный webhook, клик или worker retry не должен создавать второй переход.

### 5.3 Основные таблицы

Фактические миграции рабочего дерева:

| Миграция | Таблицы/изменения | Назначение |
|---|---|---|
| `0003_schema_sync` | Пустой metadata baseline | Синхронизирует Drizzle snapshot/journal с ранее добавленными SQL-only миграциями; не меняет SQL-схему |
| `0108_rls_hardening` | RLS/`FORCE ROW LEVEL SECURITY`, narrow pre-auth helpers | Явный tenant context на существующих таблицах; cross-tenant integration tests |
| `0109_content_core` | `content_items`, `content_versions`, `content_sources`, `content_facts`, `content_keyword_claims`, `content_reviews`, `content_gate_results` | Lifecycle, immutable versions, evidence-backed claims, ownership ключей |
| `0110_publication` | `publication_targets`, `publications`, `publication_attempts`, `content_assets` | Целевая площадка, идемпотентность, remote refs, verification, rollback, обложки |
| `0111_scheduling_outbox` | `content_schedules`, `schedule_occurrences`, `notification_outbox`, `strategy_recommendations`, `content_refresh_events` | Durable scheduler, доставка уведомлений и growth snapshots |
| `0112_content_growth_constraints` | Unique publication operation, `expires_at` рекомендаций | Одна publish/rollback операция на exact version/target; срок действия evidence snapshots |
| `0113_content_tenant_fk_hardening` | Composite same-workspace/same-item FK, run-tenant triggers | БД отклоняет cross-tenant parent/version/run даже при ошибке вызывающего кода |
| `0114_content_notification_defaults` | Backfill `content.published`, `content.rolled_back`, `content.publication_failed` | Defaults для существующих workspaces без перезаписи пользовательских правил |
| `0115_runtime_role_hardening` | Schema-owner/runtime/admin separation, narrow RLS helper, FORCE RLS, runtime revoke migration journal | Runtime `seo` остаётся DML-only; `/api/readyz` не требует deployment credentials |
| `0116_durable_publication_artifact` | `publications.release_artifact jsonb` | Точный rendered MDX/release input сохраняется до первого внешнего GitHub-вызова |
| `0117_provider_budget_precision` | Budget counters → `numeric(12, 6)` | Учёт малых LLM-списаний согласован с usage ledger |
| `0118_queue_claim_broker` | Узкий `SECURITY DEFINER` broker для queue claim | Cross-workspace claim без расширения runtime DML при FORCE RLS |
| `0119_queue_settlement_state` | `jobs.credits_settled boolean NOT NULL DEFAULT false` | Durable per-unit settlement fence; quiesced legacy reserve reconciliation; recovery гасит старые dead jobs ровно один раз |
| `0120_queue_run_cancel_state` | `runs.cancel_requested`, cancellation-aware claim broker, `broker_is_job_cancel_requested` | Durable cooperative cancellation: claim/materialization/finalize видят marker без расширения runtime DML |
| `0121_queue_reclaim_broker` | Узкий `SECURITY DEFINER` broker для stale recovery | Cross-workspace reclaim при FORCE RLS; tenant settlement остаётся в worker |
| `0122_queue_reclaim_broker_fix` | Квалификация финальной recovery-проекции | Устраняет конфликт `RETURNS TABLE` output parameters с одноимёнными столбцами |
| `0123_queue_reclaim_broker_qualification` | Квалификация `candidate_runs.id` | Полностью устраняет PL/pgSQL ambiguity в reclaim broker |
| `0124_monitoring_schedules` | Расширение `content_schedules_kind_chk` | Recurring `monitoring`/`neuro_monitoring` используют тот же durable scheduler и occurrence table |

Все tenant-таблицы получают `workspace_id` либо tenant через immutable parent, индексы по `(workspace_id, project_id, ...)`, RLS и repository-level проверки доступа. Производственные связи защищены внешними ключами и ограничениями уникальности в тех же миграциях. Локально миграции `0108`–`0124`, RLS-verifier, реальный queue/UI-smoke и `TEST_DATABASE_URL` integration-suite выполнены; production-деплой остаётся отдельным этапом.

RLS, FORCE RLS, memberships и function EXECUTE grants определяются SQL-миграциями и
`infra/sql/verify-rls.sql`. Drizzle snapshots/journal нужны для metadata-схемы и
генерации миграций, но не объявляют policies/RLS и не являются доказательством
tenant isolation. Snapshot `0006` синхронизирует metadata-колонку из `0119`; snapshot
`0007` — `runs.cancel_requested` из `0120`; отдельные дублирующие SQL-миграции для
этих metadata-колонок не создаются. После `0115` только deployment runner/admin
проверяют `schema_migrations`; runtime readiness намеренно возвращает `migrations: null`.

Legacy reconciliation для `0116`: существующие active publications без
`release_artifact` не получают выдуманный backfill. Verify/publish-path завершается
fail-closed, восстанавливает content item и требует создать новую публикацию из
подтверждённой версии после миграции. Только durable artifact, сохранённый до
первого внешнего GitHub-вызова, допускается к live transport.

### 5.4 Ownership страницы и ключей

Использовать существующие `keywordTargets`, `keywords` и `clusters`:

- одна primary target URL/cluster имеет одного владельца content item;
- вторичные ключи могут ссылаться на тот же item, но не создавать второй primary target без явного переноса;
- конфликт «новая статья хочет тот же primary URL/slug» блокируется до генерации;
- canonical/slug/metadata uniqueness проверяется в проекте и с учетом уже опубликованных URL;
- перенос ownership — отдельное аудируемое действие, а не побочный эффект перегенерации.

## 6. Content gates

Ниже — предлагаемый набор из 12 gates, включая warning-oriented expertise/E-E-A-T, а не утверждение о воспроизведении закрытого списка гайда. Каждый результат хранит `pass/fail/warn/skip/error`, evaluator version, details, evidence refs и время. Ошибка evaluator не считается `pass`.

| # | Gate | Уровень | Правило |
|---|---|---|---|
| 1 | Cluster/keyword ownership | Блокирующий | Primary URL/cluster не конфликтует, intent и target заданы |
| 2 | URL/slug/canonical/metadata uniqueness | Блокирующий | Нет дублей slug/canonical/title/meta в проекте и live-контенте |
| 3 | Structure/readability | Предупреждение | Есть обязательные блоки, адекватная H1/H2/H3-структура, нет пустых секций |
| 4 | Body hygiene/safe HTML | Блокирующий | Нет опасного HTML, скрытого текста, битых ссылок и запрещённых элементов |
| 5 | Facts/numbers/evidence/freshness | Блокирующий | Цифры, даты, цены и проверяемые утверждения имеют evidence; просроченные факты требуют обновления |
| 6 | Sources/license/link health | Блокирующий | Источники доступны и корректны, лицензии известны, исходящие ссылки проходят preflight |
| 7 | Duplicates/cannibalization | Блокирующий | Нет запрещённого near-duplicate и неразрешённой каннибализации с live/approved контентом |
| 8 | Internal links/CTA/orphans | Предупреждение | Есть релевантные внутренние ссылки и CTA, страница достижима из структуры |
| 9 | Images/alt/license/format | Предупреждение | Обложка и изображения имеют alt, лицензию, допустимый формат и размеры |
| 10 | GEO/AEO answer-first/schema | Предупреждение | Есть краткий ответ, key facts, QA/citation block и валидные schema-данные |
| 11 | Release preflight | Предупреждение на контенте | Целевой adapter, base branch/path, credential, deploy policy и verification готовы; adapter обязан иметь собственные hard checks |

Отдельно действует обязательное человеческое approval. Ни один gate не заменяет решение редактора.
Для approval требуются точные `pass` по каноническим шести blocking IDs
(`ownership`, `url_uniqueness`, `body_hygiene`, `facts_evidence`, `sources_links`,
`duplicates`). `warn`, `skip`, `fail` и `error` не проходят; сохранённый
`blocking: false` не может понизить обязательный gate.

Фактчек должен быть evidence-based: LLM может находить подозрительные формулировки и предлагать редактуру, но не объявлять факт доказанным сам. Для числовых/дата/ценовых claims требуется источник или подтверждённый evidence snapshot. Непроверяемые claims блокируются, смягчаются или удаляются.

## 7. Карта покрытия и развитие pipelines/tools

### 7.1 Правила аудита покрытия

Статусы в матрице:

- **Покрыто** — есть зарегистрированный инструмент, реальный handler и подключение к нужному сценарию;
- **Частично** — компоненты есть, но lifecycle, зависимости, отчётность или внешний эффект не завершены;
- **Нет** — подтверждённого production handler/сценария нет.

Карточка без handler или без подключения к pipeline не считается покрытой механикой. Обратная ситуация тоже важна: полезный standalone-инструмент не обязательно надо встраивать во все пайплайны. Новый pipeline оправдан только при отдельном lifecycle, границе approval или наборе внешних эффектов.

### 7.2 Матрица десяти систем гайда

| Система | Что уже есть в коде | Статус | Что сделать |
|---|---|---|---|
| Фундамент знаний | Retrieval, `project_chat`, prompt versioning, scoring config | Частично | Добавить версионируемые директивы, stop-list, эталон статьи, технический и editorial чек-листы; передавать их в brief/gates/advisor |
| 1. Семантика | `topvisor_import`, `list_import`, `list_ops`, `suggest_collect`, `wordstat_collect`, `webmaster_queries`, `lemma_group`, `query_analysis`, `zone_relevance`; pipeline `semantics` | Частично | Починить merge/cluster contract; добавить импорт и доступные query sources, intent/приоритет, исключение использованных ключей и выдавать semantic map/page plan |
| 2. Подготовка | `copywriting_brief`, `serp_top`, `competitor_semantics`, `text_analyzer` | Частично | Сохранить детерминированный brief; добавить immutable brief version, ownership, evidence requirements, FAQ/internal links/«наш угол» |
| 3. Написание | `seo_article`, `geo_materials`, `seo_topics`, `content_generate`, DOCX | Частично | Подключить generation к content item/version; добавить editor, evidence-based fact-check, review queue и provenance |
| 4. Анти-дубли | `lemma_group`, `cannibalization`, `text_analyzer`, `mirrors_subdomains`, `keywordTargets` | Частично | Внедрить ownership-блокировку до генерации; добавить live near-duplicate scan, `<main>` 5-gram containment и title similarity; сохранить Jaccard/cannibalization как отдельные сигналы |
| 5. Обложки и картинки | Нет подтверждённого asset-generation handler | Нет | Добавить `content_assets`, локальные шаблонные обложки, alt/license/format gate; платные providers — опционально |
| 6. Публикация и индексация | `index_check`, `index_submit` | Частично | Добавить adapters, attempts, deploy/live verification и rollback; индексация остаётся отдельным последующим действием |
| 7. Ежедневный мониторинг | Pipeline `monitoring`, positions/traffic/index/filters/links, aggregate и XLSX | Частично | Добавить durable schedules, профили daily/weekly/monthly, alerts, freshness/data gaps, quick wins и drift; нейро/конкуренты подключать опционально |
| 8. Аудит и дрифт | `quick_audit`, `full_diagnostics`, `extra_audit_categories`, `yandex_filters`, sitemap, structure, cannibalization/linking | Частично | Починить зависимости full diagnostics; включить существующие extra/filters; добавить baseline/diff критичных метаданных и live acceptance |
| 9. Рост и актуализация | Positions, query metrics, TODO, `project_events`, `project_chat` | Частично | Добавить content decay/refresh candidates, quick wins 4–15, новую версию вместо перезаписи live и post-release feedback |
| 10. Советник | Read-only `project_chat` с цитатами | Частично | Добавить персистентные рекомендации с evidence, приоритетом, сроком действия и статусом; не давать право публиковать или тратить credits самостоятельно |

Вывод: полностью закрытых системных контуров сейчас нет. Сильнее всего развиты семантические компоненты, технический аудит, SERP/positions и базовый LLM-контент. Главные разрывы — не алгоритмы, а связность данных, lifecycle, approval, внешние эффекты и расписания.

### 7.3 Доработка семи текущих pipelines

| Pipeline | Подтверждённая проблема/пробел | Целевое изменение | Критерий приёмки |
|---|---|---|---|
| `quick_audit` | Краул + sitemap + report; нет дешёвого контент/link-анализа | Добавить статические extra-категории, near-duplicate сигналы и linking-only отчёт по evidence текущего краула, без платных API | На fixture находятся near-dupe, orphan и sitemap gap; report не показывает отсутствующие данные как ноль |
| `full_diagnostics` | Score/LLM/TODO не ждут всех findings; extra/filters исключены по устаревшему комментарию | `scores` ждёт crawl/sitemap/checks/integrations/PSI/extra/filters; LLM видит PSI и extra; optional mirrors/filters имеют явную деградацию | Искусственно задержанный `checks`/`psi_top` не позволяет score стартовать раньше; полный отчёт содержит все завершённые источники |
| `monitoring` | `schedule` есть только во входе; нет durable scheduler; описание обещает нейро/конкурентов; нет drift/alerts | Ввести daily/weekly/monthly profiles, baseline diff, configurable alert thresholds, quick wins и optional neuro/competitor steps; исправить описание | После P3 schedule создаёт один occurrence; «не подключено» отличается от нуля; optional модули не скрывают недоступность |
| `neuro_monitoring` | Проверяет ответы движков, но не связывает их с доступностью ботов и llms.txt | Добавить `ai_bot_access`/llms-check и опциональный импорт `ai_bot_logs`; разделить «ответ цитирует» и «бот может зайти» | Отчёт содержит два независимых статуса; отсутствие bot logs не превращается в нулевой трафик |
| `competitors` | Discovery заканчивается кандидатами; нет подтверждённого перехода к content gaps | После выбранных человеком доменов добавить competitor semantics/content gaps/opportunities; candidate не становится tracked автоматически | Ни один кандидат не попадает в tracked без действия человека; краул только выбранных доменов и с лимитом стоимости |
| `semantics` | `lemma` без `phrases`; `cluster` с `keywordSetId: null` и без region; report не ждёт cluster; нулевая смета SERP | Ввести typed artifact refs между steps; `lemma` сохраняет полный набор и возвращает `keywordSetId`; cluster резолвит его во время выполнения; report ждёт все активные steps | Integration-тест выполняет suggest→wordstat→lemma→cluster на fixtures; нулевой/чужой set и отсутствующий region отклоняются до внешних запросов |
| `seo_tags_by_query` | Анализирует теги URL из выдачи, но не даёт действий для своих страниц | Добавить own-page comparison, рекомендации title/description/H1 и передачу в content refresh; без автоматического применения | Отчёт разделяет наблюдения конкурентов и рекомендации своим URL; применение требует отдельного запуска/approval |

Для `full_diagnostics` и `quick_audit` нельзя создавать второй краул только ради анализа: все новые детерминированные проверки читают уже собранные `crawl_pages` и evidence. Сетевые optional-модули должны иметь собственный бюджет и явный unavailable-результат.

### 7.4 Какие pipelines действительно новые

Новые pipeline IDs нужны только для двух контуров:

| Pipeline | Почему отдельный | Основные стадии |
|---|---|---|
| `content_produce` | Собственный lifecycle, immutable versions, gates и остановка на человеческом review | plan/reserve → brief → generate → edit → fact-check → gates → review queue |
| `content_release` | Approval boundary, идемпотентные внешние эффекты, verification и rollback | preflight/approval check → publish → verify → optional `index_submit` → notify |

Остальные идеи сначала реализуются как режимы существующих сценариев:

| Сценарий/идея | Решение | Обоснование |
|---|---|---|
| `content_refresh` | Режим `content_produce` + последующий `content_release`, с отдельной карточкой запуска | Не нужен второй генератор; отличается только источником сигнала и созданием новой версии |
| Site change watch/drift | Профиль `monitoring` | Использует те же snapshots, baseline и alerts |
| Growth review/quick wins | Недельный профиль `monitoring` + tool `growth_advice` | Разделяет дешёвую детерминированную приоритизацию и отдельный LLM-совет |
| GEO visibility | Расширение `neuro_monitoring` | Ответы движков, citations, llms.txt и bot access — один контур наблюдения |
| Project onboarding/baseline | UI-композиция `quick_audit`, `semantics` и integration status | Новый pipeline дублировал бы уже существующие шаги |
| Content performance feedback | Стадия growth review, запускающая refresh candidate | Не требует отдельной очереди или источника истины |

Первый `content_produce` работает с одним content item за run. Пакетная генерация добавляется только после стабильных version/gate/idempotency контрактов; нельзя воспроизводить донорский CSV-backlog как второй orchestration layer.

### 7.5 Новые карточки и переиспользование существующих tools

Новые независимо полезные карточки:

| Tool | Назначение | Что переиспользует |
|---|---|---|
| `content_plan` | Semantic map, intent, primary URL/cluster, owner, очередь тем | `keywords`, `clusters`, `keywordTargets`, query metrics |
| `content_produce` | Запуск нового item или refresh до review | Pipeline `content_produce`, существующий `content_generate` |
| `content_release` | Запуск approved version через adapter | Pipeline `content_release`, credentials, evidence, `index_submit` |
| `content_refresh` | Создание candidate version по decay/изменениям | Режим `content_produce`; не новый pipeline |
| `near_duplicate_audit` | Повторяемый аудит живых/planned страниц | Текущие shingles/Jaccard + `<main>` containment и title similarity |
| `image_cover` | Локальная шаблонная обложка/OG-изображение | `content_assets`, alt/license/format gate |
| `growth_advice` | Персистентные приоритетные рекомендации | Findings, positions, traffic, neuro, competitor и content performance data |

Расширять, а не дублировать:

- `copywriting_brief` — источник данных для immutable brief; не создавать второй «SEO ТЗ» tool;
- `text_analyzer` — базовые text metrics и corpus comparison; near-duplicate алгоритм добавлять отдельным reusable mode;
- `cannibalization` — уже содержит PageRank, orphans, anchors и рекомендации; добавить `linkingOnly` и поверхность в quick/full, а не новый PageRank tool;
- `speller_check`, `html_editor`, `seo_metatags` — переиспользовать в editor/gates/recommendations;
- `psi_bulk` — surfaced field metrics и явный источник lab/field;
- `ai_bot_logs` — заменить `filePath` на `importFileId` с kind `server_logs`, обязательным `projectId` и проверкой владельца файла; admin log root допустим только как отдельная конфигурация;
- `monitoring`, `neuro_monitoring`, `competitors`, `semantics`, `seo_tags_by_query` — дорабатывать по таблице выше.

Не создавать: второй SERP/Wordstat collector, вторую очередь, отдельный scheduler tool, клон всех команд гайда, ещё один orphan detector или параллельный content orchestrator. Новая карточка допустима, если у неё есть самостоятельный вход, переиспользуемый результат, стоимость и граница approval.

### 7.6 Runtime-контракты и тесты pipelines

Текущие plan-тесты проверяют форму плана, но не выполнение handlers. Это позволило закрепить `keywordSetId: null` и неверные зависимости. Добавить отдельный contract/integration слой:

1. Каждый pipeline step имеет Zod payload contract, matching handler schema и fixture-тест реального handler.
2. Динамические ссылки (`sourceSteps`, `urlsFromStep`, `keywordSetIdFromStep`) — типизированные artifact refs, а не несогласованные строки. Handler резолвит их только после dependency success и проверяет tenant/run ownership.
3. `suggest`/`wordstat`/`lemma` публикуют полный machine-readable artifact или ссылку на сохранённый set; preview не используется как источник данных.
4. План и capability context фиксируются при enqueue и передаются orchestrator; worker не пересобирает план с другими defaults.
5. Dependency edges строятся по реальному чтению данных: любой consumer findings ждёт всех producers findings.
6. Смета включает все потенциальные внешние вызовы; `costBasis: runtime` требует reserve/refund path и верхней границы.
7. Недоступность источника даёт `partial/unavailable/data_gap`, а не пустой массив, ноль или успешный exit.
8. Повторный step не создаёт второй set/version/publication; retry использует тот же idempotency key.

### 7.7 Job kinds

Добавить в закрытый `JOB_KINDS` только по мере появления handler:

- `content_plan`;
- `content_brief`;
- `content_edit`;
- `content_fact_check`;
- `content_gate`;
- `content_publish`;
- `content_verify`;
- `content_rollback`;
- `image_render`;
- `schedule_tick`;
- `notification_deliver`;
- `strategy_advise`.

Существующие `content_generate`, `topics_generate`, `meta_tag_edit`, `index_submit`, `lemma`, `cluster_by_top` переиспользовать. `content_refresh` не требует отдельного job kind: это orchestration mode над существующими stages.

### 7.8 UI/API

Добавить:

- `/projects/[projectId]/content` — список, статусы, owner, gates, refresh;
- `/projects/[projectId]/content/[contentId]` — версии, редактор, claims/evidence, diff;
- `/projects/[projectId]/content/[contentId]/review` — review queue и решение;
- `/projects/[projectId]/content/[contentId]/release` — target, preflight, attempts, verification, rollback;
- `/projects/[projectId]/monitoring` — profiles, baseline/drift, alerts, freshness и data gaps;
- `/projects/[projectId]/recommendations` — quick wins/advisor с evidence и expiration;
- раздел schedules/notification destinations с явным enabled/disabled состоянием.

API routes для create/update/transition/review/release/schedule всегда используют auth и `assertProjectAccess`. Длинные действия запускаются через `/api/runs`; короткие доменные действия — review/approval/cancel — отдельными транзакционными repository methods. `content_release` не принимает `approval=true` из тела запроса как доказательство: он проверяет review/approval record для exact content version.

## 8. Публикация

### 8.1 Первый adapter

Первый production adapter: **static git/Next.js через отдельную ветку и PR**, без прямого push в main.

Требования:

- credential хранится в существующей encrypted `credentials`, не в коде и не в расписании;
- target config содержит repo, base branch, allowlisted content path, template/format и deploy policy;
- adapter пишет только разрешённые файлы и проверяет diff до commit;
- идемпотентность: уникальный `(content_version_id, target_id, operation)`;
- attempts фиксируют PR/commit/deploy/external IDs и ошибки;
- `published` выставляется только после deploy/merge и успешной live verification;
- rollback публикует предыдущую live-версию новым commit/PR, никогда не делает `git reset --hard` в общем workspace.

### 8.2 Verification

Проверять как минимум:

- ожидаемый HTTP status и final URL;
- canonical и metadata;
- наличие ключевых блоков и hash rendered content;
- robots/noindex и schema;
- доступность обложки;
- отсутствие случайного изменения чужих файлов.

После публикации опционально ставить `index_submit` через существующий handler. IndexNow не считается доказательством индексации.

### 8.3 Следующие adapters

WordPress, Payload и Bitrix добавлять после стабильного git adapter по общему interface:

```text
preflight -> publish -> getStatus -> verify -> rollback
```

Нельзя добавлять adapter только с методом «upload»; обязательны idempotency key, status и verification.

## 9. Durable scheduler и outbox

### 9.1 Scheduler

- `schedules` хранит cron/timezone, enabled, next_run_at, target type/id, input snapshot policy и concurrency policy.
- `schedule_tick` claim-ит due rows через `FOR UPDATE SKIP LOCKED` в транзакции.
- `schedule_occurrences` имеет unique `(schedule_id, planned_for)` и ссылку на созданный run.
- Каждый occurrence использует обычный `enqueueRun`: credits, acceptances, method resolution и доступ переиспользуются.
- Нужны политики `skip_missed`/`catch_up`, DST, cancel/pause и ограничение параллельных запусков.
- Просроченный schedule не создаёт бесконечный catch-up после простоя.

### 9.2 Notification outbox

- Domain event и outbox row создаются в одной транзакции.
- Worker доставляет с retry/backoff, dedupe key и лимитом попыток.
- Telegram — первый опциональный канал; использовать существующие `notifications`, `notificationPrefs`, `notificationRules`.
- Email/Web Push не входят в первый вертикальный срез.
- Сбой Telegram не меняет результат content/publication job на failed: это отдельная delivery attempt.

## 10. Что взять из внешнего репозитория

Адаптация допускается только после фиксации commit SHA, проверки пути, attribution header и записи в `THIRD_PARTY_NOTICES.md`. Лицензия донора — MIT.

| Исходник донора | Что подтверждено аудитом | Как адаптировать |
|---|---|---|
| `seo-agent/modules/dupes.py` | `<main>` 5-gram containment, title Jaccard, thin tag listings, sitemap gaps, noindex/canonical/redirect exclusions | Sitemap gaps и Jaccard уже есть; добавить только недостающие правила в `near_duplicate_audit` с golden fixtures |
| `seo-agent/modules/audit_checks.py` | Title/description/canonical/H1/robots/alt/JSON-LD/redirect/duplicate checks | Сопоставить rule-by-rule с текущими checks; переносить только подтверждённые пробелы |
| `seo-agent/modules/pagespeed.py` | Нормализация PSI и мобильные пороги LCP/INP/CLS | Сначала surfaced field metrics в текущем bulk handler; затем сравнивать retry/cache edge cases |
| `seo-agent/modules/gsc_client.py`, `gsc_sitemap.py` | OAuth/service-account сценарии и sitemap submit/status | Переписать на текущий TypeScript adapter; GSC OAuth остаётся заблокированной задачей доступа |
| `seo-agent/modules/yandex_webmaster.py` | Hosts/queries/recrawl/SQI сценарии | Использовать текущий adapter и реальные scopes; не обещать queries без доступа |
| `seo-agent/scripts/ping_new_urls.py` | IndexNow, quota-aware recrawl, sitemap submit, JSON log | Переиспользовать `index_submit`; добавить adapter-level tests и attempt log, не копировать fake-success exit |
| `seo-agent/modules/daily_digest.py`, `weekly_digest.py`, `notifiers/telegram.py`, `humanize.py` | Deltas, пороги движений, Markdown/Telegram, разбиение сообщений и русские severity labels | Подключить к monitoring/outbox; сохранить data-gap семантику и dedupe |
| `seo-agent/modules/m1_semantic.py` | Data lag, фильтр ≥3 показов, merge запросов, исключение использованных ключей, JSON-схема кластеров | Адаптировать в `semantics`/`content_plan`; сохранить provenance источника и не выдумывать частотность |
| `seo-agent/modules/m3_rankings.py` | Семидневное GSC-окно, дельта ≥5 позиций, переходы Top-10 | Использовать как начальные alert thresholds в monitoring; учитывать реальный период и отсутствие данных |
| `seo-agent/modules/m4_eeat.py` | Рубрика author/role/lastmod/links/normative sources/объём/FAQ | Добавить как warning-oriented expertise gate; не считать score доказательством E-E-A-T |
| `seo-agent/modules/m5_linker.py` | MDX graph, orphans, рекомендации по общим тегам | Не переносить алгоритм: текущий `computePageRank`/`analyzeLinkGraph` уже сильнее; использовать его |
| `seo-agent/modules/m6_competitors.py` | Структура homepage и URL/lastmod выбранных конкурентов | Добавить как optional content-gap stage после human confirmation; docstring-функции, которых нет в коде, не планировать |
| `content-factory/prompts/01_seo_brief.md`, `02_article_writer.md`, `03_editor_factcheck.md` | Идеи brief → article → editor/factcheck | Переписать под Zod/structured output, единые author/word-count contracts, prompt registry и evidence-требования |
| `seo-agent/modules/freq.py`, `serp.py` | Только измеренная частотность с source, provider fallback, retry/дневной лимит; SERP dedup/кластеризация | Сверить с текущими adapters и credits; не добавлять платные провайдеры по умолчанию и не дублировать очередь |
| `content-factory/competitive.py` | Topic+SERP keys → источники/H2/текст/медиа-метрики, обрезка prompt context | Модуль в доноре не подключён; брать только как отдельный optional brief stage после проверки контракта и стоимости |
| `content-factory/orchestrator.py` | Последовательные стадии brief→article→edit, per-topic error isolation, batch usage | Идеи стадий адаптировать в `content_produce`; orchestration, retry и ledger оставить в PostgreSQL |
| `content-factory/queue_lease.py`, `circuit_breaker.py`, `usage_ledger.py` | Lease/breaker/ledger как design reference | Очередь не переносить; breaker — точечно в provider boundary, ledger — durable PostgreSQL |
| `seo-agent/orchestrator.py`, `.github/workflows/*` | Явный command-to-function contract, lazy imports, artifacts | Взять только явные команды/артефакты; расписания в workflows закомментированы, поэтому это не пример production scheduler |

Явно отвергаем:

- Python как второй production runtime;
- CSV/JSON/JSONL/MDX как orchestration source of truth;
- `fcntl`/file lock как распределённую очередь и in-process worker;
- hardcoded `example.com` как рабочую конфигурацию;
- автоматический commit/push в main и `git reset --hard` в общем рабочем дереве;
- неверный rollback через `git checkout --` после успешного commit;
- fail-open robots/SSRF/network checks;
- широкие write-permissions и unpinned action tags без необходимости;
- fake success: CLI возвращает `0` независимо от результата модуля, ping скрывает частичные ошибки, workflow использует `|| true`;
- dry-run, который всё равно пишет snapshots/reports или вызывает платные API;
- заявление о фактчеке/публикации без evidence или внешнего подтверждения;
- копирование кода без pin SHA и notices.

## 11. Этапы реализации

### P0 — стабильность, security и runtime-контракты

Содержание:

1. Исправить `gate:rules-manifest` в CI.
2. Сделать crawler DNS-pinning test детерминированным при proxy environment; не отключать SSRF.
3. Ввести явный transaction/workspace-context contract для БД; убрать reliance на pool `connect` и проглатывание ошибок.
4. Проверить RLS с app role, owner bypass и cross-tenant negative tests; включить `FORCE RLS` только после проверки всех путей.
5. Добавить project create/update API и минимальный onboarding UI.
6. Перевести LLM/provider budget на атомарный reserve/settle/refund в PostgreSQL с использованием существующих usage tables.
7. Починить `semantics`: полный artifact/set между suggest/wordstat/lemma, динамический `keywordSetId` для cluster, обязательные region/project, ожидание cluster отчётом и корректная SERP-смета.
8. Починить `full_diagnostics`: зависимости scores/LLM/TODO от всех producers findings, включение extra/filters и явная деградация optional sources.
9. Ввести capability-aware SERP resolution и immutable enqueue context; убрать `browserAvailable: true` как предположение и сохранить lane context целиком.
10. Заменить произвольный `filePath` в `ai_bot_logs` на tenant-scoped `importFileId`; добавить negative tests на чужой файл/path traversal/symlink.
11. Surfaced PSI field LCP/CLS/INP с пометкой lab/field и честным unavailable.
12. Синхронизировать capability matrix, счётчики 23/26/6 и описания tools/pipelines; обновить `docs/status.md` и `docs/architecture.md`.

Критерии готовности:

- чистый `pnpm gates` без обязательной ручной environment-переменной;
- cross-tenant read/write tests запрещают доступ;
- проект можно создать, открыть, обновить и запустить из UI;
- лимит LLM не превышается при двух worker-процессах;
- `semantics` проходит integration-тест с реальными handlers на fixtures, включая optional cluster;
- задержанный findings producer не позволяет full diagnostics считать неполный score;
- `auto` не выбирает нерабочий browser SERP, а plan/cost context не меняется между enqueue и worker;
- `ai_bot_logs` не принимает произвольный серверный путь;
- документация не обещает нереализованные provider methods.

Ориентир: 3–4 человеко-недели.

### P1 — content core, ownership и производство без публикации

Содержание:

1. Таблицы content core, RLS и repositories.
2. Immutable versions, transitions, review records и optimistic concurrency.
3. `content_plan` и ownership страницы/ключей на существующей семантике.
4. `near_duplicate_audit` с `<main>` containment/title similarity и блокировкой конфликтующей planned темы.
5. Версионируемый фундамент знаний и единые brief/editor/fact-check contracts.
6. Brief → generation → editor → fact-check → 12 gates на существующем `content_generate`.
7. `content_produce`, jobs, handler registry и content list/editor/review UI.
8. Evidence-backed claims, provenance prompt/model, diff версий.
9. Тесты state machine, gates, permissions, idempotency, retry и pipeline/handler contracts.

Критерии готовности:

- на одном проекте статья проходит путь до review и может быть approved/rejected;
- blocked gate не позволяет approval/publication;
- повторный запуск не создаёт дубль item/version;
- конфликт primary URL/cluster блокируется до платного LLM-вызова;
- новый контент использует те же credits, queue, evidence и LLM adapter;
- публикация ещё не выполняется.

Ориентир: 4–6 человеко-недель.

### P2 — публикация, verification и rollback

Содержание:

1. `publications`, `publication_attempts`, `content_assets`, Git/Next.js adapter.
2. Allowlist файлов, preflight diff, branch/PR flow.
3. `content_release`, `content_publish`, `content_verify`, `content_rollback`.
4. Live verification и release UI.
5. Опциональный `index_submit` после подтверждённой публикации.
6. Contract tests с fake provider и отдельный staging smoke test при наличии доступа.

Критерии готовности:

- approved версия публикуется в staging и подтверждается verification;
- повторный клик/retry не создаёт второй PR/commit;
- rollback создаёт новую публикацию предыдущей версии;
- прямой push в main невозможен по adapter policy;
- `published` не выставляется до внешнего подтверждения;
- сбой verify оставляет предыдущую live-версию доступной.

Ориентир: 3–4 человеко-недели.

### P3 — scheduler, outbox и расширение monitoring

Содержание:

1. Durable schedules/occurrences и `schedule_tick`.
2. Catch-up/DST/cancel/concurrency policies.
3. Notification outbox и опциональный Telegram.
4. Daily/weekly/monthly profiles, baseline/diff, alerts и freshness/data-gap UI.
5. Подключение `ai_bot_access`/llms-check к neuro monitoring и optional bot-log import.
6. Weekly digest и quick wins на существующих findings/scores/positions.

Критерии готовности:

- due occurrence создаёт ровно один логический run;
- перезапуск worker не теряет и не дублирует расписание;
- просадка worker не вызывает бесконечный catch-up;
- сбой уведомления не откатывает успешный доменный результат;
- retry доставки и dedupe проверены тестами;
- отсутствие интеграции отображается как «не подключено», а не нулевой показатель.

Ориентир: 2–3 человеко-недели.

### P4 — images, refresh, growth и advisor

Содержание:

1. Локальные бесплатные шаблонные обложки/OG-изображения, alt/license/format gates.
2. Refresh/decay events, quick wins 4–15 и создание новых версий через режим `content_refresh`.
3. Content performance feedback и post-release verification в growth review.
4. `growth_advice` с evidence, приоритетом, expiration и read-only поведением.
5. Платные image providers, GSC OAuth, Webmaster queries и cloud Wordstat — только при наличии доступа и отдельной приёмке.

Критерии готовности:

- refresh не меняет live-версию до успешной публикации новой;
- рекомендации имеют evidence, приоритет и expiration;
- advisor не публикует и не тратит credits без явного запуска;
- отсутствие внешнего API деградирует в честный `unavailable`, а не в нули/ложный успех;
- новая версия сохраняет связь с предыдущей live-версией и причиной refresh.

Ориентир: 3–5 человеко-недель.

Общая оценка: примерно 15–22 человеко-недели, около 3,5–5,5 месяцев для одного разработчика при наличии доступов. Оценка не включает воспроизведение закрытых механик «Цеха» и не предполагает доступ к GSC OAuth/cloud Wordstat/Webmaster queries. P0 и P1 нельзя распараллелить с публикацией до стабилизации tenant isolation и runtime-контрактов.

## 12. Тестовая стратегия и Definition of Done

Обязательные слои:

- unit tests для transitions, gate evaluators, ownership, adapters и scheduler policies;
- pipeline integration tests, которые выполняют реальные handlers на fixtures и проверяют динамические artifact refs, dependency ordering и credit estimates;
- capability tests для `auto`/cloud/browser, unavailable providers и сохранения enqueue context;
- repository integration tests на реальной PostgreSQL для транзакций, RLS, unique constraints и lease;
- contract tests для fake Git/Telegram/LLM providers;
- security tests для uploaded-log ownership, path traversal/symlink и SSRF;
- end-to-end API tests: unauthorized, wrong workspace, missing approval, duplicate submit, failed verification;
- worker tests: retry, DLQ, cancellation, idempotent external effect;
- UI tests для review/release и честных unavailable states;
- golden fixtures для near-duplicate, cannibalization, evidence claims и safe HTML.

Definition of Done для каждой новой возможности:

1. Zod input и явные error cases.
2. Tenant access + RLS + negative tests.
3. Job kind/tool registry/credits/acceptances подключены.
4. Идемпотентность и retry semantics описаны и проверены.
5. Внешний эффект имеет attempt log и verification либо явно помечен как необратимый и подтверждённый пользователем.
6. UI показывает реальный статус и degradation.
7. Документация, attribution и `THIRD_PARTY_NOTICES.md` обновлены при необходимости.
8. `pnpm gates` проходит в чистом окружении.

## 13. Rollout

1. Сначала P0: security, onboarding и ремонт runtime-контрактов; небезопасный `filePath` и ложный browser fallback отключаются сразу.
2. Расширения quick/full/monitoring/neuro/competitors/seo-tags включать флагами на одном workspace и одном проекте.
3. P1 content lifecycle включать на одном проекте; первый article type — обычная статья, GEO material — после стабильного article path.
4. P2 запускать только на staging target, затем на одном сайте с ручным merge/deploy.
5. P3 расписания включать по одному target; Telegram — после тестового чата.
6. P4 advisor работает в read-only режиме до появления отдельного разрешения на действия.

Никакой автоматической миграции существующего контента в новый lifecycle не требуется для первого среза. Импорт должен быть отдельным идемпотентным job с preview и отчётом.

## 14. Решения, которые не блокируют начало P0/P1

Первый release можно вести с defaults:

- один workspace;
- обязательное ручное approval;
- static git/Next.js как первая площадка;
- отдельная ветка/PR, без прямого push в main;
- Telegram опционально;
- локальные бесплатные обложки;
- никаких платных внешних прогонов по умолчанию;
- `published` только после внешней verification.

Перед P2 нужно выбрать конкретную площадку и deploy policy. Перед P3 — канал уведомлений и время ежедневного запуска. Перед P4 — источники изображений, модели LLM по ролям и приоритет внешних API. До появления доступа GSC OAuth, cloud Wordstat и Webmaster queries остаются заблокированными внешними зависимостями, а не причинами имитировать интеграцию.

## 15. Главный риск плана

Главный риск — не недостаток алгоритмов, а попытка автоматизировать публикацию быстрее, чем появляются ownership, evidence, approval и verification. Второй риск — накопление карточек и pipelines, которые формально существуют, но не имеют согласованного runtime-контракта. Поэтому порядок обязателен: tenant isolation → исправление существующих pipelines → lifecycle/gates → human review → publication/verification → schedules/automation → advisor.

## 16. Review-ledger queue и frozen-plan

Review рассматривает реальный production path и тестовый oracle, а не только наличие теста. SQL-контракты проверяются по исполняемым statements и bound values; fake не должен синтезировать поля, которые production не выбрал. Статический ACCEPT означает готовность к следующему разрешённому шагу, но не заменяет выполнение тестов и тем более PostgreSQL integration.

| Finding | Дефект | Исправление и защита |
|---|---|---|
| #26 | Recursive dependency SQL мог потерять транзитивный closure или tenant boundary | Contract test проверяет обе ветки `WITH RECURSIVE`, `UNION`, `j.run_id`, `FOR UPDATE OF j` и zero-spend settlement |
| #27 | Retry мог сохранить lease/cancel marker | Тест запрещает stale `locked_by`/`locked_at`/`heartbeat_at`/`cancel_requested` после возврата в очередь |
| #28 | Retry dead job мог не восстановить общий reserve | Тест проверяет server-owned reserve/refund path и запрет двойного списания |
| #29 | Повреждённые child positions принимались frozen pipeline | Валидация отклоняет дубли, отрицательные индексы, разрывы и несовпадение с immutable plan |
| #30 | Worker tenant lookup test зависел от нестабильного resolver | Tenant resolution стал наблюдаемым и детерминированным; orphan run не исполняется |
| #31 | Reclaim dead/unsettled job мог финализироваться без учёта уже утраченного lease | Reclaim follow-up проверяет durable terminal outcome и не выполняет лишние cascade/DLQ effects |
| #32 | Admin queue list смешивал workspaces | Workspace filter перенесён в repository SQL, GET API и server page; focused suite проходит |

Текущий review-батч #33–#37 закрывает оставшиеся риски: безопасный legacy settlement backfill и privileged migration routing, durable run-level cancellation, транзитивный discard dependents, атомарный finalize/cascade и атомарные admin mutation/audit. До их focused/full verification раздел не является заключением о merge-ready состоянии.

PostgreSQL-specific гарантии — RLS, FK, row/table locks, savepoints, concurrent claim/cancel/retry и migration reconciliation — остаются непроверенными без явно заданной `TEST_DATABASE_URL`. SQL-contract и mocked tests доказывают форму запросов и orchestration wiring, но не поведение реального PostgreSQL. Живые GitHub/deploy, прочие внешние providers и качество LLM-контента также не проверялись.
