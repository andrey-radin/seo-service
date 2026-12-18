# Нейро-видимость: повторы и доверительные интервалы

Источник методологии: habr.com/ru/articles/1102722 — ответ ИИ-движка на один
промпт нестабилен; видимость = доля ответов с сайтом на серии повторов +
погрешность (интервал Уилсона, NIST). У нас только browser-lane, API нет.

## Решения

1. `neuro_check` принимает `payload.repeats` (int): каждый промпт задаётся
   `repeats` раз подряд, каждая попытка — отдельная строка `ai_checks` и
   отдельная запись `entries` с полем `repeat` (1-based). Пейсинг §13.4
   применяется между всеми попытками, не только между промптами.
   - Дефолт 1, максимум `maxRepeatsPerRun = 25` (статья: ±20 п.п. требует 25
     повторов; ±10 п.п. — 97, что для browser-lane неприемлемо за один run —
     накапливаем сериями через neuro_monitoring).
   - Невалидное значение (не число, <1) → 1; >25 → clamp до 25.
   - `costEstimate` в `neuro_spot_check` и `neuro_monitoring` умножается на
     repeats.
2. `packages/neuro/src/stats.ts`:
   - `wilsonInterval(k, n, z=1.96)` → `{low, high} | null` (null при n=0).
     Формула Уилсона 1927 (как `statsmodels proportion_confint method="wilson"`).
   - `repeatsNeeded(margin, z=1.96)` → ceil(z²·0.25/margin²) — консервативная
     оценка NIST при доле 0.5.
3. `summarizeSpot` (metrics.ts): `mentionRateCi`, `citationRateCi`
   (`{low, high} | null`) на уровне summary и per-engine. null при ok=0.
4. `aggregateDaily` (aggregate.ts): в `breakdown` каждой метрики —
   `mentionRateCi`, `citationRateCi` и `confidence: 0.95`. Если ok < 25 —
   note «серия повторов недостаточна для ±20 п.п.».
5. Отчёт `neuro_check`: `limits.repeats`, поле `repeats` в репорте, note с
   требуемым числом повторов для ±20/±10 п.п.

## Чего не делаем

- API-транспорт (у проекта его нет — бесплатный).
- Миграции БД: CI живут в `breakdown` (jsonb) и манифестах.
- Изменение критерия попадания (site_cited) между замерами — не трогаем.

## Проверки

- stats.test.ts: wilson(6,20)≈[0.145,0.52], wilson(30,100)≈[0.22,0.40],
  n=0→null; repeatsNeeded(0.2)=25, (0.1)=97, (0.05)=385.
- neuro-check.test.ts: repeats=3 → transport.ask вызван prompts×3 раз,
  entries содержат repeat 1..3.
- aggregate.test.ts: breakdown содержит CI.
- `pnpm gates` зелёный.
