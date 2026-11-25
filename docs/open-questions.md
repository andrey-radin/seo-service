# Открытые вопросы и нерешённые задачи

Файл-накопитель: всё, что **сознательно отложено**, заблокировано снаружи или
требует решения владельца. Каждый пункт имеет ID — на него можно ссылаться в
коммитах и в `docs/phase-f0-f2-report.md`.

Правила ведения:

- пункт закрывается **удалением строки** из таблицы и записью в отчёт
  (`docs/phase-f0-f2-report.md`) с указанием ID;
- если пункт разблокирован, но не сделан — статус `todo`, а не `blocked`;
- не «закрывать» пункт формулировкой «данных нет»: недоступный источник — это
  `blocked` с указанием, чего именно не хватает.

Обновлено: 2026-11-25 (вечер): Метрика и Вебмастер подключены, pgvector 0.8.6
установлен, T1-бэклог и T3-02 реализованы, приватность принята владельцем;
ранее — Wordstat-браузер, Search API v2, F6/DR, патч v3.8.1, UX-пасс и ренейминг).

Сводка «сделано/не сделано» по всем фазам — `docs/status.md`; здесь остаются только
пункты, которые ещё требуют решения владельца или внешнего доступа.

---

## 0. Действия владельца

- **Принять согласия в `/settings`**: `llm_data_policy` и `go_tos` — без них
  LLM-инструменты (`seo_article`, `geo_materials`, `project_chat`,
  `llm_interpret`) отказываются запускаться по §25. Также по мере надобности:
  `serp_tos`+`home_ip` (SERP браузером), `wordstat_tos` (Wordstat агентом),
  `neuro_engine_tos` (+ `neuro_shared_account` для workspace-сессии).
- **Приватность LLM (LLM-01) закрыта владельцем**: «всё принято, всё устраивает»;
  на стенде остаётся `relaxed` + точечный `allowTrainsOnData` — это осознанный выбор.

## 1. Блокеры внешних доступов

| ID | Что нужно | Влияние | Кто/что разблокирует |
| --- | --- | --- | --- |
| EXT-01 | Yandex Cloud | **частично снят**: Search API v2 работает с AI Studio-ключом (`YANDEX_SEARCH_API_KEY`), `serp_collect`/`serp_position_check` в cloud-режиме больше не «source_unavailable»; **cloud Wordstat API не используется по решению владельца** — частоты собирает `wordstat_collect` в browser-lane с куками (файл вне репозитория, `WORDSTAT_COOKIES_PATH`). Открытым остаётся только cloud Wordstat как альтернатива | владелец: при желании выдать `YANDEX_CLOUD_WORDSTAT_API_KEY` + folder_id |
| EXT-02 | OAuth GSC / Яндекс.Вебмастер / Метрика | **Метрика и Вебмастер подключены**: токен Метрики работает (счётчик `qegg.ru` 95208675, живой запрос вернул 24 дня), токен Вебмастера работает (`user_id` 161655272, host `lapka-online.ru`). GSC OAuth отсутствует; поисковые запросы/регион через Вебмастер для этого токена недоступны | владелец: GSC OAuth + scopes Вебмастера для `search-queries`/`region` |
| EXT-03 | `GOOGLE_PSI_API_KEY` | `integrations.psi` честно отказывает, perf-данные CrUX/PSI не собираются | владелец: ключ |
| EXT-04 | Аккаунт Яндекс.Директа + OAuth сервисного аккаунта | F-T3-01 (прогноз бюджета / подбор слов) не начат | владелец: «сильно позже», тогда spike |
| EXT-05 | Провайдер эмбеддингов + pgvector | **закрыт**: скачанный `vector 0.8.6-pg18` установлен в `C:\Program Files\PostgreSQL\18`, `CREATE EXTENSION vector` выполнен; миграция 0106 создаёт `embedding_vectors` + HNSW; локальный провайдер работает без ключа, OpenAI-совместимый — по желанию | — |
| EXT-06 | `playwright-core` в окружении | **снят для Wordstat**: пакет установлен в `apps/worker`, `wordstat_collect` работает в browser-lane (динамический import, куки из файла вне репозитория). Для `neuro_check` и SERP `method=browser` живой рантайм отдельно не проверялся; `renderJs` проверен E2E (example.com, rendered=true) | владелец: при необходимости — прогон neuro/SERP в браузере |
| EXT-07 | Пример выгрузки TopVisor (CSV/XLSX) | **закрыт**: пример получен; загрузка через `POST /api/import-files` (только `importFileId` в джобу), хендлер `topvisor_import` с `dryRun`, парсер и `saveTopvisorPositions` работают | — |
| EXT-08 | Стабильность crt.sh | `mirrors_subdomains` может вернуть `source_unavailable` (502/таймаут) — это не ошибка кода, но e2e нестабилен | внешний сервис; при необходимости — Cert Spotter как второй источник |
| EXT-09 | Баланс LLM-провайдера plusvibe (`https://plusvibeapi.ru/v1`) | Проверен: `POST /v1/chat/completions` для `deepseek-v4-flash-0731:free` → **HTTP 200** (usage: prompt 89, completion 50, total 139; ответ пуст, модель выдала 50 reasoning tokens, `text_len=0`) | Живые прогоны `content_generate`, `meta_tag_edit`, `topics_generate`, `project_chat`, интерпретация — не запущены |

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
| LLM-01 | Факты приватности провайдера LLM | **закрыт по решению владельца**: «по приватности всё принято, всё устраивает»; `relaxed` + opt-in для модели допустимы | — |

---

## 4. UI и Admin UI

| ID | Пункт | Состояние |
| --- | --- | --- |
| UI-01 | Веб-приложение — каркас: `/`, `/login`, `/setup`, `/tools` (+ карточки запуска), `/projects` (+ карточка проекта и чат), `/runs` (список), `/settings` (+ согласия §25), `/notifications` | готово |
| UI-05 | Admin UI (§25) целиком: Integrations/Keys, browser_sessions, LLM-каталог/политика/usage, users, credits, SERP/нейро-настройки, TopVisor mappings, crawler defaults, scoring/rules, reports/branding, notifications prefs, system/health (очередь/DLQ/heartbeat/диск/бэкапы/бюджет/audit-log) | готово (§46, §49, §50): каркас с табами, Обзор/health, Пользователи, Кредиты, Интеграции (маскированные), Очередь/DLQ, Журнал, LLM, Настройки (честный статус по проектам/env/таблицам); first-run = `/setup`, согласия = `/settings` — закрыто без нового кода |
| UI-02 | Карточки инструментов без обработчика | **закрыто**: 21 из 23 T1-карточек имеют обработчики; 2 оставшиеся честно сообщают `unavailable` по внешнему API. Загрузка файлов импорта — `POST /api/import-files`, пути в джобу не передаются |

---

## 5. Фазы: что закрыто и что осталось

| ID | Фаза | Состояние |
| --- | --- | --- |
| PH-01 | F4 — навыки и LLM | **закрыто**: триаж 24 навыков (§43), prompt-injection + evidence (§44), eval + drift (§45), каталог/политика per-task + резолвер (§46), волна 2 (§47–§48, §51). Wordstat теперь собирается браузером (`wordstat_collect`) — вместо честного «данных нет» при пустом кэше. Остаются внешние: LLM-01, EXT-03/EXT-09 |
| PH-02 | F6 — прод и SaaS | **закрыто**: REST API v1 + ключи (hash/scopes/disabled/rate), guest share, RLS (0104), 10 000×3 (~58 rps), DR drill. Search API v2 smoke ok с AI Studio-ключом. Оговорки: rate-limit in-memory на процесс; GSC/OAuth и Метрика — EXT-02; качество LLM — EXT-09 |
| PH-03 | DR drill | **закрыто**: Restic 0.18.0, init/check/restore на тестовых данных, hash match, restore <1с (production-data drill отдельно) |
| PH-04 | Docs final | **закрыто 2026-11-25**: `docs/status.md` (единый статус), `docs/users.md`/`operations.md`/`architecture.md`/`open-questions.md` актуализированы под Wordstat-браузер, UX-пасс, F6 и патч v3.8.1; хроника — `docs/phase-f0-f2-report.md` |

---

## 6. Ограничения локального стенда (не баги)

- PostgreSQL 18 — нативный (`postgresql-x64-18`, роль `seo`/`seo`, БД `seo_service`).
- Канал доступа — только локальная сеть; внешние вебхуки (Uptime Kuma, restic-отчёты) не подключены.
- `--method auto` без ключей падает `validation` на `pipeline_orchestrator` (`no_method_available`): для SERP явно передаётся `--method cloud`.
- Кириллица в `.ps1` под PowerShell 5.1 требует UTF-8 **с BOM**, иначе аргументы приходят mojibake и попадают в БД.
- `curl.exe` в этом окружении портит URL при кириллице в аргументах — HTTP-проверки писать временным `.ts` и запускать через `pnpm --filter @seo/worker exec tsx`.
