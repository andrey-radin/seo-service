# Спека: MCP-сервер поверх tools registry (mcp-server)

## Цель

Дать AI-агентам (и маркетологу через своего ассистента) программный доступ
к данным проекта: проекты, прогоны, находки, метрики, семантика. У AutoSEO/
Krawlify/Serpent MCP уже есть — это таблица stakes для agent-ready продукта.

## Вход / результат

- Вход: существующий `packages/tools` registry (TOOLS с zod-схемами,
  `listTools`, `validateToolInput`, `buildToolUnits`) + REST v1 read-модель.
- Результат: MCP endpoint (Streamable HTTP) с инструментами чтения:
  `list_projects`, `get_project`, `list_runs`, `get_run`, `list_findings`,
  `get_scores`, `list_keywords`, `get_neuro_metrics`, `project_chat`-bridge?
  (нет — chat write-like, не включаем).

## Границы — ВАЖНО

- **Read-only первая версия.** Никаких постановок прогонов, кредитов,
  изменений через MCP. Write-инструменты — отдельная спека позже, с
  аудитом и rate-limit.
- Аутентификация: MCP-ключ = существующий API-ключ `seo_*` (Bearer) —
  scopes `read` уже есть, новых сущностей не вводим. Или отдельный
  `mcp_`-префикс ключа если захотим различать в аудите — решить в реализации,
  предпочтительно тот же api_keys.
- Не дублируем REST v1: MCP — это другой транспорт над теми же repo-функциями.
- Rate-limit: тот же per-key лимит + общий MCP-лимит.

## Дизайн

1. **Транспорт**: `@modelcontextprotocol/sdk` (офиц. TS SDK) — Streamable HTTP
   на `apps/web` (`/api/mcp` или отдельный route). Session/stateless —
   начать stateless (проще, достаточно для read-tools).
2. **Tools**: генерируем из каталога read-операций, НЕ из TOOLS registry
   напрямую — registry описывает *запуск* инструментов (write), а MCP v1 —
   *чтение данных*. Маппинг: repo-функции → MCP tool definitions с JSON-schema
   параметрами. Отдельный `packages/mcp` или `apps/web/src/lib/mcp/`.
3. **Resources** (опционально v1.1): project/run как MCP resources.
4. **Аудит**: каждый MCP-вызов → `audit_log` (tool, args-hash, key-id) —
   как REST.
5. **Документация**: `docs/api.md` + `docs/mcp.md` — список tools, примеры
   для Claude Desktop/Cursor/Codex.

## Приёмка

- Тесты: initialize/tools-list/tools-call по спецификации MCP, auth-отказы,
  rate-limit, audit-записи.
- e2e: MCP-клиент (или curl-JSON-RPC) → list_findings по реальному проекту.
- `pnpm gates` зелёный.

## Оценка

~2 дня: SDK-интеграция + ~10 read-tools + auth + тесты + docs.
Зависимость: стабильный read-API (есть).
