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

Обновлено: 2026-11-22 (PH-01: волна 2 навыков закрыта — `seo-metatags`/`seo-topics` как LLM-рубрики, §51; живой прогон выявил и закрыл lane/согласия для новых kind-ов; LLM-баланс провайдера — EXT-09; ранее §43–§50).

---

## 0. Действия владельца

- **Принять согласия в `/settings`**: `llm_data_policy` и `go_tos` — без них
  LLM-инструменты (`seo_article`, `geo_materials`, `project_chat`,
  `llm_interpret`) отказываются запускаться по §25. Также по мере надобности:
  `serp_tos`+`home_ip` (SERP браузером), `wordstat_tos` (Wordstat агентом),
  `neuro_engine_tos` (+ `neuro_shared_account` для workspace-сессии).
- **Подтвердить факты приватности провайдера LLM (LLM-01)**: на стенде стоит
  `relaxed` + точечный `allowTrainsOnData` для `deepseek-v4.1-flash`, потому что
  провайдер не сообщает, обучается ли на данных. Если провайдер подтвердит
  «не обучается» — снять override, вернуть `strict` и внести факты в
  `/admin/llm` (это попадёт в `audit_log`).

## 1. Блокеры внешних доступов

| ID | Что нужно | Влияние | Кто/что разблокирует |
| --- | --- | --- | --- |
| EXT-01 | Аккаунт Yandex Cloud: `folder_id`, сервисный аккаунт, IAM-токен (Search API v2 + Wordstat) | `serp_collect`/`serp_position_check` в режиме `cloud` дают `source_unavailable`; `wordstat_collect` не собирает частоты; e2e SERP — только на фикстурах | владелец: аккаунт + ключ |
| EXT-02 | OAuth GSC / Яндекс.Вебмастер (client id/secret + refresh token) | `traffic_daily`/`webmaster_daily` пусты; `index_check` через GSC недоступен (работает только `serp_site`) | владелец: доступ к аккаунтам |
| EXT-03 | `GOOGLE_PSI_API_KEY` | `integrations.psi` честно отказывает, perf-данные CrUX/PSI не собираются | владелец: ключ |
| EXT-04 | Аккаунт Яндекс.Директа + OAuth сервисного аккаунта | F-T3-01 (прогноз бюджета / подбор слов) не начат | владелец: «сильно позже», тогда spike |
| EXT-05 | Провайдер эмбеддингов + решение по pgvector | F-T3-02 не начат: plusvibe `/embeddings` → **403**; pgvector в нативном PostgreSQL 18 отсутствует, сборка требует MSVC Build Tools (нет `vswhere`/`cl`/`nmake`, нет winget/choco/scoop) | владелец: выбрать Jina/HF/Cloudflare; альтернатива pgvector — `float4[]`/`jsonb` + косинус в SQL |
| EXT-06 | `playwright-core` в окружении | browser-lane: `neuro_check`, SERP `method=browser`, `renderJs` дают `unavailable`; живые нейро-прогоны невозможны | установка пакета + браузерных бинарей |
| EXT-07 | Пример выгрузки TopVisor (CSV/XLSX) | получен пример: `wolfrus_ru_Yandex_(Moscow)_(2026-11-01)_-_(2025-12-01).csv` (`C:\Users\Radin\Downloads\...`). Маппер универсальный, пресеты колонок не проверены на реальном файле. Импорт TopVisor пока не реализован (F-T1-01); нужна среда импорта + утверждённый маппинг | владелец: подтвердить/скорректировать маппинг, включить F-T1-01 |
| EXT-08 | Стабильность crt.sh | `mirrors_subdomains` может вернуть `source_unavailable` (502/таймаут) — это не ошибка кода, но e2e нестабилен | внешний сервис; при необходимости — Cert Spotter как второй источник |
| EXT-09 | Баланс LLM-провайдера plusvibe (`https://plusvibeapi.ru/v1`) | Проверен: `POST /v1/chat/completions` для `deepseek-v4-flash-0731:free` → **HTTP 200** (usage: prompt 89, completion 50, total 139; ответ пуст, модель выдала 50 reasoning tokens, `text_len=0`) | Живые прогоны `content_generate`, `meta_tag_edit`, `topics_generate`, `project_chat`, интерпретация — не запущены |

---

## 2. Функциональный бэклог T3

| ID | Пункт | Состояние | Что нужно для старта |
| --- | --- | --- | --- |
| T3-01 | Яндекс Директ: прогноз бюджета / подбор слов (`DirectProvider`, `wordstat_results(source=direct)`) | `blocked` (EXT-04) | аккаунт + spike (сервисы/методы, квоты units) |
| T3-02 | Семантические эмбеддинги (`EmbeddingProvider`, `embedding_vectors`, similarity, кластеры) | `blocked` (EXT-05) | провайдер + способ хранения векторов |
| T3-05 | «Прочее»: PDF-отчёты (print CSS), Web Push/email, автоимпорт TopVisor, ПФ-аудит Метрики, рекламные блоки Директа в SERP, LanguageTool, эмодзи/QR/синтаксис | `todo` — не начато | по ТЗ каждое — **отдельная карточка** перед реализацией; приоритет выбирает владелец |

---

## 3. Долги по требованиям ТЗ

| ID | Пункт | Состояние | Что нужно |
| --- | --- | --- | --- |
| LLM-01 | Факты приватности провайдера LLM (обучается ли на данных, срок хранения) неизвестны | `todo` — на стенде `relaxed` + opt-in для `deepseek-v4.1-flash` (см. §0) | владелец: подтвердить по договору/политике провайдера, внести в `/admin/llm`, вернуть `strict` |

---

## 4. UI и Admin UI

| ID | Пункт | Состояние |
| --- | --- | --- |
| UI-01 | Веб-приложение — каркас: `/`, `/login`, `/setup`, `/tools` (+ карточки запуска), `/projects` (+ карточка проекта и чат), `/runs` (список), `/settings` (+ согласия §25), `/notifications` | готово |
| UI-05 | Admin UI (§25) целиком: Integrations/Keys, browser_sessions, LLM-каталог/политика/usage, users, credits, SERP/нейро-настройки, TopVisor mappings, crawler defaults, scoring/rules, reports/branding, notifications prefs, system/health (очередь/DLQ/heartbeat/диск/бэкапы/бюджет/audit-log) | готово (§46, §49, §50): каркас с табами, Обзор/health, Пользователи, Кредиты, Интеграции (маскированные), Очередь/DLQ, Журнал, LLM, Настройки (честный статус по проектам/env/таблицам); first-run = `/setup`, согласия = `/settings` — закрыто без нового кода |

---

## 5. Фазы, которые ещё не начинались

| ID | Фаза | Содержимое |
| --- | --- | --- |
| PH-01 | F4 — навыки и LLM | Триаж 24 навыков (§43), prompt-injection + evidence (§44), eval + drift (§45), каталог/политика LLM per-task + резолвер модели (§46), волна 2: категории `images`/`outlinks` экстра-аудита (§47), раздел «Конкуренты» `audit-konkurentov` (§48), навыки `seo-metatags` (`meta_tag_edit`, F-T3-05) и `seo-topics` (`topics_generate`, F-T3-03) как LLM-рубрики (§51) готовы. Осталось: внешние навыки (EXT-03/06); частотность Wordstat — при пустом кэше честное «данных нет» (EXT-01) |
| PH-02 | F6 — прод и SaaS | Милстоун 1+2 в main: REST API v1 + ключи (hash/scopes/disabled/rate); guest share (пароль/срок/отзыв/аудит) в `/api/shares` + `/share/<token>`. **RLS — внедрена (0104):** policies на `projects/runs/findings/scores/api_keys/share_links` по `workspace_id = current_setting('app.workspace_id')`; GUC выставляется в `createDb` (`APP_WORKSPACE_ID`) для web/worker. **Нагрузка/SLO:** 10 000 запросов `/api/v1/projects` ×3 (concurrency 3): 10 000/10 000 `200`, примерно 172 с, ~58 rps; ключи тестовые удалены. **Метрика:** токен валиден, `webmasterHosts`/`webmasterIndexing` ok; counter_id не выбран → `metrikaSummary` не проверена. **F5b:** Search API v2 smoke ok; фикстуры SERP/нейро вне скоупа. **EXT-09:** LLM на стенде не проверен. |
| PH-03 | DR drill | Установлен Restic 0.18.0 в `C:\Temp\opencode\restic.exe`; drill: init repo `C:\Temp\opencode\restic-repo` (пароль `C:\Temp/opencode/restic-password`), backup `C:\Temp/opencode/restic-test`, `restic check` (no errors), `restore latest --target C:\Temp/opencode/restic-restore` → hash match, restore <1s. Демонстрация на тестовых данных (production-data drill отдельно). |
| PH-04 | Docs final | `docs/users.md` — базовый справочник пользователя + раздел Admin UI; `docs/operations.md` — разделы `seo_metatags`/`seo_topics`; `docs/architecture.md` — рубрики волны 2. Сопровождение: EXT-09 в open-questions |

---

## 6. Ограничения локального стенда (не баги)

- Docker не используется; PostgreSQL 18 — нативный (`postgresql-x64-18`, роль `seo`/`seo`, БД `seo_service`).
- Канал доступа — только локальная сеть; внешние вебхуки (Uptime Kuma, restic-отчёты) не подключены.
- `--method auto` без ключей падает `validation` на `pipeline_orchestrator` (`no_method_available`): для SERP явно передаётся `--method cloud`.
- Кириллица в `.ps1` под PowerShell 5.1 требует UTF-8 **с BOM**, иначе аргументы приходят mojibake и попадают в БД.
- `curl.exe` в этом окружении портит URL при кириллице в аргументах — HTTP-проверки писать временным `.ts` и запускать через `pnpm --filter @seo/worker exec tsx`.
