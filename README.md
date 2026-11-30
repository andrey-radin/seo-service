# seo-service

Платформа SEO / GEO / AEO для команды «SEO-center». Источники истины: `docs/status.md` (что сделано) и `docs/architecture.md` (границы и контракты).

Монорепозиторий: `apps/web` (Next.js, UI ru, REST `/api/v1`, SSE), `apps/worker` (очередь, джобы,
планировщик), `packages/*` (db, core, shared, crawler, integrations, serp, neuro, llm, importers,
reports, skills, tools), `infra/` (нативные процессы владельца).

**Текущий статус (2026-11-30):** что реализовано по всем фазам F0–F6, а что не начато —
в `docs/status.md`; заблокированное и отложенное с ID — в `docs/open-questions.md`.

## Быстрый старт (dev)

```bash
pnpm install
cp .env.example .env          # заполнить DATABASE_URL, BETTER_AUTH_SECRET, SETUP_CODE, LLM_*
pnpm db:migrate               # единый runner: advisory-lock, бэкап, транзакция; MIGRATION_DATABASE_URL — владелец схемы
pnpm web:dev                  # http://localhost:3000
pnpm worker:dev               # service-lane
```

Проверки: `pnpm gates` (typecheck, lint, test, gitleaks, license, import-graph, rules-manifest).
Требуется PostgreSQL 18 нативно; Redis не используется (см. §28 ТЗ).
Клиентские утилиты PostgreSQL на Windows ищутся автоматически (или задайте `PG_BIN`/`PG_MAJOR`).

## Что уже работает (F3)

Сквозной аудит на живом сайте: `quick_audit` → `crawl` → `sitemap_audit` → `report_render`.

- Реальный обход (`@seo/crawler`): SSRF на каждом hop, DNS-pinning, `robots.txt`,
  scope/дедуп/глубина, cp1251/koi8-r, TTFB.
- Факты и 14 правил §17.22 — в `@seo/core`; результаты в `crawl_pages`, `crawl_links`,
  `findings`, `scores` (SEO-скор по конфигу из БД).
- Отчёты: два CSV + Markdown в `REPORTS_DIR/<run_id>/`; sitemap-сверка — в `manifest.sitemap`.
- Evidence (§7.2): страница сохраняется в CAS `data/evidence/xx/<sha>.json.gz`
  (html + redacted headers + redirect-цепочка, `evidence_objects` с refcount),
  `reports.evidence_complete` считают триггеры §5.8; уборка по retention —
  `evidence_gc` (`manifest.evidenceGc`).
- `ai_bot_access` (F-T1-16): robots-политика для AI-ботов по справочнику `ai_bots`,
  валидация `llms.txt` и покрытие по краулу — в `manifest.aiBotAccess`.
- `site_structure` (F-T1-11): древо сайта по папкам/страницам — в `manifest.siteStructure`.
- `seo_tags` (F-T1-10): Title/Description/H1 списка URL, ширины сниппета, дубли и
  findings по правилам — `manifest.seoTags`; TDH по шаблону без LLM.
- `tech_checks` (F-T1-12): статус, TTFB, redirect-цепочка, TLS и security-заголовки
  по списку URL — `manifest.techChecks` (unit-джоба `checks`).
- `text_analyzer` (F-T1-08): метрики §17.11, облако лемм и сравнение с корпусом
  краула — `manifest.textAnalysis` (unit-джоба `text_analysis`).
- `zone_relevance` (F-T1-09): распределение запросов по зонам (Title/Description/H1/H2/текст)
  и признаки переоптимизации — `manifest.zoneRelevance`.
- `lemma_group` (F-T1-06): дедуп, минус-слова и кластеризация фраз по маскам лемм без
  SERP — `manifest.lemmaGroup`; `saveAsSet` пишет `keyword_sets`/`keywords`.
- `list_ops` (F-T1-03): дедуп/пересечение/разность/сравнение/нормализация списков
  строк и URL (PSL, лемма-ключ) — `manifest.listOps` + файл результата.
- `generators` (F-T1-15): robots.txt, sitemap.xml, JSON-LD, UTM-ссылка и превью
  сниппета по `params` — локально и детерминированно, `manifest.generators`.

Проверка среза (worker должен быть запущен):

```bash
pnpm --filter @seo/worker exec tsx scripts/e2e-quick-audit.ts \
  --url https://www.postgresql.org/ --limit 100 \
  --user <admin-uuid> --workspace <workspace-uuid>

pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts \
  --tool ai_bot_access --url https://www.postgresql.org/ \
  --user <admin-uuid> --workspace <workspace-uuid>

pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts \
  --tool site_structure --url https://www.postgresql.org/ --limit 40 \
  --user <admin-uuid> --workspace <workspace-uuid>

pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts \
  --tool tech_checks --urls https://www.postgresql.org/,https://www.postgresql.org/about/ \
  --user <admin-uuid> --workspace <workspace-uuid>

pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts \
  --tool lemma_group --phrases "пластиковые окна,монтаж пластиковых окон" \
  --project <project-uuid> \
  --user <admin-uuid> --workspace <workspace-uuid>

pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts \
  --tool generators --gen robots --domain site.ru \
  --allow "/" --disallow "/admin/" --sitemaps "https://site.ru/sitemap.xml" \
  --user <admin-uuid> --workspace <workspace-uuid>

pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts \
  --tool list_ops --op compare --left "a,b,c" --right "b,c,d" \
  --user <admin-uuid> --workspace <workspace-uuid>

pnpm --filter @seo/worker exec tsx scripts/e2e-evidence-gc.ts \
  --user <admin-uuid> --workspace <workspace-uuid> --dry true
```

`renderJs: true` уходит в browser-lane и работает в `crawl`/`site_structure`: Playwright + Chrome отрисовывают страницу, результат проходит через общие правила/evidence. В `text_analyzer`, `tech_checks`, `seo_tags`, `zone_relevance` опция пока отклоняется хендлерами (см. `docs/status.md`).
Подробности: `docs/operations.md §10`, `docs/architecture.md §10`.

После F3 поверх этого ядра закрыты F4 (навыки/LLM/TO DO), F5/F5b (GEO/AEO, нейро,
SERP (только cloud; browser-провайдер не реализован), 32 инструмента T2), F6 (REST v1, RLS, нагрузка, DR). Гостевые публичные ссылки
на отчёты удалены из продукта; исторические таблицы сохранены без деструктивной
миграции. Добавлены браузерный сбор частот Wordstat (`wordstat_collect`, куки вне
репозитория), патч v3.8.1 (GEO/AEO Advanced, cross-project SERP cache,
`parser_canary`, LLM citation quality), TopVisor CSV-импорт, инструменты
PSI/Speller/ai_bot_logs, pgvector 0.8.6 с гибридным retrieval и весь T1-бэклог.
Полный список — `docs/status.md`.

LLM (§9.5): адаптер A работает с любым [OI]-совместимым API — задайте `LLM_BASE_URL`,
`LLM_MODEL`, `LLM_API_KEY` (например, plusvibe `https://plusvibeapi.ru/v1`).
Без `LLM_BASE_URL` используется OpenCode Go (`OPENCODE_GO_BASE_URL`, localhost).
Администратор может назначить разные модели по задачам и применить пресет
«умная + простая» для сложных и рутинных задач. Сбор политик передачи данных,
подтверждения и согласия §25 удалены. Проверка провайдера: `pnpm --filter @seo/llm smoke`.

## Веб-интерфейс

- `/` — рабочая сводка: число проектов, открытые исправления, сбои, следующий шаг и
  последний запуск по каждому проекту. Это не второй каталог проектов.
- `/tools` — каталог одиночных операций: 23 основные карточки по семантике,
  аудиту, контенту и генераторам; 17 специализированных/служебных свёрнуты.
  Сценариев, импорта, экспорта и удаления проекта здесь нет. Все 61 обработчик
  остаются доступны через API или контекстные разделы проекта.
- `/scenarios` — «SEO-работы»: 9 готовых многошаговых цепочек. Карточки сценариев
  не дублируются в каталоге инструментов.
- `/projects` — каталог проектов. `/projects/<id>` — главный рабочий экран с
  быстрыми действиями, KPI, SEO-оценкой, планом исправлений, семантикой и нейро-метриками.
  Общие вкладки: Обзор, План работ, Контент, Мониторинг, Результаты, Настройки.
- `/projects/<id>/results` — единые запуски и отчёты с поиском, фильтром по типу и
  статусу. Скачивание отчёта проверяет доступ к проекту и работает для worker runs.
- `/projects/<id>/settings` — параметры сайта, импорт данных, группы URL, события,
  интеграции, генераторы, экспорт zip и удаление с подтверждением домена.
- `/projects/<id>/actions` — «План SEO-работ»: единый список исправлений из
  аудита со статусом, исполнителем, сроком, причиной игнорирования и затронутыми URL.
- `/projects/<id>/content`, `/content/calendar`, `/recommendations`,
  `/monitoring`, `/forecast` — контент-операции, редакционный календарь,
  рекомендации, дифф аудитов, регулярные monitoring/neuro-расписания и SEO-прогноз
  с явными допущениями.
- `/projects/<id>/chat` — чат по проекту: вопрос ставит запуск `project_chat`,
  ответ читается из манифеста запуска (`GET /api/runs/<id>`). Только чтение.
- `/runs` — общая история прогонов; `/settings` — фактические значения окружения,
  интеграции и учётная запись. API-ключи REST v1 видны только администратору.
  Публичных share-ссылок и согласий §25 нет.
- REST API v1 — read-only `/api/v1/**` с Bearer-ключом (F6); контракт — `docs/api-v1.md`.
- Постановка идёт через `POST /api/runs` → та же `enqueueRun`, что у скриптов:
  смета, резерв кредитов и проверка доступа к проекту; приёмка согласий не требуется.
- Cookie better-auth: `Secure` и префикс `__Host-` включаются по протоколу
  `APP_URL`, а не по `NODE_ENV` — иначе вход в `next start` по HTTP в локальной
  сети невозможен (браузер отбрасывает такие куки).

## Документы

- `docs/status.md` — **статус проекта**: что сделано по всем фазам, явный список нереализованного, актуальные блокеры.
- `docs/operations.md` — деплой, бэкапы, DR, сессии, капча, инциденты, краулер/отчёты (§10).
- `docs/users.md` — инструкция для коллег.
- `docs/api-v1.md` — REST API v1: ключи, scopes, лимиты, эндпоинты и ошибки (F6).
- `docs/open-questions.md` — отложенное, заблокированное и нерешённое (ID для ссылок из коммитов).
- `docs/architecture.md` — границы процессов, очередь, evidence, срез F3 (§10).
- `THIRD_PARTY_NOTICES.md` — донорский код и лицензии.
