# P0: внешние уведомления Telegram и email (SMTP) поверх outbox

## Решение

- Каждый insert в `notifications` (`saveNotification`) дополнительно кладёт в
  `notification_outbox` по одному событию на канал: `notification.telegram` и
  `notification.smtp` (dedupe `notification:<id>:<channel>`, payload — снимок
  уведомления). Дедуп и ретраи остаются на outbox.
- Воркер (`main.ts`) передаёт в maintenance диспетчер: события публикации идут
  в `deliverPublicationNotification`, события `notification.*` — в транспорт
  канала. Не настроенный канал пропускается (ack без ошибки); permanent-ошибки
  (неверный токен/получатель) уходят в `failed`, сетевые/5xx/429 — в retry.
- Транспорты без новых зависимостей:
  - `apps/worker/src/notifications/telegram.ts` — Bot API `sendMessage` через
    `fetch` (токен не попадает в текст ошибок);
  - `apps/worker/src/notifications/smtp.ts` — минимальный SMTP-клиент на
    `node:net`/`node:tls`: порт 465 (implicit TLS) и 587 (STARTTLS), EHLO,
    AUTH PLAIN/LOGIN, MAIL/RCPT/DATA, UTF-8 заголовки и тело, dot-stuffing,
    детерминированный `Message-ID` из `event.id`.
- Настройки каналов — переменные окружения инсталляции (как остальные
  интеграции): `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `SMTP_HOST`,
  `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `SMTP_TO`.
  Редактируются в админ-панели ключей (маскированно, требуется перезапуск).
  `shortcut: глобальные env-каналы, при мульти-workspace — credentials scope=workspace`.

## Новые триггеры

- `source_unavailable` — SERP/интеграции: часть источников недоступна.
- `parser_drift` — canary обнаружил дрейф селекторов нейро-движка.
- `neuro_visibility_drop` — mention rate упал на ≥5 п.п. к прошлому агрегату.
- `report_ready` — готов любой отчёт, кроме `weekly_digest` (у него своё).
- Прочие существующие уведомления (запуски, DLQ, публикации) получают
  внешнюю доставку автоматически.

## Критерии приёмки

- При наличии Telegram/SMTP-переменных уведомление доставляется в оба канала;
  без переменных события канала завершаются ack без отправки.
- Ошибки транспортов классифицируются: 5xx/сеть/таймаут — retry, неверный
  токен/получатель/5xx SMTP-команды — permanent.
- Секреты не попадают в `error` outbox и логи.
- Новые триггеры создают уведомление инициатору run с дедупом по kind/entity.
- `pnpm gates` и `pnpm --filter @seo/web build` проходят.
