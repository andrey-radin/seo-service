# Backend hardening: логирование, ошибки, rate-limit (ревью 09.12)

Источник: ревью бэкенда по backend-patterns. Три разрыва:
web без логов, разрозненные error-формы, in-memory rate-limit.

## 1. Веб-логгер `apps/web/src/lib/logger.ts`

Порт worker-логгера (`apps/worker/src/logger.ts`): JSON-строки в stdout,
уровни debug/info/warn/error, `redactDeep` из `@seo/shared` (секреты не
попадают в лог), `child(fields)`. Плюс `logRequestError(route, error,
request)` — вытаскивает `x-request-id`, method, path, имя/код/стек
ошибки (стек только в dev или всегда — решено: всегда, redactDeep
вырежет секреты; stack ограничен 2k символов).

## 2. Request-id сквозь прокси

`src/proxy.ts` уже собирает request headers для CSP — добавляем
`x-request-id: <uuid>` на каждый запрос (документы и API). Route handlers
читают его через `request.headers.get("x-request-id")`; в ответ прокси
не пишет (чтобы не трогать streaming/SSE-ответы — у них свои headers).

## 3. Единый error-mapper `apps/web/src/lib/api-error.ts`

`uiApiError(error, { route, request })`:
- `NotFoundError` → 404 `{ error: "not_found" }`
- `ForbiddenError` → 403 `{ error: "forbidden" }`
- `isDatabaseSchemaError` → 503 `{ error: "db_schema_drift" }`
- `ZodError` → 400 `{ error: "validation", issues }`
- handler вернул undefined → 500 (через `withUiApiError`)
- прочее → `logRequestError` + 500 `{ error: "internal" }`

**Миграция завершена (09.12):** добавлен HOF `withUiApiError(route, handler)`
— codemod обернул все UI route handlers (40 файлов, ~60 методов):
`export async function GET` → `async function GETImpl` +
`export const GET = withUiApiError("GET /api/…", GETImpl)`.
Не тронуты: `/api/v1/*` (свой контракт `apiErrorResponse`),
`/api/auth`, `/api/mcp`, `healthz`, `readyz`, `/api/runs` и
`/api/runs/stream` (уже с uiApiError внутри). `contentError` в
content-api.ts остаётся — доменные ошибки контента маппятся раньше.

## 4. Rate-limit — РЕШЕНИЕ: остаётся in-memory (вариант б, 09.12)

DB-backed счётчик требует новую таблицу = миграция; для self-hosted
single-instance текущий in-memory достаточен и уже задокументирован
в docs/api.md («на экземпляр», нужен общий счётчик для мульти-инстансов).
Пересмотр — при SaaS-упаковке или горизонтальном масштабировании.

## 5. `GET /api/runs` (09.12)

JSON-список последних 50 прогонов пользователя для UI/интеграций:
repo `listUserRecentRuns` (те же поля, что на странице /runs) + тонкий
handler с uiApiError. Для внешних клиентов остаётся `/api/v1`.

## Тесты

- `logger.test.ts`: JSON-строка валидна, уровень фильтруется, redactDeep
  режет token-like поля, child наследует base fields.
- `api-error.test.ts`: NotFound→404, Forbidden→403, Zod→400+issues,
  schema-drift→503, неизвестное→500 и вызов логгера (мок sink).
- proxy request-id — существующие proxy-тесты не ломаются (если есть).

## Приёмка

`pnpm gates` зелёный; в dev-логе видна JSON-строка при намеренной 500
(проверить на одном роуте через подброшенную ошибку — вручную).
