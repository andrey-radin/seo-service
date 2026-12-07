# GEO command center + частота промптов (competitive-analysis шаги 1–2)

Цель: витрина нейро-метрик уровня «Сводка» Pixel Plus GEO-проекта и вес
видимости поисковым спросом (wordstat), на уже существующих данных.

## Объём

Новый раздел «Нейро-видимость (GEO)» на `/projects/[id]/monitoring`,
между diff аудита и графиками. Данные только из накопленной базы —
без новых сборов и без LLM.

## Данные

### Движки (из `neuro_metrics_daily`)

Для каждого движка — строка последнего доступного среза и среза
предыдущей даты (последняя дата < текущей по проекту):
mentionRate, citationRate, sov, geoRank, sentiment.avgScore
(из breakdown), promptsChecked + дельты в п.п.
Агрегация по нескольким наборам одного проекта: среднее,
взвешенное по promptsChecked; null-метрики не участвуют.

### Промпты (из `ai_checks`, окно 90 дней)

На промпт — последний `ok`-чек на каждый движок (DISTINCT ON):
- checks/ok, mentionRate = доля ok с brandMentions.count>0
- citationRate = доля ok с siteCited
- brandRank: место первого упоминания бренда среди бренда и
  конкурентов набора по смещению в тексте (меньше = выше); null —
  бренд не упомянут. Конкуренты — из neuro_prompt_sets.competitors,
  позиция — min(competitorMentions[name].positions).
- Частота: `wordstat_results` по нормализованной фразе промпта
  (и её variations), регион = set.region ?? project.settings.region[0];
  выбор строки: предпочтение региона набора, затем freqType
  'phrase' > 'base' > остальные, затем свежесть.
- Тренд mentionRate: текущее окно (0–30 дн) vs предыдущее (30–60 дн)
  по ok-чекам промпта.

### Сводные

- weightedVisibility = Σ(freq·mentionRate)/Σ(freq) по промптам
  с freq>0; рядом показываем покрытие (сколько промптов с частотой).
- sentiment: средний sentimentScore по последним ok-чекам.

## UI

Серверный рендер, без клиентского JS (как остальные секции страницы):
1. KPI-полоса: видимость бренда (взвешенная), цитирование сайта,
   SoV, тональность, GEO Rank — с дельтой к прошлому срезу.
2. Таблица движков: Движок | Видимость | Цитирование | SoV | GEO Rank |
   Тональность | Промптов | Δ.
3. Таблица промптов (top-50 по частоте, без частоты — в конец):
   Промпт | Набор | Частота | Видимость | Цитир. | Позиция | Тренд.
4. Пустые состояния: нет наборов → CTA на NeuroPromptSets ниже;
   нет частот → подсказка про сценарий «Семантика».

## Честность данных

- «н/д» вместо 0 при отсутствии ok-чеков (как в aggregate.ts).
- Cold start (<12 проверок) — пометка «данные накапливаются».
- Частота есть только если фраза совпала с wordstat — показываем
  «—» и долю покрытия, не выдумываем.

## Файлы

- `packages/db/src/repos/neuro.ts` — `listLatestNeuroPromptChecks`,
  `aggregateNeuroPromptWindows` (текущее/предыдущее окно).
- `packages/db/src/repos/semantics.ts` — `getWordstatPhraseShows`.
- `packages/neuro/src/dashboard.ts` — чистая агрегация (engineRows,
  promptRows, weightedVisibility, brandRank).
- `packages/neuro/src/dashboard.test.ts` — юнит-тесты.
- `packages/db/src/repos/neuro-dashboard.test.ts` — query-capture тесты.
- `apps/web/src/lib/neuro-dashboard.ts` — сборка view-модели.
- `apps/web/src/components/neuro-dashboard.tsx` — разметка.
- `apps/web/src/app/projects/[projectId]/monitoring/page.tsx` — секция.

## Критерии приёмки

- `pnpm gates` зелёный; новые тесты красные до реализации.
- На проекте без neuro-данных секция не ломает страницу (пустое
  состояние с CTA).
- Частота отображается только при реальном совпадении фразы.

## Итог реализации

Сделано: `packages/neuro/src/dashboard.ts` (aggregateEngineMetrics,
diffEngineMetrics, brandRankOf, buildPromptPerformance,
weightedVisibility, pickWordstatShows), repo-функции
`listLatestNeuroPromptChecks` / `aggregateNeuroPromptWindows` /
`getWordstatPhraseRows`, `apps/web/src/lib/neuro-dashboard.ts`,
`components/neuro-dashboard.tsx`, секция на monitoring-странице.

Что сломалось и как чинилось:
- drizzle `sql` разворачивает массив-параметр в row-конструктор
  `($1,$2)` — `unnest(${keys}::text[])` не работает; список фраз
  собирается через `sql.join` отдельными bind-параметрами.
- `NeuroMetricDailyRow` не хранит sentimentScore колонкой — tone
  берётся из `breakdown.sentiment.avgScore` (как в monitoring-charts).
- В `aggregateEngineMetrics` поле `sets` сделано опциональным:
  тестовые/внешние агрегаты могут не знать разбиение по наборам.
- Проверено вживую: на проекте без проверок — empty state с CTA,
  на проекте с ai_checks — KPI «н/д» (нет metrics_daily), таблицы
  движков и промптов с частотами/трендами.
