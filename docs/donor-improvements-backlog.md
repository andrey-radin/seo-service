# Donor Improvements Backlog and Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Закрыть незавершённые полезные механики `seo-factory-starter`, не копируя Python runtime, CSV orchestration и вторую очередь.

**Architecture:** Детерминированные алгоритмы живут в чистых TypeScript-функциях; существующие handlers/pipelines только вызывают их и сохраняют результаты в run manifest или content metadata. UI остаётся read-only там, где не требуется отдельное approval действие.

**Tech Stack:** TypeScript strict, Vitest 5, Drizzle ORM, PostgreSQL, Next.js App Router, React Server Components.

**Spec:** `docs/seo-mashina-integration-plan.md`, разделы 7.2–7.8 и 10.

**Статус на 2026-11-29:** пункты 3–9 реализованы и проверены. `pnpm gates` с
`seo_service_test`: 199 файлов / 2017 passed / 1 skipped; без тестовой БД —
194 файла / 1995 passed / 23 skipped. Typecheck, lint, gitleaks, license,
import-graph и rules-gate зелёные. Production build и authenticated UI-smoke прошли.
Миграции `0108`–`0124` применены к `seo_service` и с нуля к `seo_service_test`,
RLS-verifier чист; commit/push не создавались.

## Global Constraints

- Не применять миграции к неподтверждённой БД; новые миграции для пунктов 3–9 не требуются.
- Не создавать commit/push без отдельного разрешения владельца.
- Не раскрывать secrets/credential ciphertext; UI показывает только публичные DTO.
- Любой внешний эффект требует явного запуска; рекомендации не публикуют контент и не тратят credits.
- Отсутствие данных → `null`/`unavailable`/`partial`, а не ноль или ложный успех.
- Перед Next.js-правками соблюдать `apps/web/AGENTS.md` и локальную документацию Next.js.
- PostgreSQL/RLS/locking/concurrency не считаются проверенными без `TEST_DATABASE_URL`.

---

## 1. Полный бэклог незавершённых донорских улучшений

| # | Механика | Статус | Выбрано для реализации |
|---|---|---|---|
| 1 | Monitoring/drift/alerts, daily/weekly/monthly profiles, freshness/data-gap UI | частично: recurring monitoring/neuro и audit diff готовы; внешние alerts/profile UI отсутствуют | нет |
| 2 | Telegram delivery и humanized daily/weekly digest через outbox | нет | нет |
| 3 | Semantic page planning: lag, ≥3 показов, merge, used keys, intent/priority | частично | **да** |
| 4 | Competitor content gaps и competitive brief после human confirmation | нет | **да** |
| 5 | Quick audit content/link insights: near-dupe, orphans, sitemap gaps, linking-only | нет | **да** |
| 6 | Warning-oriented E-E-A-T/expertise gate | нет | **да** |
| 7 | Own-page title/description/H1 рекомендации в `seo_tags_by_query` | нет | **да** |
| 8 | Neuro monitoring + `ai_bot_access`/`llms.txt`/optional bot logs | нет | **да** |
| 9 | Recommendations UI, refresh candidates и post-release feedback | частично | **да** |
| 10 | Пакетная генерация контента из backlog | отложено сознательно | нет |
| 11 | Circuit breaker, платные image providers, WordPress/Payload/Bitrix adapters | опционально | нет |

Внешние блокеры, не являющиеся код-долгом: GSC OAuth, Webmaster queries/region scopes, cloud Wordstat, живая проверка качества LLM.

Дополнительная сверка с исходным `andreyradin2017-beep/seo-center` без SMM выявила
приоритетные gaps: external digests, post-release indexing ping, Wordstat dynamics,
OpenGraph/Microdata depth, uptime/backlink quality, manual draft editor/handoff.
Recurring audit/neuro schedules закрыты на общем durable scheduler (`0124`); дефект
скачивания worker-отчётов с `runId` исправлен. Полная матрица — `docs/status.md §9`.

Сознательно отвергнутые донорские паттерны: Python как второй runtime, CSV/JSON как orchestration source of truth, file locks и in-process worker, автоматический push в main, `git reset --hard`/`git checkout --` как rollback, fail-open robots/SSRF, fake-success exit codes.

---

## 2. План реализации пунктов 3–9

### Task 43: Semantic page planning

**Files:**
- Create: `packages/content/src/semantic-plan.ts`
- Create: `packages/content/src/semantic-plan.test.ts`
- Modify: `packages/content/src/index.ts`
- Modify: `packages/db/src/repos/semantics.ts`
- Modify: `apps/worker/src/handlers/content-lifecycle.ts`
- Test: `packages/db/src/repos/semantic-planning.test.ts`

**Interfaces:**
- `SemanticPlanningRow { phrase, source, collectedAt, shows, intent, commerciality, competition, used }`
- `buildSemanticPagePlan(rows, { now, maxLagDays, minShows, limit }): SemanticPagePlan`
- `listSemanticPlanningRows(db, { projectId, region }): Promise<SemanticPlanningRow[]>`
- `content_plan` сохраняет `semanticPlan` в `content_versions.metadata` и использует `entries[].phrase` как `semanticCore`, если вход не задал его явно.

- [x] Написать failing tests для stale/min-shows/used filtering, merge и deterministic priority.
- [x] Запустить `pnpm --filter @seo/content exec vitest run src/semantic-plan.test.ts`, подтвердить RED.
- [x] Реализовать чистый `buildSemanticPagePlan`.
- [x] Добавить repository query с provenance `wordstat_results`/`query_metrics` и used-key признаком из `keyword_targets`/`content_keyword_claims`.
- [x] Подключить resolver к `content_plan` без перезаписи явно заданного `semanticCore`.
- [x] Запустить focused tests и typecheck.

### Task 44: Competitor content gaps

**Files:**
- Modify: `apps/worker/src/handlers/competitors.ts`
- Modify: `apps/worker/src/handlers/competitors.test.ts`

**Interfaces:**
- `analyzeCompetitorContentGaps(snapshots, ourDomain, trackedDomains): CompetitorGapReport`
- `CompetitorGapReport { confirmed: CompetitorContentGap[]; candidates: CompetitorContentGap[]; notes: string[] }`
- `CompetitorContentGap { query, competitorDomains, urls, bestPosition, confidence, recommendedAction }`
- Только `trackedDomains` дают `confirmed`; остальные домены остаются `candidates` и не меняют статус в БД.

- [x] Добавить failing tests: tracked gap, candidate-only gap, our-domain exclusion, empty SERP.
- [x] Запустить `pnpm --filter @seo/worker exec vitest run src/handlers/competitors.test.ts`, подтвердить RED.
- [x] Реализовать pure gap analyzer.
- [x] Добавить `contentGaps` в `CompetitorDiscoveryReport` и snapshot manifest.
- [x] Проверить отсутствие auto-track side effects.

### Task 45: Quick audit content/link insights

**Files:**
- Create: `apps/worker/src/handlers/quick-audit-insights.ts`
- Create: `apps/worker/src/handlers/quick-audit-insights.test.ts`
- Modify: `packages/db/src/repos/linking.ts`
- Modify: `apps/worker/src/handlers/tool-run.ts`
- Modify: `apps/worker/src/handlers/report.ts`

**Interfaces:**
- `getCrawlGraph(db, runId): Promise<CrawlGraphRow | null>`
- `buildQuickAuditInsights({ pages, links, sitemap }): QuickAuditInsights`
- `QuickAuditInsights { nearDuplicates, orphans, sitemapGaps, linkingSummary, notes }`
- Sitemap manifest получает ограниченные примеры `onlyInSitemapUrls`/`onlyInCrawlUrls`; полные списки не раздувают manifest.

- [x] Написать failing tests для title near-dupe, orphan, sitemap gap и пустого графа.
- [x] Запустить focused test, подтвердить RED.
- [x] Реализовать pure analyzer по существующим `crawl_pages`/`crawl_links`.
- [x] Добавить `getCrawlGraph(runId)` и переиспользовать его в latest-graph функции.
- [x] Сохранить `manifest.quickAuditInsights` и добавить раздел в Markdown summary быстрого аудита.
- [x] Проверить, что новый анализ не делает сетевых запросов и не создаёт второй краул.

### Task 46: E-E-A-T expertise gate

**Files:**
- Modify: `packages/content/src/lifecycle/contracts.ts`
- Modify: `packages/content/src/lifecycle/gates.ts`
- Modify: `packages/content/src/lifecycle/gates.test.ts`
- Modify: `apps/worker/src/handlers/content-lifecycle.ts`

**Interfaces:**
- `contentPlanInputSchema` получает optional `authorName`, `authorRole`, `lastmod`.
- `ContentGateContext` получает optional `author`, `lastmod`, `normativeSourceIds`.
- Новый `GATE_IDS` id: `expertise_eeat`; gate warning-oriented, не блокирует публикацию сам по себе.

- [x] Добавить failing test: полный expertise profile → pass; отсутствующие author/role/lastmod → warn с конкретными missing signals.
- [x] Запустить `pnpm --filter @seo/content exec vitest run src/lifecycle/gates.test.ts`, подтвердить RED.
- [x] Реализовать gate и передачу полей из `content_plan`.
- [x] Обновить ожидаемое число gates с 11 на 12 в документации.

### Task 47: Own-page SEO tag recommendations

**Files:**
- Modify: `packages/tools/src/pipelines.ts`
- Modify: `apps/worker/src/handlers/seo-tags.ts`
- Modify: `apps/worker/src/handlers/seo-tags.test.ts`
- Modify: `apps/worker/src/handlers/tool-run.ts`

**Interfaces:**
- `seoTagsByQueryInputSchema.ownUrls?: string[]`
- `SeoTagsReport.ownRows: SeoTagRow[]`
- `SeoTagsReport.recommendations: OwnPageTagRecommendation[]`
- `OwnPageTagRecommendation { url, field: "title"|"description"|"h1", severity, current, suggested, rationale }`
- Рекомендации не меняют HTML/MDX и не запускают refresh автоматически.

- [x] Добавить failing tests для missing title/description/H1 и собственного URL вне конкурентного SERP.
- [x] Запустить `pnpm --filter @seo/worker exec vitest run src/handlers/seo-tags.test.ts`, подтвердить RED.
- [x] Реализовать separate own-page audit и deterministic recommendations.
- [x] Прокинуть `ownUrls` через pipeline/tool-run.
- [x] Проверить empty SERP/degraded path.

### Task 48: Neuro monitoring + bot access

**Files:**
- Modify: `packages/tools/src/pipelines.ts`
- Modify: `apps/worker/src/handlers/tool-run.ts`
- Modify: `apps/worker/src/handlers/neuro-aggregate.ts`
- Modify: `apps/worker/src/handlers/neuro-aggregate.test.ts`
- Modify: `apps/worker/src/handlers/pipelines.test.ts` (если файл существует; иначе `packages/tools/src/pipelines.test.ts`)

**Interfaces:**
- `ai_bot_access` payload может не содержать `url`: handler резолвит домен проекта через `getProjectDomain(projectId)`.
- `neuro_monitoring` добавляет step `bot_access` после `checks`.
- `NeuroAggregateReport.botAccess` содержит независимые `robotsFound`, `allowedCount`, `blockedCount`, `llmsTxt`, `coverage`.

- [x] Добавить failing tests: pipeline dependency, domain resolution, aggregate summary.
- [x] Запустить focused tests, подтвердить RED.
- [x] Реализовать resolver домена и step.
- [x] Добавить bot access summary в aggregate manifest.
- [x] Проверить отсутствие bot logs не превращается в нулевой трафик.

### Task 49: Recommendations UI и refresh candidates

**Files:**
- Create: `apps/web/src/app/projects/[projectId]/recommendations/page.tsx`
- Create: `apps/web/src/components/recommendations-list.tsx`
- Create: `apps/web/src/lib/recommendations-dto.ts`
- Create: `apps/web/src/lib/recommendations-dto.test.ts`
- Modify: `apps/web/src/app/projects/[projectId]/page.tsx`
- Modify: `apps/worker/src/handlers/growth-tools.ts`
- Modify: `apps/worker/src/handlers/growth-tools.test.ts`

**Interfaces:**
- `recommendationView(row)` оставляет только id/type/priority/title/rationale/status/expiresAt/itemId.
- `buildGrowthRecommendations` добавляет `refresh_candidate` для live/publication evidence старше lookback window.
- UI read-only: не публикует, не тратит credits, не меняет статус рекомендации.

- [x] Написать failing DTO test на отсутствие workspace/credentials/raw payload.
- [x] Написать failing growth test на stale live `refresh_candidate`.
- [x] Запустить focused tests, подтвердить RED.
- [x] Реализовать DTO, рекомендацию и страницу.
- [x] Добавить ссылку из проекта.
- [x] Проверить Next.js typecheck и import-graph.

---

## 3. Финальная проверка

- [x] `pnpm typecheck`
- [x] `pnpm lint`
- [x] `pnpm test`
- [x] `pnpm gates`
- [x] `pnpm db:generate` только для проверки отсутствия schema drift; новые миграции не ожидаются.
- [x] Обновить `docs/status.md` и этот бэклог фактическими результатами.
- [x] Не применять миграции и не создавать commit/push.
