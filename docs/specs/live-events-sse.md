# Live-обновления запусков через SSE (рекомендация №7 продукт-аудита)

## Проблема

`/runs` и `/runs/[runId]` обновляются через `AutoRefresh` —
`router.refresh()` каждые 5 с всё время, пока есть активный запуск.
Это перерисовывает всю RSC-страницу, жжёт запросы и даёт фиксированную
задержку до 5 с. SSE уже используется для уведомлений
(`/api/notifications/stream`, LISTEN/NOTIFY) — для статусов runs
NOTIFY нет, поэтому делаем polling-снапшот внутри стрима.

## Решение

1. **Repo `listActiveRunProgress(db, userId)`** — снимок прогонов
   пользователя (initiatedBy, как на страницах /runs; tenant-изоляция
   через RLS): runId, projectId, status, счётчики джоб
   (done/total), вид текущей running-джобы, completeness бегущей джобы.
   Плюс прогоны, завершившиеся за последние 2 минуты (чтобы UI узнал
   о финале даже если подключился позже).

2. **SSE `/api/runs/stream`** — auth через `getCurrentUser`, каждый тик
   (2 с) выполняет `withWorkspace` + `listActiveRunProgress`, считает
   сигнатуру (JSON) и шлёт `data:` только при изменении. Heartbeat
   `: keep-alive` каждые 25 с. Клиент отключился → `cancel()` стопает
   интервал.

3. **Клиент `LiveRefresh`** — заменяет `AutoRefresh` на `/runs` и
   `/runs/[runId]`: `EventSource('/api/runs/stream')`, на `message` →
   `router.refresh()`. Если SSE не открылся за 8 с (readyState CLOSED
   после ошибок) — fallback на interval 5 с, как раньше.

## Границы

- Только чтение; worker не трогаем, NOTIFY не добавляем (min diff).
- Polling в SSE — осознанно: нагрузка = 1 лёгкий запрос / 2 с на
  открытого клиента, только пока страница открыта.
- Данные в событии — только статусы/счётчики, без payload джобов.

## Тесты

- `run-events` lib: сигнатура стабильна к порядку строк, меняется при
  смене статуса/счётчиков, терминальные старые прогоны не шумят.
- repo query-capture: SQL содержит workspace-фильтр через projects,
  статусы queued/running/paused, джобы агрегируются, окно finished_at.

## Приёмка

- `pnpm gates` зелёный; на `/runs` и `/runs/[id]` автоперерисовка
  срабатывает по событию ≤2 с после смены статуса.
- При недоступном SSE страница продолжает обновляться по fallback.
