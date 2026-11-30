# Открытые вопросы и нерешённые задачи

Файл-накопитель: всё, что **сознательно отложено**, заблокировано снаружи или
требует решения владельца. Каждый пункт имеет ID — на него можно ссылаться в
коммитах и в `docs/status.md`.

Правила ведения:

- пункт закрывается **удалением строки** из таблицы и отметкой в `docs/status.md`
  с указанием ID;
- если пункт разблокирован, но не сделан — статус `todo`, а не `blocked`;
- не «закрывать» пункт формулировкой «данных нет»: недоступный источник — это
  `blocked` с указанием, чего именно не хватает.

Обновлено: 2026-11-29: LLM policy/confirmation flow, все согласия/риски §25 и
публичные share-ссылки удалены по решению владельца. Главная стала рабочей
сводкой, каталог инструментов разделён на основной и служебный, добавлен пресет
LLM «умная + простая»; ранее — Метрика и Вебмастер подключены, pgvector 0.8.6
установлен, T1-бэклог и T3-02 реализованы, Wordstat-браузер, Search API v2,
F6/DR, патч v3.8.1, UX-пасс и ренейминг.

Сводка «сделано/не сделано» по всем фазам — `docs/status.md`; здесь остаются только
пункты, которые ещё требуют решения владельца или внешнего доступа.

---

## 0. Действия владельца

- Подтверждения, согласия/риски §25 и сбор политик передачи данных LLM удалены по
  решению владельца. Запросы LLM по-прежнему отправляются выбранному провайдеру.
- Для внешних источников нужны действующие ключи/сессии; Wordstat использует
  browser-lane и cookies-файл вне репозитория.

## 1. Блокеры внешних доступов

| ID | Что нужно | Влияние | Кто/что разблокирует |
| --- | --- | --- | --- |
| EXT-01 | Yandex Cloud | **частично снят**: Search API v2 работает с AI Studio-ключом (`YANDEX_SEARCH_API_KEY`), `serp_collect`/`serp_position_check` в cloud-режиме больше не «source_unavailable»; **cloud Wordstat API не используется по решению владельца** — частоты собирает `wordstat_collect` в browser-lane с куками (файл вне репозитория, `WORDSTAT_COOKIES_PATH`). Открытым остаётся только cloud Wordstat как альтернатива | владелец: при желании выдать `YANDEX_CLOUD_WORDSTAT_API_KEY` + folder_id |
| EXT-02 | OAuth GSC / Яндекс.Вебмастер / Метрика | **Метрика и Вебмастер подключены (2026-11-30)**: счётчик Метрики `qegg.ru` 95208675; Вебмастер `user_id=167128403`, хост `https:qegg.ru:443`, индексация/ссылки читаются вживую. GSC OAuth отсутствует. `/search-queries/popular` и `/search-queries/all/history` отвечают 200, но обработчик `webmaster_queries` их не использует; `/regions/` → 404 | владелец: GSC OAuth; разработка: подключить query-эндпоинты к `integration_sync` |
| EXT-03 | `GOOGLE_PSI_API_KEY` | `integrations.psi` честно отказывает, perf-данные CrUX/PSI не собираются | владелец: ключ |
| EXT-04 | Аккаунт Яндекс.Директа + OAuth сервисного аккаунта | F-T3-01 (прогноз бюджета / подбор слов) не начат | владелец: «сильно позже», тогда spike |
| EXT-05 | Провайдер эмбеддингов + pgvector | **закрыт**: скачанный `vector 0.8.6-pg18` установлен в `C:\Program Files\PostgreSQL\18`, `CREATE EXTENSION vector` выполнен; миграция 0106 создаёт `embedding_vectors` + HNSW; локальный провайдер работает без ключа, OpenAI-совместимый — по желанию | — |
| EXT-06 | `playwright-core` в окружении | **снят для Wordstat и render**: пакет установлен в `apps/worker`, `wordstat_collect` работает в browser-lane (динамический import, куки вне репозитория), `renderJs` проверен E2E в `crawl`. SERP `method=browser` **не реализован** (`packages/serp/src/serp.ts:514–528`), живой прогон нейро не подтверждён | разработка: GAP-02; владелец — прогон neuro при необходимости |
| EXT-07 | Пример выгрузки TopVisor (CSV/XLSX) | **частично закрыт**: пример получен; загрузка через `POST /api/import-files`, хендлер `topvisor_import` с `dryRun` и `saveTopvisorPositions` работают. Принимаются только CSV/TSV/TXT; XLSX, `mapping`, CP1251, `import_errors`, частоты/конкуренты не реализованы | разработка: довести F-T1-01 до карточки §15 |
| EXT-08 | Стабильность crt.sh | `mirrors_subdomains` может вернуть `source_unavailable` (502/таймаут) — это не ошибка кода, но e2e нестабилен | внешний сервис; при необходимости — Cert Spotter как второй источник |
| EXT-09 | Баланс LLM-провайдера plusvibe (`https://plusvibeapi.ru/v1`) | Проверен: `POST /v1/chat/completions` для `deepseek-v4-flash-0731:free` → **HTTP 200** (usage: prompt 89, completion 50, total 139; ответ пуст, модель выдала 50 reasoning tokens, `text_len=0`) | Живые прогоны `content_generate`, `meta_tag_edit`, `topics_generate`, `project_chat`, интерпретация — не запущены |

---

## 1a. Блокеры реализации (найдены аудитом 2026-11-30)

| ID | Пункт | Состояние | Что нужно |
| --- | --- | --- | --- |
| GAP-01 | `webmaster_queries` (F-T1-07) и `region_binding` (F-T1-17) | `todo` — карточки есть в реестре и UI, но `integration_sync` не обрабатывает `target=queries` / `webmaster_region`; джоба падает `validation` (`packages/tools/src/t1.ts:220,479`; `apps/worker/src/handlers/integrations.ts:210–216`) | подключить `/search-queries/popular` и `/search-queries/all/history` к `integration_sync`; для региона — рабочий endpoint вместо `/regions/` (404) или честный отказ в UI |
| GAP-02 | SERP `method=browser` и Google | `todo` — `createBrowserSerpProvider()` возвращает `engine_unavailable` (`packages/serp/src/serp.ts:514–528`), в проде выключен; без этого не закрываются §2.14 / F5b | реализовать browser-провайдер в browser-lane (+ капча-флоу, pacing), включить capability-флаг; затем живой прогон |
| GAP-03 | Яндекс.Директ F-T3-01 | `blocked` (EXT-04) — нет `DirectProvider`, нет `wordstat_results(source=direct)` | аккаунт рекламодателя + spike (см. §15, EXT-04) |

---

## 2. Функциональный бэклог T3

| ID | Пункт | Состояние | Что нужно для старта |
| --- | --- | --- | --- |
| T3-01 | Яндекс Директ: прогноз бюджета / подбор слов (`DirectProvider`, `wordstat_results(source=direct)`) | `blocked` (EXT-04) | аккаунт + spike (сервисы/методы, квоты units) |
| T3-02 | Семантические эмбеддинги (`EmbeddingProvider`, `embedding_vectors`, similarity, кластеры) | **готово**: pgvector 0.8.6, хендлер `embedding_build`, гибрид BM25+cosine в чате | — |
| T3-05 | «Прочее»: PDF-отчёты (print CSS), Web Push/email, ПФ-аудит Метрики, рекламные блоки Директа в SERP, LanguageTool, эмодзи/QR/синтаксис | `todo` — не начато (автоимпорт TopVisor закрыт: EXT-07) | по ТЗ каждое — **отдельная карточка** перед реализацией; приоритет выбирает владелец |

---

## 3. Долги по требованиям ТЗ

| ID | Пункт | Состояние | Что нужно |
| --- | --- | --- | --- |
| LLM-01 | Факты приватности провайдера LLM | **закрыто удалением функции**: сбор фактов, режимы политики и подтверждения модели удалены; запросы отправляются выбранному провайдеру | — |

---

## 4. UI и Admin UI

| ID | Пункт | Состояние |
| --- | --- | --- |
| UI-01 | Веб-приложение — каркас: `/`, `/login`, `/setup`, `/tools`, `/projects`, `/runs`, `/settings`, `/notifications` | готово; главная — attention dashboard, инструменты разделены на основной/служебный каталог, share/согласия удалены |
| UI-05 | Admin UI (§25) целиком: Integrations/Keys, browser_sessions, LLM-каталог/usage, users, credits, SERP/нейро-настройки, TopVisor mappings, crawler defaults, scoring/rules, reports/branding, notifications prefs, system/health (очередь/DLQ/heartbeat/диск/бэкапы/бюджет/audit-log) | готово (§46, §49, §50): каркас с табами, Обзор/health, Пользователи, Кредиты, Интеграции (маскированные), Очередь/DLQ, Журнал, LLM-каталог без policy/confirmation и с пресетом «умная + простая», Настройки (честный статус по проектам/env/таблицам); first-run = `/setup`; согласия и guest share удалены |
| UI-02 | Карточки инструментов без обработчика | **закрыто**: 21 из 23 T1-карточек имеют обработчики; 2 оставшиеся честно сообщают `unavailable` по внешнему API. Загрузка файлов импорта — `POST /api/import-files`, пути в джобу не передаются |

---

## 5. Фазы: что закрыто и что осталось

| ID | Фаза | Состояние |
| --- | --- | --- |
| PH-01 | F4 — навыки и LLM | **закрыто**: триаж 24 навыков (§43), prompt-injection + evidence (§44), eval + drift (§45), каталог и выбор модели per-task (§46), волна 2 (§47–§48, §51). LLM policy/confirmation flow удалён; Wordstat теперь собирается браузером (`wordstat_collect`) — вместо честного «данных нет» при пустом кэше. Остаются внешние: EXT-03/EXT-09 |
| PH-02 | F6 — прод и SaaS | **закрыт**: REST API v1 + ключи (hash/scopes/disabled/rate), RLS (0104), 10 000×3 (~58 rps), DR drill. Guest share удалён из продукта без destructive migration. Search API v2 smoke ok с AI Studio-ключом. Оговорки: rate-limit in-memory на процесс; GSC/OAuth — EXT-02; качество LLM — EXT-09 |
| PH-03 | DR drill | **закрыто**: Restic 0.18.0, init/check/restore на тестовых данных, hash match, restore <1с (production-data drill отдельно) |
| PH-04 | Docs final | **закрыто 2026-11-25**: `docs/status.md` (единый статус), `docs/users.md`/`operations.md`/`architecture.md`/`open-questions.md` актуализированы под Wordstat-браузер, UX-пасс, F6 и патч v3.8.1 |

---

## 6. Ограничения локального стенда (не баги)

- PostgreSQL 18 — нативный (`postgresql-x64-18`, роль `seo`/`seo`, БД `seo_service`).
- Канал доступа — только локальная сеть; внешние вебхуки (Uptime Kuma, restic-отчёты) не подключены.
- `--method auto` без ключей падает `validation` на `pipeline_orchestrator` (`no_method_available`): для SERP явно передаётся `--method cloud`.
- Кириллица в `.ps1` под PowerShell 5.1 требует UTF-8 **с BOM**, иначе аргументы приходят mojibake и попадают в БД.
- `curl.exe` в этом окружении портит URL при кириллице в аргументах — HTTP-проверки писать временным `.ts` и запускать через `pnpm --filter @seo/worker exec tsx`.
