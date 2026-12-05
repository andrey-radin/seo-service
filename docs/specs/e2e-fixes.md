# Фиксы по итогам e2e-прогона wolfrus.ru

Источник: полный прогон ~55 запусков (62 инструмента, 9 пайплайнов). Ниже — подтверждённые дефекты и способ исправления.

## Дефекты и решения

1. **content_produce / tool-card пайплайны падают в orchestrator** (`unknown`: "idempotency key … already belongs to a different unit specification").
   Причина: orchestrator-джоба получает `unit_index=0`, коллидирует с unit 0 замороженного плана; `enqueuePipelinePlan` считает её плановым unit'ом.
   Фикс: `pipeline_orchestrator` сохраняется с `unit_index = NULL` (он не плановый unit). Плюс `EnqueueValidationError` в worker классифицируется как `validation`, а не `unknown`.

2. **neuro_monitoring pipeline не ставится**: unit `neuro_check` несёт `payload.engines[]` без `neuroEngine`, `enqueueRun` требует neuroEngine (§13.3).
   Фикс: при отсутствии `unit.neuroEngine`/`parsed.neuroEngine` движки берутся из `payload.engines` (строки); сессии резолвятся per-engine в manifest. Handler и так фан-аутит по движкам и сам резолвит сессии.

3. **competitors pipeline**: шаг шлёт `keywordSetId`, `buildSerpTargets` понимает только queries/query/tracked_keywords.
   Фикс: `buildSerpTargets` поддерживает `keywordSetId` + `projectId` → `store.listKeywordsBySet`.

4. **languagetool_check**: API ждёт `language=ru-RU`, слали `lang=ru`.
   Фикс: параметр `language`, нормализация `ru`→`ru-RU`, `en`→`en-US` и т.п.

5. **sitemap_audit standalone**: требовал страницы краула текущего run.
   Фикс: fallback origin из payload.url / sitemapUrl / домена проекта; `compareWithCrawl=false` → без диффа; `sitemapUrl` добавляется seed-кандидатом.

6. **traffic_sync**: цели Метрики — все цели счётчика, включая чужие проекты.
   Фикс: опциональный `goalIds` в payload → фильтр определений целей до запроса метрик + note в отчёте.

7. **playwright-core не резолвится из @seo/neuro**: dynamic import из пакета без зависимости.
   Фикс: `playwright-core` добавлен в dependencies `@seo/neuro` (версия как в worker). Локальный junction удалён.

## Проверка (2026-12-04, проект wolf)

- `pnpm gates` — зелёный (typecheck, lint, 2126 тестов, gitleaks, license, import-graph, rules).
- `content_produce` (tool-card, kind=tool): run `44ed76dc` — orchestrator `unit_index=null`, все 7 unit'ов DONE. Ранее: падение за ~19мс `unknown`.
- `competitors` (kind=pipeline): run `bdaa2ac4` — DONE, `competitor_discovery` собрал SERP по фразам `keywordSetId`.
- `neuro_monitoring` (kind=pipeline): run `4ba65f57` — DONE; `neuro_check` отработал в browser-lane (5 проверок, честный `captcha` → метрики «н/д»), aggregate + report.
- `sitemap_audit` standalone: DONE — origin из домена проекта, 347 URL / 5 карт.
- `languagetool_check`: DONE — реальные находки (орфография/тире) через `language=ru-RU`.
- `traffic_sync`: DONE — цели помечены «(все цели счётчика)», добавлен фильтр `goalIds`.
- `playwright-core` — зависимость `@seo/neuro`, junction удалён.

## Найдено дополнительно (не входило в список, исправлено)

- `EnqueueValidationError` и доменные `ContentConflictError`/`ContentValidationError` классифицировались как `unknown` → теперь `validation`.
- `content_plan` на повторный slug → `ContentConflictError` («Content slug already exists») — теперь честный `validation` вместо `unknown`; для повтора нужен `contentId`/refresh.
