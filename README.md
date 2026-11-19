# seo-service

Платформа SEO / GEO / AEO для команды «Текарт». Спецификация: `Qwen_markdown_20261118_0gp5lwzwy.md` (v3.7.1).

Монорепозиторий: `apps/web` (Next.js, UI ru, REST `/api/v1`, SSE), `apps/worker` (очередь, джобы,
планировщик), `packages/*` (db, core, shared, crawler, integrations, serp, neuro, llm, importers,
reports, skills, tools), `infra/` (нативные процессы владельца).

## Быстрый старт (dev)

```bash
pnpm install
cp .env.example .env          # заполнить DATABASE_URL, BETTER_AUTH_SECRET, SETUP_CODE, LLM_*
pnpm db:migrate               # единый runner: advisory-lock, бэкап, транзакция
pnpm web:dev                  # http://localhost:3000
pnpm worker:dev               # service-lane
```

Проверки: `pnpm gates` (typecheck, lint, test, gitleaks, license, import-graph, rules-manifest).
Требуется PostgreSQL 18 нативно; Docker/K8s/Redis не используются (см. §28 ТЗ).
Клиентские утилиты PostgreSQL на Windows ищутся автоматически (или задайте `PG_BIN`/`PG_MAJOR`).

LLM (§9.5): адаптер A работает с любым [OI]-совместимым API — задайте `LLM_BASE_URL`,
`LLM_MODEL`, `LLM_API_KEY` (например, plusvibe `https://plusvibeapi.ru/v1`).
Без `LLM_BASE_URL` используется OpenCode Go (`OPENCODE_GO_BASE_URL`, localhost).
Проверка провайдера: `pnpm --filter @seo/llm smoke`.

## Документы

- `docs/operations.md` — деплой, бэкапы, DR, сессии, капча, инциденты.
- `docs/users.md` — инструкция для коллег.
- `docs/architecture.md` — границы процессов, очередь, evidence, решения.
- `docs/spikes/` — спайки Appendix C (go/no-go до зависимой реализации).
- `THIRD_PARTY_NOTICES.md` — донорский код и лицензии.
