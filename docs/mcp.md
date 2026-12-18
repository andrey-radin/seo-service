# MCP-сервер (read-only)

MCP endpoint для AI-агентов: проекты, прогоны, находки, скоры, семантика,
нейро-метрики. Только чтение — постановка прогонов, кредиты и любые изменения
через MCP не предусмотрены (write — отдельная фаза с аудитом).

Базовый URL: `http://<host>:3000/api/mcp`. Транспорт — Streamable HTTP,
**stateless** (сессий нет, `Mcp-Session-Id` не требуется), JSON-ответы.

## Аутентификация

Тот же Bearer-ключ `seo_*`, что и REST v1: scope `read` обязателен, лимит —
per-key в минуту (см. [api.md](api.md)). Никаких отдельных MCP-ключей.

```http
POST /api/mcp
Authorization: Bearer seo_...
Content-Type: application/json
Accept: application/json, text/event-stream
```

## Инструменты

| Tool | Параметры | Что отдаёт |
| --- | --- | --- |
| `list_projects` | `limit?`, `offset?` | проекты + пагинация |
| `get_project` | `projectId` | один проект |
| `list_runs` | `projectId`, `limit?`, `offset?` | прогоны проекта |
| `get_run` | `runId` | один прогон |
| `list_findings` | `runId`, `limit?`, `offset?` | находки прогона |
| `get_scores` | `runId` | скоры прогона |
| `list_keywords` | `projectId`, `keywordSetId?`, `limit?` | наборы фраз или фразы набора |
| `get_neuro_metrics` | `projectId`, `since?`, `engines?`, `limit?` | дневные нейро-агрегаты |

Ответ `tools/call` — JSON в `content[0].text`; ошибки доступа — `isError: true`
с текстом `not_found` (чужие объекты не раскрываются).

## Пример (JSON-RPC)

```bash
curl -sS http://localhost:3000/api/mcp \
  -H "Authorization: Bearer $SEO_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_projects","arguments":{}}}'
```

## Подключение клиентов

- **Claude Desktop / Cursor**: добавить в конфиг MCP-сервера `http`-транспорт
  с URL `http://<host>:3000/api/mcp` и заголовком `Authorization: Bearer seo_...`.
- **Codex CLI**: `codex mcp add seo --url http://<host>:3000/api/mcp` + bearer
  через env/конфиг клиента.
- Любой MCP-клиент с Streamable HTTP и Bearer-аутентификацией.

## Отличия от REST v1

- MCP — другой транспорт над теми же repo-функциями; поля ответов совпадают
  с REST v1 (манифесты прогонов не отдаются).
- `list_keywords` и `get_neuro_metrics` доступны только через MCP — в REST v1
  их эндпоинтов нет.
- Rate-limit общий с REST: один счётчик на ключ.
