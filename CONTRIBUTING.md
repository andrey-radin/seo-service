# Contributing

Спасибо за интерес к проекту. Ниже — минимальный набор правил, которые делают
ревью быстрым.

## Окружение

- Node.js >= 22.12, pnpm 12 (`pnpm install --frozen-lockfile`)
- PostgreSQL 18 с расширением `vector` (pgvector)
- Запуск: `pnpm web:dev` + `pnpm worker:dev`, см. README и `docs/deployment.md`

## Правила кода

- Язык интерфейса и документации — русский. Код и идентификаторы — английские.
- Минимальное полное изменение: без лишних рефакторингов и «улучшений заодно».
- Новая нетривиальная логика — с тестом (vitest). Сначала красный тест, потом код.
- Границы пакетов контролирует `scripts/import-graph.mjs`: доменные пакеты
  (`packages/*`) не импортируют приложения (`apps/*`) и не ходят в БД напрямую —
  только через порты/репозитории `@seo/db`.
- Секреты никогда не коммитятся: `.env`, ключи, токены. `.env.example` — без значений.

## Проверки перед PR

```bash
pnpm gates        # typecheck + lint + tests + gitleaks + license + import-graph + rules
pnpm test:e2e     # для изменений UI
```

`pnpm gates` должен быть зелёным — это обязательное условие мержа.

## Коммиты

- Один коммит = одна логическая единица.
- Сообщение на русском или английском, в стиле `feat(scope): суть` / `fix(scope): суть`.
- Не используйте `--no-verify` и не переписывайте чужую историю.

## Структура

```
apps/web          Next.js UI + REST API
apps/worker       очередь задач, lanes, браузерная дорожка
packages/*        доменные пакеты (core, db, crawler, serp, neuro, llm, tools…)
infra/            установка, Caddy, миграции, бэкапы
e2e/              Playwright smoke
docs/             архитектура, деплой, интеграции, API, спеки
```

Вопросы по архитектуре — `docs/architecture.md`, процесс работы с агентами —
`AGENTS.md` и `docs/AGENT-PROCESS.md`.
