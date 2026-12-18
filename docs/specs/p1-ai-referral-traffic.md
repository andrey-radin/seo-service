# P1: трафик из ИИ-ассистентов (AI referral)

## Проблема

Нейро-видимость показывает, упоминают ли нас в ответах ИИ, но не показывает,
приходит ли оттуда трафик. В Метрике переходы из ChatGPT/Perplexity/Алисы и
других ассистентов уже видны как referer-источники, но система их не выделяет:
нельзя ответить «сколько визитов и пользователей дал ИИ за период».

## Решение

- `packages/integrations`: `metrikaReferrers` — запрос Метрики с dimension
  `ym:s:referer` и метриками `ym:s:visits,ym:s:users`; пустой ответ честно
  возвращает пустой список.
- `apps/worker/src/handlers/ai-referrals.ts`:
  - реестр ИИ-источников (ChatGPT, Perplexity, Gemini, Copilot, Claude, Алиса,
    DeepSeek, Qwen, GigaChat) с регистрируемыми хостами;
  - `aiSourceOf` сравнивает хост по границе домена (`chatgpt.com.evil.test` не
    считается ChatGPT);
  - `buildAiReferralReport` агрегирует визиты/пользователей, долю от всех
    referer-визитов, топ-страницы источника; без счётчика статус `unavailable`,
    без данных — заметка, а не выдуманные нули по источникам.
- `integration_sync target=ai_referrals` (tool `ai_referral_traffic`, T1,
  0 кредитов): берёт Метрику из per-project credentials или env, пишет
  `ai-referrals.csv` в `REPORTS_DIR/<runId>`, регистрирует отчёт (доступен для
  скачивания и share-ссылки) и `manifest.aiReferrals`, возвращает полноту 0 при
  недоступном источнике.

## Критерии приёмки

- Переход из `chat.openai.com` и `chatgpt.com` суммируется в один источник
  ChatGPT; обычные сайты в источники ИИ не попадают.
- Доля считается от всех referer-визитов периода; пустой список даёт `0`, а
  отсутствие счётчика Метрики — `unavailable` с причиной.
- CSV содержит `source,label,visits,users,share,top_referers` и экранирует
  запятые/кавычки.
- Тесты без сети (mock fetch) проходят через `pnpm gates`.

## Вне рамок

- Атрибуция конверсий по целям Метрики внутри ИИ-источников (можно добавить
  `ym:s:goal<id>Reaches` позже).
- Трафик из приложений ассистентов без referer (не виден в Метрике).
