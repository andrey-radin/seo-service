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

Обновлено: 2026-11-21 (после F-T3-04).

---

## 1. Блокеры внешних доступов

| ID | Что нужно | Влияние | Кто/что разблокирует |
| --- | --- | --- | --- |
| EXT-01 | Аккаунт Yandex Cloud: `folder_id`, сервисный аккаунт, IAM-токен (Search API v2 + Wordstat) | `serp_collect`/`serp_position_check` в режиме `cloud` дают `source_unavailable`; `wordstat_collect` не собирает частоты; e2e SERP — только на фикстурах | владелец: аккаунт + ключ |
| EXT-02 | OAuth GSC / Яндекс.Вебмастер (client id/secret + refresh token) | `traffic_daily`/`webmaster_daily` пусты; `index_check` через GSC недоступен (работает только `serp_site`) | владелец: доступ к аккаунтам |
| EXT-03 | `GOOGLE_PSI_API_KEY` | `integrations.psi` честно отказывает, perf-данные CrUX/PSI не собираются | владелец: ключ |
| EXT-04 | Аккаунт Яндекс.Директа + OAuth сервисного аккаунта | F-T3-01 (прогноз бюджета / подбор слов) не начат | владелец: «сильно позже», тогда spike |
| EXT-05 | Провайдер эмбеддингов + решение по pgvector | F-T3-02 не начат: plusvibe `/embeddings` → **403**; pgvector в нативном PostgreSQL 18 отсутствует, сборка требует MSVC Build Tools (нет `vswhere`/`cl`/`nmake`, нет winget/choco/scoop) | владелец: выбрать Jina/HF/Cloudflare; альтернатива pgvector — `float4[]`/`jsonb` + косинус в SQL |
| EXT-06 | `playwright-core` в окружении | browser-lane: `neuro_check`, SERP `method=browser`, `renderJs` дают `unavailable`; живые нейро-прогоны невозможны | установка пакета + браузерных бинарей |
| EXT-07 | Пример выгрузки TopVisor (CSV/XLSX) | маппер универсальный, пресеты колонок не проверены на реальном файле | владелец: прислать выгрузку |
| EXT-08 | Стабильность crt.sh | `mirrors_subdomains` может вернуть `source_unavailable` (502/таймаут) — это не ошибка кода, но e2e нестабилен | внешний сервис; при необходимости — Cert Spotter как второй источник |

---

## 2. Функциональный бэклог T3

| ID | Пункт | Состояние | Что нужно для старта |
| --- | --- | --- | --- |
| T3-01 | Яндекс Директ: прогноз бюджета / подбор слов (`DirectProvider`, `wordstat_results(source=direct)`) | `blocked` (EXT-04) | аккаунт + spike (сервисы/методы, квоты units) |
| T3-02 | Семантические эмбеддинги (`EmbeddingProvider`, `embedding_vectors`, similarity, кластеры) | `blocked` (EXT-05) | провайдер + способ хранения векторов |
| T3-05 | «Прочее»: PDF-отчёты (print CSS), Web Push/email, автоимпорт TopVisor, ПФ-аудит Метрики, рекламные блоки Директа в SERP, LanguageTool, эмодзи/QR/синтаксис | `todo` — не начато | по ТЗ каждое — **отдельная карточка** перед реализацией; приоритет выбирает владелец |

---

## 3. Долги по требованиям ТЗ

| ID | Пункт | Почему важно | Что сделать |
| --- | --- | --- | --- |
| QA-01 | Acceptances неполны: в БД только `neuro_engine_tos`; `recordAcceptance` не вызывается ни из UI, ни из API | §25: без письменного согласия LLM-данные уходить не должны | добавить UI/API принятия рисков (serp_tos, home_ip, wordstat_tos, llm_data_policy, go_tos, neuro_shared_account, browser profile) |
| QA-02 | `enqueueUnit` **не** проверяет acceptances (только `enqueueRun`) | §25 требует единую точку контроля в обоих; unit-шаги пайплайна (`llm_interpret`, `serp_collect`, `wordstat_collect`) обходят проверку | прокинуть `assertAcceptances` в `enqueueUnit` + тест; F6 — DB-trigger как defense-in-depth |
| QA-03 | `content_generate` и `project_chat` не требуют `llm_data_policy`/`go_tos` | контент и чат отправляют данные проекта в LLM без согласия | добавить в `requiredAcceptances` для kind-ов с LLM |
| QA-04 | Golden-отчёты docx/xlsx — структурные (ZIP/OOXML + детерминизм), не побайтовые эталоны | DoD: «golden отчётов docx/xlsx» | решить, достаточно ли структурных проверок; если нет — эталонные файлы + сравнение |

---

## 4. UI и Admin UI

| ID | Пункт | Состояние |
| --- | --- | --- |
| UI-01 | Веб-приложение — каркас: `/`, `/login`, `/setup`, `/tools` (список), `/runs` (список), `/settings`, `/notifications` | `todo` |
| UI-02 | Нет форм запуска инструментов и сценариев (сейчас запуск только скриптами `e2e-tool-run.ts`) | `todo` |
| UI-03 | Нет страницы проекта: семантика, TO DO, находки, отчёты, история прогонов, конкуренты, нейро-метрики | `todo` |
| UI-04 | Нет UI чата по проекту (`project_chat` есть только как инструмент/API) | `todo` |
| UI-05 | Admin UI (§25) целиком: Integrations/Keys, browser_sessions, LLM-каталог/политика/usage, users, credits, SERP/нейро-настройки, TopVisor mappings, crawler defaults, scoring/rules, reports/branding, notifications prefs, system/health (очередь/DLQ/heartbeat/диск/бэкапы/бюджет/audit-log), acceptances | `todo` |

---

## 5. Фазы, которые ещё не начинались

| ID | Фаза | Содержимое |
| --- | --- | --- |
| PH-01 | F4 — навыки и LLM | `packages/skills` — заглушка (`PACKAGE`), нет триажа 24 навыков, волны 1, eval-harness, защиты от prompt-injection, drift-детекции, UI per-task политики |
| PH-02 | F6 — прод и SaaS | REST API v1 + ключи (hash/scopes/disabled/rate), guest share (пароль/срок/отзыв/аудит), RLS, нагрузка 10k×3 + SLO |
| PH-03 | DR drill | `infra/restic/backup.sh` и `restore.sh` есть, восстановление ≤1 ч по DoD **не проверялось** |
| PH-04 | Docs final | `docs/users.md` — минимальный; разделы UI/Admin UI появятся вместе с UI-01…UI-05 |

---

## 6. Ограничения локального стенда (не баги)

- Docker не используется; PostgreSQL 18 — нативный (`postgresql-x64-18`, роль `seo`/`seo`, БД `seo_service`).
- Канал доступа — только локальная сеть; внешние вебхуки (Uptime Kuma, restic-отчёты) не подключены.
- `--method auto` без ключей падает `validation` на `pipeline_orchestrator` (`no_method_available`): для SERP явно передаётся `--method cloud`.
- Кириллица в `.ps1` под PowerShell 5.1 требует UTF-8 **с BOM**, иначе аргументы приходят mojibake и попадают в БД.
- `curl.exe` в этом окружении портит URL при кириллице в аргументах — HTTP-проверки писать временным `.ts` и запускать через `pnpm --filter @seo/worker exec tsx`.
