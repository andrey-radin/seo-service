# SEO-center

Платформа SEO, GEO и AEO-аналитики для команды. Один self-hosted сервис: технический
аудит сайта, позиции и SERP, семантика, присутствие бренда в ответах нейросетей,
мониторинг, контент и отчёты — поверх реальных источников (Яндекс, Google, LLM),
без выдуманных данных: недоступный источник отдаёт явный отказ, а не ноль.

Построена как монорепозиторий TypeScript: Next.js-приложение, отдельный worker
очереди и PostgreSQL. Работает на вашем сервере, все данные остаются у вас.

---

## Возможности

| Область | Что внутри |
| --- | --- |
| **Аудит сайта** | Собственный краулер с 14 правилами ТЗ + ~21 дополнительной проверкой: robots, sitemap, SSRF-защита на каждом hop, charset/IDN, evidence каждого ответа, SEO-оценка с версиями правил |
| **Позиции и SERP** | Сбор выдачи по запросу (cloud и браузер), позиции 1-based, SERP-фичи, AI-блоки (AI Overview / AI Mode / Алиса), кэш выдачи, анализ ТОП-10 по метрикам |
| **Семантика** | Подбор подсказок, кластеризация по леммам и по ТОП, анализ спроса, каннибализация и перелинковка, частотность Wordstat |
| **Нейро-видимость (GEO/AEO)** | Присутствие бренда в ответах Яндекс/ChatGPT/Perplexity/DeepSeek/Qwen: доля голоса, упоминания, цитирования, качество цитат |
| **Конкуренты** | Discovery кандидатов, доля голоса, близость семантики, совместная видимость; подтверждение tracked — только вручную |
| **Контент** | Жизненный цикл статьи: бриф → черновик → факт-чек → review → публикация, неизменяемые версии, gates, редакционный календарь |
| **Мониторинг** | Регулярные проверки сайта и нейро-видимости, дифф аудитов (новые/решённые/ухудшенные), KPI и SEO-прогноз с явными допущениями |
| **Отчёты** | CSV/XLSX/Markdown/DOCX, выгрузка реальных запросов Вебмастера/GSC, скачивание с проверкой доступа |
| **Интеграции** | Яндекс (Search API, Wordstat, Метрика, Вебмастер), Google (PageSpeed, Search Console), LLM (OpenAI-совместимый API), TopVisor, pgvector |
| **Администрирование** | Пользователи и роли, кредиты, очередь и DLQ, каталог LLM-моделей, маскированные ключи интеграций, журнал действий, health |

61 обработчик доступен через API и контекстные разделы проекта; в каталоге
интерфейса — 23 основные операции и 9 готовых сценариев («SEO-работ»),
специализированные свёрнуты.

## Скриншоты

Тёмная тема «приборная панель» — по умолчанию; светлая включается системой.

| Обзор проекта | Запуски |
| --- | --- |
| ![Обзор проекта](docs/screenshots/project-overview.png) | ![Запуски](docs/screenshots/runs.png) |

| Инструменты | Сценарии |
| --- | --- |
| ![Инструменты](docs/screenshots/tools.png) | ![Сценарии](docs/screenshots/scenarios.png) |

| Мониторинг | Чат по проекту |
| --- | --- |
| ![Мониторинг](docs/screenshots/monitoring.png) | ![Чат](docs/screenshots/chat.png) |

## Быстрый старт (разработка)

Нужны Node.js >=22.12, pnpm 12 и PostgreSQL 18 (с расширением pgvector). Redis не используется.

```bash
pnpm install
cp .env.example .env        # заполнить DATABASE_URL, BETTER_AUTH_SECRET, MASTER_KEY_PATH
pnpm db:migrate             # runner с advisory-lock, pre-flight и авто-бэкапом
pnpm web:dev                # http://localhost:3000
pnpm worker:dev             # очередь, lane service
```

Первый вход — страница `/setup`: код из `SETUP_CODE` в `.env` создаёт администратора.
Регистрация закрыта, дальше пользователей создаёт администратор.

Проверки перед отправкой:

```bash
pnpm gates      # typecheck, lint, тесты, gitleaks, license, import-graph, rules-manifest
pnpm test:e2e   # playwright-смоук UI (см. ниже)
```

**E2E (Playwright).** Смоук всего интерфейса: логин, все страницы, проектные
вкладки, мобильный вид (390px) и сбор console/HTTP-ошибок. Требования:

```bash
pnpm web:dev    # dev-сервер на :3000
pnpm qa:user    # один раз: QA-учётка qa-audit@test.local (admin, тестовый пароль)
pnpm test:e2e   # desktop + mobile прогоны
```

Email/пароль QA-учётки переопределяются env `E2E_QA_EMAIL` / `E2E_QA_PASSWORD`.
Тесты используют системный Chrome (`channel: "chrome"` в `playwright.config.ts`);
для CI без Chrome — `pnpm exec playwright install chromium` и убрать `channel`.

## Развёртывание

Продукт рассчитан на нативную установку на сервер владельца (без Docker и Redis):
PostgreSQL, обратный прокси Caddy с TLS, процессы web и worker (плюс отдельный
browser-lane для браузерных задач). Пошагово — см. [руководство по развёртыванию](docs/deployment.md).

## Стек

Next.js (App Router) · TypeScript strict · PostgreSQL 18 + Drizzle ORM · pnpm
workspace · Playwright (браузерные задачи) · pgvector. Строгий контроль границ
слоёв и состава зависимостей через собственные гейты.

## Структура репозитория

```
apps/web          Next.js: интерфейс, аутентификация, REST API, SSE
apps/worker       Очередь джоб, планировщик, браузерная дорожка
packages/*        core, db, shared, crawler, integrations, serp, neuro,
                  llm, importers, reports, retrieval, skills, tools, content
infra/            установка, Caddy, миграции, бэкапы (restic)
e2e/              playwright-смоук UI (pnpm test:e2e)
docs/             архитектура, развёртывание, интеграции, инструменты, API
```

## Документация

- [Архитектура](docs/architecture.md) — слои, процессы, очередь, доступ к данным.
- [Развёртывание](docs/deployment.md) — установка, переменные окружения, миграции, бэкапы и восстановление.
- [Интеграции](docs/integrations.md) — внешние источники и настройка ключей.
- [Инструменты](docs/tools.md) — справочник возможностей.
- [REST API](docs/api.md) — чтение проектов, прогонов и находок по ключу.
- [Для пользователей](docs/usage.md) — работа в интерфейсе.

## Лицензия

См. [LICENSE](LICENSE).
