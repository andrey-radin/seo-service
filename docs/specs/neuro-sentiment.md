# Спека: sentiment и aspect-анализ в нейро-цитировании (neuro-sentiment)

## Цель

Понимать не только «упомянули/не упомянули», но **как** ИИ говорит о бренде:
позитив/негатив/нейтрально и по каким аспектам (цена, качество, поддержка,
функции, репутация). Данные для GEO-стратегии: что чинить в первую очередь.

## Вход / результат

- Вход: `answer_text` из `ai_checks` (уже сохраняется), существующий
  `citation_quality` LLM-контур.
- Результат: поля `sentiment` (positive/negative/neutral/mixed + score -1..1),
  `sentiment_aspects` (jsonb: {price:…, quality:…, support:…, features:…, reputation:…}
  каждое со значением и тональностью) в `ai_checks`; агрегация в
  `neuro_metrics_daily.breakdown`.

## Границы

- Только для `status=ok` ответов; unavailable/no_answer — без sentiment.
- Не ломаем citation_quality: sentiment — расширение того же вызова или
  соседний taskKind `sentiment_analysis` (решить по стоимости токенов;
  предпочтительно — одно расширение промпта citation_quality, дешевле).
- Бренд может отсутствовать в ответе — тогда sentiment = null (не выдумывать
  тональность чужого текста). Тональность считается ТОЛЬКО про бренд/продукт,
  не про тему вопроса.
- Версионирование промпта — `PROMPT_VERSION` bump.

## Дизайн

1. `packages/neuro/src/sentiment.ts` — схема ответа LLM (zod), маппинг в
   поля, fallback на neutral при невалидном JSON.
2. В `citation_quality` handler: после существующей оценки — sentiment-вызов
   (тот же answer_text, промпт «тональность упоминаний бренда X + аспекты»).
   Кэш `llm_cache` по input-hash — повторы не стоят.
3. `aggregateDaily`: средний sentiment score по движку/дню, топ-аспекты,
   доля negative — в `breakdown` jsonb (без миграций).
4. UI: в карточке нейро-метрик — sentiment-тренд + «что критикуют» (топ
   negative aspects за период).

## Приёмка

- Тесты: парсинг sentiment-ответа, mixed/neutral границы, null при отсутствии
  бренда, агрегация в breakdown.
- e2e neuro_check на qwen/yandex → sentiment заполнен у ok-ответов.
- `pnpm gates` зелёный.

## Оценка

~1.5 дня: промпт+схема+запись+агрегация+UI-поле.
