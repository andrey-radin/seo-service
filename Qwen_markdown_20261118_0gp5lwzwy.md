# ТЗ: seo-service — платформа SEO | GEO | AEO для команды «SEO-center»
Версия 3.7.1 (финальная) · 2026-11-18 · Владелец: Андрей
Самодостаточный документ для передачи ИИ-агенту в разработку.

---

## 0. Инструкции агенту
- Работай по фазам F0→F6 (§26). Не переходи к следующей без критериев приёмки.
- Решения §2 менять только с явного согласия владельца.
- Спики (Appendix C) выполняй ДО зависимой реализации; результат — отчёт с go/no-go.
- Донорский код: клон → пин commit SHA → сверка пути с HEAD → копирование с attribution-заголовком
  и записью в THIRD_PARTY_NOTICES.md.
- Код — TypeScript strict. Тесты — Vitest. Миграции — drizzle-kit, единый runner при старте,
  авто-бэкап БД перед миграцией. Единственное исключение — лемматизация (§19), по согласованию.
- Секреты не коммитить. CI: typecheck, lint, test, gitleaks, license-check, import-graph.
- Отчёт по задаче: сделано, тесты, отклонения.
- Оценки — человеко-недели (40 ч), допущение соло + AI-ассист.
- Каждая функция реализуется по карточке §15 и общим контрактам §15.0. Не додумывать молча:
  неопределённое — в спайк или вопрос владельцу.
- Единая точка входа для запусков — репозиторный `enqueueRun()` (§14). Внутренний `enqueueUnit()`
  вызывается только оркестратором пайплайна.

## 1. Продукт и границы
Веб-сервис для команды 5–10 человек: каталог точечных инструментов + комплексные сценарии + проекты +
TO DO + отчёты. Ориентир по функциям — tools.pixelplus.ru, адаптированный под бесплатную инфраструктуру и РФ.
- Коллеги — только браузер, без установок. UI русский с первого дня.
- РФ: Яндекс Вебмастер, Метрика, Wordstat, GSC, PSI; отчёты .docx/.xlsx «SEO-center».
- Бюджет на API = 0. OpenCode Go ($10/мес) — LLM-ресурс. Yandex Cloud триал — Wordstat/Search API.
- Хостинг: ПК владельца, нативные процессы (§23).
- Сайты клиентов: Bitrix/Laravel, серверный рендер; JS-рендер опционально.
- Изоляция: свои проекты у каждого, admin видит все. workspace_id с дня 1, запас под SaaS.
- Позиции: основной источник — импорт выгрузок TopVisor. Собственный SERP-сбор — точечные задачи.
- Нейро-видимость: в скоупе. Метод — периодические проверки по промптам проекта на 6 движках
  (Яндекс Нейро, Google AI Overview, ChatGPT, Perplexity, DeepSeek, Qwen) через браузер-сессии +
  накопленная база ответов + метрики относительно своей базы.
- Уведомления — только в UI.
Границы (кратко, без повторов далее): платные data-API (DataForSEO/Bright Data/ссылочные индексы) не
используем; локальные модели не используем; realtime-мониторинг всего рынка нейроответов не обещаем;
внешние каналы уведомлений не используем; бэклинки/ПФ/трафик конкурентов, внешняя уникальность,
AI-детектор текста, image/video-gen — вне скоупа (нет бесплатных достоверных источников).

## 2. Зафиксированные решения
1. Новый монорепозиторий с нуля. seo-center — только донор доменных модулей (§22).
2. AutoSEO не форкается; берутся модули/паттерны/UI (MIT+NOTICE).
3. Краулер: Crawlee + доменная логика Krawlify + SSRF/вежливость AutoSEO.
4. Факты — детерминированные воркеры; LLM — интерпретация по рубрике, structured output, кэш, версии.
5. Очередь — Postgres FOR UPDATE SKIP LOCKED; worker отдельный процесс; без Redis.
6. Стек: Next.js 16, React 19, Tailwind v4, shadcn/ui, PG 17, Drizzle, Zod, pnpm, croner.
7. Auth: better-auth, credentials, scrypt/argon2, __Host- cookies, SameSite=Lax, CSRF по Origin;
   роли user/admin; регистрация закрыта.
8. Доступ fail-closed (owner_id + admin); RLS — F6.
9. LLM model-agnostic: каталог + UI-выбор + конфигурируемая политика; никакого хардкода семейств.
10. Нейро-видимость: своя накопленная база проверок; честные пометки; без симуляции.
11. Отчёты v1 — fact-only.
12. TS-only; исключение лемматизации по согласованию.
13. Продукт = инструменты + сценарии + проекты + TO DO + отчёты; инструмент = типизированная джоба.
14. SERP: чекбокс способа сбора per-engine/per-run — «Yandex Cloud (платно)» / «Мой браузер (бесплатно)» /
    «Авто». Google — только браузер. Метод в манифесте и отчёте.
15. Позиции: импорт TopVisor — основной источник; массовый собственный съём не делаем.
16. Планировщик croner, кредит- и бюджет-осведомлённый.
17. Кредиты: смета до запуска, резерв/списание/возврат, ledger.
18. Прокси: публичные бесплатные запрещены; авторизованные сессии через прокси — никогда;
    адаптивный pacing; опция «мобильный IP»; ProxyConfig-порт для приватных (будущее, по решению).
19. Уведомления только в UI: центр + SSE + дашборд «Требует действия» + таймауты пауз.
20. Конкуренты: ручной список + discovery из выдачи + discovery по реальным запросам Вебмастера/GSC +
    опционально из импорта TopVisor; кандидаты подтверждает человек.
21. Деплой нативный (§23). Контейнеризация — не в базе.
22. Близость текстов: база — лексическая детерминированная; эмбеддинги — опция T3 через облачный
    EmbeddingProvider (бесплатный тариф), без локальных моделей.
23. Яндекс Директ (прогноз бюджета / подбор слов) — опция T3, аккаунт рекламодателя появится позже.
24. Иерархия runs/jobs: runs — агрегат запуска и владелец резерва; jobs — единица исполнения (unit)
    с run_id NOT NULL; parent_run_id только у runs (для «Пересчитать»).

## 3. Монорепозиторий
apps/web/        Next.js: UI (ru), REST /api/v1, SSE /api/events, auth, admin
apps/worker/     Node: джобы, планировщик, пайплайны
packages/db/           Drizzle-схема, миграции, репозитории — единственное место проверки доступа
packages/core/         правила, скоры, алгоритмы §17, текстовые метрики, diff, TO DO-логика
packages/crawler/      Crawlee-обёртка + порты Krawlify
packages/integrations/ Вебмастер, Метрика, GSC, PSI, Wordstat(2), IndexNow, WHOIS, Wayback, crt.sh
packages/serp/         SerpProvider(cloud|browser), парсеры выдачи + фичи, фикстуры
packages/neuro/        NeuroProvider per-engine, сессии, парсеры ответов/источников, метрики базы
packages/llm/          LlmProvider, адаптеры, каталог, политика, кэш, бюджет; EmbeddingProvider (T3)
packages/importers/    TopVisor + универсальный CSV/XLSX/TSV маппер
packages/reports/      генераторы «SEO-center»
packages/skills/       SKILL.md → рубрики/правила/секции (git-managed)
packages/tools/        реестр функций + пайплайн-шаблоны
packages/shared/       Zod-контракты, security, PSL, charset, словари, лемматизатор
infra/                 ecosystem.browser.config.cjs (PM2 для browser-worker), Caddyfile,
                       install-win.ps1, install-linux.sh, restic-скрипты, task-scheduler/systemd юниты,
                       healthchecks
THIRD_PARTY_NOTICES.md

## 4. Архитектура и границы процессов
Нативные процессы на ПК владельца:
- Службы always-on: PostgreSQL, Caddy, web, service-worker (Windows: WinSW/NSSM; Linux: systemd system units).
- browser-worker: в интерактивной пользовательской сессии (Task Scheduler at-logon / systemd user unit),
  headed Chromium, профили wordstat/serp/neuro/render. ПК залогинен 24/7: lock допустим, logoff — нет.
  Autologon при загрузке — опция, только с письменным принятием риска.
- Профили браузера: wordstat(engine=NULL), serp(engine=NULL), neuro(engine=<chatgpt|perplexity|deepseek|qwen|
  yandex|google>), render(engine=NULL). Render-профиль — общий Chromium, но BrowserContext создаётся PER PROJECT
  (incognito, cookies/storage не персистятся, disk cache очищается при смене project_id).
- worker ↔ Postgres (jobs SKIP LOCKED) ↔ web (SSE через LISTEN/NOTIFY).
- Evidence store: CAS-файлы sha256 на диске + индекс в PG. Отчёты — файлы на диске + метаданные в PG.
- Границы: web без тяжёлых задач; worker без входящего HTTP извне; браузерные профили без доступа к БД;
  browser-сессии управляются worker-ом, наружу не публикуются.
- Пайплайны — оркестратор pipeline_orchestrator (job с kind='pipeline_orchestrator', run_id указывает на
  runs(kind='pipeline')), ставит unit-джобы с depends_on, резерв общий per-run, отмена каскадная.
  Fan-out внутри pipeline-шаблона запрещён (pipeline_steps — таблица метаданных шаблона, не job).
- jobs.lane = service|browser; worker фильтрует по своему lane. Любое использование Playwright — только
  browser-lane.

## 5. Модель данных
### 5.1 Пользователи и доступ
users, sessions/accounts (better-auth), workspaces(id,name)
projects(id, workspace_id, owner_id, domain, settings jsonb: region[], device_default, render_js,
  crawl_scope, crawl_limits, robots_policy, auth_crawl_ref, evidence_retention_days, neuro_enabled,
  serp_method_default per engine)
credentials(id, workspace_id, project_id?, scope workspace|project, provider, kind oauth|static,
  ciphertext, iv, tag, key_version, status valid|expired|revoked|unknown, last_checked_at, meta jsonb)
project_integrations(project_id, credential_id FK, webmaster_host_id, metrika_counter_id, gsc_property,
  wordstat_region, search_api_enabled, direct_account_id?, status ok|no_rights|broken, last_sync_at)
browser_sessions(id, purpose wordstat|serp|neuro|render, engine text NULL, project_id uuid NULL
  REFERENCES projects(id) ON DELETE CASCADE, profile_path, status active|expired|captcha|login_required|
  unknown, last_success_at, last_error, volume_encrypted bool, created_at,
  CHECK ((purpose = 'neuro' AND engine IS NOT NULL)
      OR (purpose IN ('wordstat','serp','render') AND engine IS NULL))).
  UNIQUE INDEX (purpose, coalesce(engine,''), coalesce(project_id,'00000000-0000-0000-0000-000000000000')).
audit_log(id, user_id, action, target, ip, created_at) — 1 год
acceptances(id, user_id, kind, version, accepted_at)
api_keys(id, workspace_id, hashed, scopes, disabled, rate_limit) — F6
### 5.2 Прогоны и джобы
runs(id, project_id?, kind audit|tool|pipeline|import|neuro, tool_id?, status queued|running|paused|done|
  partial|failed|cancelled, manifest jsonb, cost_usd, credits_reserved, credits_used, initiated_by,
  started_at, finished_at, parent_run_id? — ТОЛЬКО для «Пересчитать», degradations jsonb[]).
jobs(id, run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE, kind, payload jsonb, lane service|
  browser, method cloud|browser|auto, unit_index int NULL, depends_on uuid[] NULL, idempotency_key,
  status queued|running|paused|done|failed|dead|cancelled, cursor jsonb NULL, deferrals int,
  attempts, max_attempts, locked_by, locked_at, heartbeat_at, cancel_requested bool DEFAULT false,
  completeness numeric(3,2) NULL CHECK (completeness BETWEEN 0 AND 1), error_class text NULL
  REFERENCES error_classes(code) ON DELETE RESTRICT,
  last_error text, -- REDACTED-сообщение для UI/отчёта
  last_error_detail text). -- сырой detail только для админ-лога и DLQ-inspect, никогда не в отчёт
error_classes(code text PK, retryable bool NOT NULL, user_message_ru text NOT NULL, severity info|
  warning|critical NOT NULL, created_at). Seed append-only (полная таблица ниже).
jobs_archive(id, archived_at, ...копия jobs).
evidence_objects(sha256, kind, size, path, redacted, refcount, created_at, expires_at).
findings(id, run_id, rule_id, severity, url?, evidence_refs jsonb, data jsonb).
scores(id, run_id, kind seo|geo|aeo|a11y|perf|neuro|text|optimization, scope site|page|prompt_set,
  url?, value, breakdown jsonb, scoring_version).
llm_cache(key_sha256 PK, scope text NOT NULL CHECK (scope IN ('client','reference')),
  project_id uuid NULL REFERENCES projects(id) ON DELETE CASCADE, model, prompt_version, input_hash,
  output jsonb, cost, created_at,
  CONSTRAINT llm_cache_scope_chk CHECK (
    (scope='client' AND project_id IS NOT NULL) OR (scope='reference' AND project_id IS NULL))).
reports(id, run_id, template, format, path, evidence_complete bool NOT NULL DEFAULT false, created_at).
report_evidence_refs(report_id uuid REFERENCES reports(id) ON DELETE CASCADE, evidence_sha256 text NOT NULL,
  section text NOT NULL CHECK (section ~ '^[a-z][a-z0-9_]{0,63}$'), evidence_available bool NOT NULL DEFAULT true,
  PRIMARY KEY(report_id, evidence_sha256, section)).
pipelines(id, project_id, template_id, status), pipeline_steps(id, pipeline_id, tool_id, order,
  depends_on jsonb, input jsonb, output_ref, status).
skill_versions(skill_id, version, kind, content_hash).

**Seed error_classes (append-only, полный список):**

| code | retryable | severity | user_message_ru |
|---|---|---|---|
| validation | false | critical | Ошибка валидации входных данных |
| acceptance_required | false | critical | Требуется принятие рисков в настройках |
| credits_exhausted | false | warning | Недостаточно кредитов для выполнения задачи |
| provider_budget_exhausted | false | warning | Исчерпан бюджет провайдера |
| llm_budget_exceeded | false | warning | Превышен бюджет LLM |
| no_rights | false | critical | Нет прав доступа к ресурсу |
| token_expired | false | critical | Токен авторизации истёк |
| source_unavailable | true | warning | Источник данных временно недоступен |
| provider_error | true | warning | Ошибка провайдера |
| rate_limited | true | warning | Превышен лимит запросов |
| network_error | true | warning | Ошибка сети |
| timeout | true | warning | Превышено время ожидания |
| captcha_timeout | false | critical | Таймаут решения капчи |
| session_login_required | false | critical | Требуется авторизация в сессии |
| session_missing | false | critical | Сессия не настроена. Создайте её в настройках |
| engine_unavailable | true | warning | Движок временно недоступен |
| parse_error | false | critical | Ошибка парсинга ответа |
| cancelled | false | info | Задача отменена пользователем |
| dependency_failed | false | critical | Зависимая задача завершилась с ошибкой |
| chunk_insert_failed | false | critical | Ошибка вставки пачки задач |
| unknown | false | critical | Неизвестная ошибка |

### 5.3 Краул
crawl_pages(id, run_id, url, final_url, status, depth, rendered, evidence_ref, meta jsonb).
crawl_links(id, run_id, src, dst, anchor, rel, internal).
### 5.4 Семантика/позиции/конкуренты
keyword_sets(id, project_id, name, source manual|import|suggest|wordstat|webmaster|gsc|competitor).
keywords(id, set_id, phrase, lemma_key, region, engine, device_default).
keyword_targets(keyword_id, url, is_primary, url_group_id?).
url_groups(id, project_id, name, urls).
wordstat_results(id, keyword_id uuid NULL REFERENCES keywords(id) ON DELETE SET NULL,
  project_id uuid NULL, origin_project_ref uuid NULL, phrase, region,
  freq_type base|phrase|exact|source_unspecified, shows, source cloud|agent|topvisor|direct,
  collected_at, evidence_ref).
suggest_cache(query, engine, region, suggestions jsonb, fetched_at, project_id uuid NULL, origin_project_ref uuid NULL).
serp_cache(id, engine, query, region, device, method cloud|browser, fetched_at, evidence_ref,
  organic_results jsonb, serp_features jsonb, provider, project_id uuid NULL, origin_project_ref uuid NULL).
positions(id, keyword_id, date, region, device, engine, organic_position nullable, ranking_url,
  our_urls jsonb, serp_features jsonb, source topvisor|serp|manual, source_ref, status found|not_found|
  unavailable, depth_checked int NULL, is_canonical bool NOT NULL DEFAULT false).
  UNIQUE INDEX (keyword_id,date,region,device,engine) WHERE is_canonical.
competitor_positions(id, keyword_id, competitor_domain, date, region, device, engine, position,
  url, source topvisor|serp, source_ref).
import_files(id, project_id, kind topvisor|keywords|urls|generic, original_name, evidence_ref,
  encoding, delimiter, rows_total, rows_ok, rows_error, mapping_id, status, created_by, created_at).
import_mappings(id, project_id?, name, kind, mapping jsonb, presets jsonb, created_by, updated_at).
import_errors(id, import_file_id, row, field, reason, raw jsonb).
clusters(id, project_id, set_id, method soft|hard|lemma|mask, threshold, region, engine,
  status complete|partial, created_at), cluster_items(cluster_id, keyword_id, status clustered|unclustered).
query_metrics(keyword_id, region, intent, geo_dependence, localization, commerciality, competition,
  theme_words jsonb, checked_at).
competitor_candidates(id, project_id, domain, source manual|serp_discovery|real_queries|topvisor|seed_crawl,
  queries_seen, top3_count, top10_count, top50_count, weighted_visibility, sov, closeness, co_visibility,
  site_type, direct_competitor, first_seen, last_seen, status candidate|tracked|ignored, run_id).
project_competitors(id, project_id, domain, name, site_type, added_by, added_at, notes).
competitor_snapshots(id, project_id, date, region, device, data jsonb, tracked_set_hash text NULL).
  INDEX (project_id, tracked_set_hash).
### 5.5 Аналитика
traffic_daily(id, project_id, date, source metrika|gsc, channel, sessions, users, bounce_rate,
  avg_duration, depth, goals jsonb).
webmaster_daily(id, project_id, date, impressions, clicks, ctr, avg_position, indexed_pages, crawl_errors jsonb).
index_checks(id, project_id, url, source gsc_inspection|webmaster|serp_site, status indexed|not_indexed|unknown,
  checked_at, evidence_ref).
domain_facts(id, domain, iks, iks_checked_at, ssl, whois_created, first_indexed_hint, checked_at).
subdomains_cache(domain, subdomain, source, resolved, indexed, checked_at).
mirrors_cache(domain, variants jsonb, main_mirror, checked_at).
filter_checks(id, project_id, url?, signals jsonb, verdict, confidence, baseline jsonb, checked_at).
todo_tasks(id, project_id, task_key hash, source_kind, source_ref, rule_id?, scope site|url_group|page,
  scope_ref, title_ru, impact, effort, priority, affected jsonb, status open|in_progress|done|ignored|
  resolved_auto, assignee_id?, due_date?, first_seen_run, last_seen_run, resolved_run?, ignore_reason?).
project_events(id, project_id, date, title, kind).
project_snapshots(id, project_id, date, label, kind manual|scheduled|update, data jsonb, run_id?,
  created_by, created_at).
### 5.6 Нейро
neuro_prompt_sets(id, project_id, name, brand, domain, competitors jsonb, region, language).
neuro_prompts(id, set_id, text, intent_tag?, priority).
ai_checks(id, prompt_id, engine, region, device, checked_at, answer_ref, screenshot_ref,
  answer_text, sources jsonb[{url,domain,title,position}], brand_mentions jsonb, competitor_mentions jsonb,
  fanout_queries jsonb, site_cited bool, site_source_position nullable, status ok|login_required|captcha|
  unavailable|no_answer, method browser, session_id).
neuro_metrics_daily(id, project_id, set_id, engine, date, prompts_checked, mention_rate, citation_rate,
  avg_source_position, sov, sov_tracked, geo_rank, base_size, breakdown jsonb, tracked_set_hash text NULL).
  INDEX (project_id, tracked_set_hash).
### 5.7 Служебное
notifications(id, user_id, project_id?, kind, severity info|warning|critical, title_ru, body_ru,
  entity_type, entity_id, action_required, dedup_key, read_at, created_at, expires_at).
notification_prefs(user_id, project_id?, events jsonb).
notification_rules(workspace_id, kind, dedup_window_minutes, severity, action_required, enabled,
  PRIMARY KEY(workspace_id, kind)).
credits(user_id, date, used, reserved, daily_limit), credit_ledger(id, user_id, run_id, delta, reason, created_at).
tool_costs(tool_id, credits_per_unit).
provider_budgets(id, workspace_id, provider yandex_cloud_search|yandex_cloud_wordstat|llm_go|embeddings,
  period daily|monthly, limit_amount, currency RUB|USD, used_amount, reserved_amount, reset_at,
  hard_stop bool, updated_at).
provider_usage_ledger(id, provider, run_id, units, amount, currency, attempt_no, created_at, meta).
llm_models(id, display_name, api_family, context_window, capabilities jsonb, pricing jsonb,
  billing go_included|balance|free_opencode_only, go_monthly_limit, retention_days, trains_on_data,
  region_restrictions jsonb, available_via api|opencode|both, enabled, health, synced_at).
llm_policy(workspace_id, mode strict|relaxed|custom, per_model_overrides jsonb, version).
llm_settings(workspace_id, task, model_id, fallback jsonb).
regions(id, engine yandex|google, code, name_ru, parent_id, country).
dictionaries(id, kind intent_markers|commercial_signals|stopwords|ai_bots|aggregator_domains|
  topvisor_column_synonyms, version, entries jsonb).
scoring_config(version, penalties jsonb, aeo_weights jsonb, geo_weights jsonb, neuro_weights jsonb,
  thresholds jsonb, rule_impact jsonb).
config_versions(id, kind scoring|ruleset|dictionaries|url_norm|serp_parsers|neuro_parsers|prompts,
  version, content_hash, active_from, active_to nullable, created_by, created_at, notes).
share_links(id, workspace_id, target_type report|snapshot|neuro_report, target_id, token_hash,
  password_hash nullable, expires_at, revoked_at, allow_download, created_by, created_at, view_count, last_view_at).
share_link_views(id, link_id, ip, ua, viewed_at).
embedding_vectors(id, object_kind page|keyword|prompt, object_id, model, vector) — T3, pgvector опция.
Индексы: jobs(run_id,status); findings(run_id,rule_id); crawl_pages(run_id,url);
serp_cache(engine,query,region,device,method); positions(keyword_id,date,region,device,engine);
competitor_positions(keyword_id,competitor_domain,date); ai_checks(prompt_id,engine,checked_at);
todo_tasks(project_id,status,priority); notifications(user_id,read_at).
Все доменные запросы — через репозитории packages/db с fail-closed.

### 5.8 Триггеры
Триггер 1: AFTER DELETE ON evidence_objects → UPDATE report_evidence_refs SET evidence_available=false
  WHERE evidence_sha256=OLD.sha256 AND evidence_available=true.
Триггер 2: AFTER UPDATE OF evidence_available ON report_evidence_refs
  FOR EACH ROW WHEN (NEW.evidence_available=false AND OLD.evidence_available=true) →
  UPDATE reports SET evidence_complete = NOT EXISTS (
    SELECT 1 FROM report_evidence_refs r WHERE r.report_id=NEW.report_id AND r.evidence_available=false)
  WHERE id=NEW.report_id.
Триггер 3: AFTER INSERT ON report_evidence_refs → пересчёт того же выражения.
Триггер 4: BEFORE UPDATE OF keyword_id ON wordstat_results
  FOR EACH ROW WHEN (NEW.keyword_id IS NULL AND OLD.keyword_id IS NOT NULL) →
  NEW.origin_project_ref = COALESCE(OLD.origin_project_ref, OLD.project_id);
  NEW.project_id = NULL.

### 5.9 Миграции (порядок применения, транзакционность, maintenance-window)
**Порядок применения: M1 → M16. Миграции M2, M5, M7, M11 — деструктивные, требуют maintenance-window и advisory-lock (§23.10).**

| # | Описание | Транзакция | Maintenance |
|---|---|---|---|
| M1 | wordstat_results/serp_cache/suggest_cache ADD project_id, origin_project_ref; бэкфилл project_id из keywords→keyword_sets; orphan → NULL | ДА | НЕТ |
| M2 | llm_cache ADD project_id; DELETE legacy (project_id IS NULL) | ДА | **ДА** |
| M3 | browser_sessions ADD engine, project_id, volume_encrypted + CHECK; CREATE UNIQUE INDEX | ДА | НЕТ |
| M4 | error_classes CREATE + seed append-only (21 код); jobs.error_class FK ON DELETE RESTRICT | ДА | НЕТ |
| M5 | positions ADD is_canonical; бэкфилл row_number по приоритету; post-check (ровно 1 canonical на ключ); при нарушении → ROLLBACK; при успехе → CREATE UNIQUE INDEX WHERE is_canonical | ДА (одна транзакция) | **ДА** |
| M6 | notification_rules CREATE + seed (34 kind) | ДА | НЕТ |
| M7 | reports DROP regenerable, ADD evidence_complete DEFAULT false; бэкфилл из findings.evidence_refs; триггеры 1-3 (§5.8) | ДА | **ДА** |
| M8 | browser_sessions data-миграция purpose='neuro:<engine>' → purpose='neuro', engine=split_part; для wordstat/serp/render → engine=NULL | ДА | НЕТ |
| M9 | competitor_snapshots ADD tracked_set_hash; бэкфилл из data->>'tracked_set_hash'; CREATE INDEX | ДА | НЕТ |
| M10 | neuro_metrics_daily ADD tracked_set_hash; бэкфилл из breakdown->>'tracked_set_hash'; CREATE INDEX | ДА | НЕТ |
| M11 | jobs ADD run_id NULL; бэкфилл из payload->>'run_id'; строки без восстановимого run_id → jobs_archive + DELETE; ALTER SET NOT NULL + FK + индекс | ДА | **ДА** |
| M12 | jobs ADD unit_index, completeness CHECK(0..1), cancel_requested DEFAULT false | ДА | НЕТ |
| M13 | error_classes seed append: session_missing, chunk_insert_failed (если отсутствуют) | ДА | НЕТ |
| M14 | report_evidence_refs триггеры 2 и 3 (§5.8); бэкфилл reports.evidence_complete пересчётом | ДА | НЕТ |
| M15 | report_evidence_refs CHECK на section + нормализация существующих к lower_snake_case | ДА | НЕТ |
| M16 | wordstat_results триггер keyword_id → NULL (§5.8 триггер 4) | ДА | НЕТ |

## 6. Очередь, джобы, планировщик
kind: crawl | checks | integration_sync | token_refresh | wordstat_collect | serp_collect |
  serp_position_check | suggest_collect | index_check | index_submit | iks_fetch | domain_fact_check |
  competitor_discovery | topvisor_import | generic_import | tool_run | pipeline_orchestrator |
  llm_interpret | report_render | lemma | list_ops | text_analysis | cluster_by_top | query_analysis |
  filters_check | mirrors_check | subdomains_enum | tz_copywriting | site_structure | optimization_score |
  cannibalization | linking_recs | neuro_check | neuro_session_health | neuro_aggregate | fanout_probe |
  evidence_gc | catalog_sync | psl_sync | parser_canary | project_export | project_delete.
Контракты Zod v1. Retry exp backoff+jitter, max_attempts per kind, 429/Retry-After.
Идемпотентность idempotency_key. Локи heartbeat_at; stale reclaim после N мин (дефолт 10);
после max_attempts → dead (DLQ) + уведомление; Admin inspect/retry/discard.
Чекпоинт краула: персистентная RequestQueue Crawlee + метаданные PG.
Graceful shutdown: SIGTERM → завершить unit, чекпоинт, отпустить локи, закрыть браузер-контексты.
Scheduler overlap: активный run того же kind по проекту → skip/queue, дубли не плодить.
Прогресс/уведомления: NOTIFY → SSE → UI, без polling.
Concurrency (env): crawl=2, llm=2, reports=2, serp=1/движок, neuro=1/движок, browser sessions max=3.
Краул дефолты: maxUrls 10000, maxDepth 10, concurrency 8.
croner (MSK): neuro_check по расписанию, integration_sync, evidence_gc, catalog_sync, psl_sync,
parser_canary, neuro_session_health; учитывает кредиты/бюджет/квоты, при нехватке перенос+уведомление.
Перенос scheduled при нехватке кредитов → 00:05 MSK следующего дня, max_deferrals=3 → failed(credits_exhausted).
Ручной запуск → мгновенный отказ со сметой.

Chunked INSERT: enqueueRun принимает unit_count и список unit-спецификаций. Резерв per-run атомарный
(одна транзакция на резерв). Вставка unit-джоб — чанками по 1000 (конфиг chunk_size, env JOB_INSERT_CHUNK_SIZE,
per-kind override в коде packages/db/src/chunk-sizes.ts: crawl=1000, serp=500, neuro=200, дефолт 1000):
  BEGIN; INSERT INTO jobs (chunk_1); COMMIT;
  BEGIN; INSERT INTO jobs (chunk_2); COMMIT;
  ...
Если chunk не вставился (конфликт/ошибка) → run помечается failed(chunk_insert_failed), run.degradations +=
[chunk_insert_failed], оставшиеся чанки не вставляются. Уже вставленные unit-джобы: UPDATE jobs SET
cancel_requested=true WHERE run_id=? AND status IN ('queued','paused') → cancelled немедленно; running →
кооперативная отмена между unit-of-work. Резерв освобождается ПО ФАКТУ терминала каждого unit (по spend_policy
§14 + completeness), не разом. UI: «Запуск не удалось поставить полностью: выполнено N из M, списано X,
возвращено Y».

Lane-маршрутизация: любой Playwright — только browser-lane. Таблица kind × method → lane:
| crawl (static) | service |
| crawl render_js=true | browser |
| wordstat_collect cloud | service |
| wordstat_collect agent | browser |
| serp_collect/serp_position_check cloud | service |
| serp_collect/serp_position_check browser | browser |
| method=auto | резолвится при постановке run (один раз), cloud→service, иначе→browser |
| suggest_collect (HTTP) | service |
| index_check gsc_inspection|webmaster | service |
| index_check serp_site | по method SERP |
| index_submit | service |
| iks_fetch http | service; browser → browser |
| domain_fact_check/mirrors_check/subdomains_enum | service |
| text_analysis/optimization_score/zone_relevance static | service; render → browser |
| tz_copywriting | пошагово: SERP по method, краул по render |
| competitor_discovery из кэша/TopVisor | service; с новым SERP — по method |
| neuro_check/ai_spot_check/fanout_probe/neuro_session_health | browser |
| llm_interpret/report_render/topvisor_import/generic_import/list_ops/lemma/cluster_by_top/query_analysis/
  filters_check/cannibalization/linking_recs/integration_sync/token_refresh/evidence_gc/catalog_sync/
  psl_sync/parser_canary/project_export/project_delete/neuro_aggregate | service |

## 7. Прогоны, воспроизводимость, evidence, retention
7.1 Манифест каждого run: {tool_id?, tool_version, crawler_version, ruleset_version, scoring_version,
    skill_versions, prompt_versions, model, provider, llm_policy_version, dictionary_versions, psl_version,
    url_normalization_version, config_hash, input_params, limits, region, device, serp_method,
    neuro_engine?, session_id?, personalization_flags, source_provenance, started_at}.
7.2 Evidence: страница — html.gz + headers.json(REDACTED) + redirect-цепочка + final_url + rendered;
    API — сырой JSON; SERP — HTML/JSON + parsed; нейро — answer HTML + screenshot + extracted text +
    sources; импорт — оригинал файла. CAS sha256, дедуп, refcount.
7.3 Проверки pure(evidence)→findings, без сети. LLM-кэш key=sha256(project_id||input_hash+prompt_version+model).
7.4 Три действия UI:
    «Повторить» — новый сбор, новый run, полная смета (доступно всегда).
    «Пересчитать» — replay evidence, текущий ruleset/scoring, без сети, LLM из кэша или заново при смене
    промпта/модели, новый run parent_run_id. Без смены и при cache hit = 0 LLM-кредитов.
    Если evidence удалён по retention — «Пересчитать» недоступно, предлагается «Повторить».
    «Перегенерировать отчёт» — ДОСТУПНО из findings/scores (хранятся бессрочно); секции с evidence-вставками
    (примеры страниц, скриншоты, фрагменты) опускаются с пометкой «исходные данные удалены по политике
    хранения», если evidence_available=false. reports.evidence_complete — UI-флаг/оптимизация.
7.5 Diff по (rule_id,url) → new/fixed/changed; при разных ruleset_version — только пересечение правил +
    явная пометка + предложение «Пересчитать». Графики аннотировать маркерами смены версий.
7.6 Retention (дефолты, per-project конфиг): evidence 90д; findings/scores/runs/reports-файлы бессрочно;
    positions/competitor_positions/serp_cache.parsed/wordstat_results бессрочно; traffic/webmaster/index_checks
    бессрочно; ai_checks/neuro_metrics бессрочно (база); notifications 90д прочит./180д непрочит.;
    audit_log 1 год; логи/DLQ 30д; import_files оригиналы 180д.
    После GC evidence: reports.evidence_complete пересчитывается триггером (§5.8);
    report_evidence_refs.evidence_available=false; периодическая GC refs.
    evidence_gc по expires_at при refcount=0; алерт при превышении диска.
7.7 Provenance: каждое значение позиции/частоты/конкурента хранит source (topvisor|serp|wordstat|manual|
    webmaster|gsc) и source_ref; в UI/отчёте — бейдж источника. Смешивать источники в одном ряду без
    пометки запрещено.
7.8 Канонические позиции: для ключа (keyword, date, region, device, engine) canonical выбирается по
    приоритету topvisor > serp > manual; остальные строки сохраняются как неканонические (источник-бейдж).
    Все агрегаты (weighted_visibility/SoV/скоры/каннибализация) считаются ТОЛЬКО по canonical.
    Админ может вручную переопределить canonical (audit_log + пересчёт затронутых агрегатов).

## 8. Безопасность (тест на каждый пункт)
- Пароли argon2id/scrypt; plaintext нигде; API никогда не возвращает секреты (регрессионный тест).
- __Host-/Secure/HttpOnly/SameSite=Lax; CSRF Origin на мутациях; CSP script-src; headers на Caddy.
- Fail-closed: чужой project_id→404; кросс-пользовательские тесты.
- AES-256-GCM at-rest (порт auth/crypto.ts:37-52); master-key файл вне БД/git (600); key_version; escrow.
  master-key: env MASTER_KEY_PATH (дефолт infra/keys/master.key) + MASTER_KEY_VERSION; чтение при старте
  web+worker; fail-fast при отсутствии/невалидности; формат 32 байта base64; ротация — re-encrypt джобой
  по key_version; canary-decrypt в /healthz; не логировать.
  Права: Linux chmod 600 + владелец; Windows icacls (только аккаунт службы/пользователя, наследование off);
  проверка в install-скрипте и ops-checklist.
- SSRF для ВСЕХ outbound: блок private/LAN/link-local/metadata, DNS-pinning, re-check каждого redirect;
  internal allowlist админ, по умолчанию пусто.
- Prompt-injection: evidence — недоверенные данные; system hardening, делимитеры, LLM не исполняет
  действия из контента, только structured output, никаких auto-apply к сайтам.
- Redaction Cookie/Set-Cookie/Authorization/токены/query-секреты из evidence и логов ДО сохранения.
- robots fail-closed; Crawl-delay; ignore-robots осознанный флаг; исключение sitemap из Вебмастера при флаге.
- Общий per-origin throttle на все джобы; backoff 429/5xx; UA SeoCenterBot/1.0 (+URL; contact);
  403/429 ≠ битая ссылка; UA/IP документировать для whitelist.
- Авторизованный краул: per-project Basic/cookie, шифр., строго host-scoped (не передаётся off-host).
- Браузер-профили (wordstat/serp/neuro) шифр. at-rest на томе под BitLocker/LUKS + ACL; доступ только worker;
  обновление headed в пользовательской сессии; через прокси никогда.
  checkVolumeEncryption(profile_path): Windows Get-BitLockerVolume / manage-bde -status;
  Linux lsblk + cryptsetup status; Windows Home / VeraCrypt — детект смонтированного тома +
  acceptances.profile_encryption_risk. Недетектируемо → fail-closed + уведомление, либо acceptance.
- Импорт: лимит размера, валидация типа, парсинг в worker, zip-bomb защита, formula-injection при
  импорте, детект кодировки CP1251/BOM.
- Экспорт XLSX только inline-строки/числа (тест "=FORMULA"); CSV UTF-8 BOM.
- OAuth state/PKCE, redirect_uri валидация, токены шифр., auto-refresh.
- Access-логи: парсить локально, только bot-hits, сырые в LLM не слать, короткий retention, stream-parse.
- ПДн перед LLM фильтровать всегда.
- Rate limit auth/API, анти-брутфорс, аудит-лог.
- Блокировка пользователя инвалидирует сессии и ключи; api_keys.disabled проверять обязательно.

## 9. LLM
9.1 Model-agnostic: model — строка в запросе; каталог llm_models sync из /inference/go/v1/models и
    /inference/v1/models (spike: фактические поля); privacy/region/limits при отсутствии в API —
    курируемая таблица из docs/Console.
9.2 Факты провайдера: free-модели вне OpenCode → 403 (только адаптер B); Beam Free/Inkling недоступны из РФ;
    Go покрывает свой список в allowance, прочие paid — с баланса (бюджет $0). Отражать в каталоге бейджами.
9.3 UI: каталог с бейджами (ZDR/retention, trains_on_data, region, billing), enable/disable, дефолт per-task
    (интерпретация, рубрики, интент, ТЗ, нейро-извлечение), fallback-chain, refresh, usage-dashboard.
9.4 Политика llm_policy: strict(default) — блок trains_on_data и retention>0 для клиентских данных,
    блок region-unavailable, требовать go_included/free через opencode; relaxed — retention>0 с предупреждением,
    trains_on_data per-model opt-in; custom — полный контроль. Включение training-модели: предупреждение +
    подтверждение + audit_log + пометка в отчёте. PII-фильтр всегда.
9.5 Адаптеры: A — Go Inference API (OpenAI-совместимый; Console транслирует семейства — spike, при
    подтверждении один адаптер); B — opencode serve (localhost:4096, не публиковать, opencode-go/<id>).
    Переключение конфигом. Заголовки: UA seo-service/1.0, x-opencode-session стабильный. Service account key.
9.6 Бюджет: per-model guard + общий месячный $ (env); оценка токенов до запуска; usage.opencode.allowance/
    billing_source → runs.cost_usd; исчерпан → fact-only с пометкой, не ошибка.
9.7 Structured output: json_schema если есть, иначе prompt-enforced JSON + Zod + retry(max 2) → деградация.
    Версии промптов в манифесте и ключе кэша.
9.8 Отбор evidence: top-20 findings по (severity×impact), ≤3 примера страниц на правило (url+фрагмент ≤500
    символов), сводки метрик; token-budget из context_window; map-reduce для больших сайтов.
9.9 Drift: catalog_sync; модель исчезла → fallback + уведомление.
9.10 ToS Go (coding-agent traffic) — серая зона: скромный объём, кэш, адаптер B; принять письменно.
9.11 Близость текстов база: TF-IDF cosine, simhash, шинглы/Jaccard, пересечение лемм — без моделей.
     Эмбеддинги — T3 EmbeddingProvider (облачный бесплатный тариф: Jina/HF/Cloudflare/OpenCode — spike),
     pgvector опция; локальных моделей нет.
9.12 llm_cache: scope='client' требует project_id NOT NULL; scope='reference' требует project_id IS NULL.
     Ключ вычисляется в TS: sha256(`${project_id ?? ''}|${input_hash}|${prompt_version}|${model}`).
     Репозиторий llmCachePut — единая точка записи; дискриминированный union; при нарушении — throw.
     REFERENCE_ALLOWLIST — константа в коде: ['reference.dictionary_suggest', 'reference.intent_calibration',
     'reference.template_generation']. Любая задача вне allowlist → scope='client'.
     CI-тесты: client без project_id → throw; reference с project_id → throw; задача вне allowlist
     со scope='reference' → throw; DB CHECK отклоняет нарушение.
     LlmProvider.completeStructured принимает {task_kind, scope, project_id?, ...}; репозиторий проверяет
     соответствие task_kind ∈ REFERENCE_ALLOWLIST ⇔ scope='reference'.

## 10. Интеграции и ключи
10.1 OAuth: Вебмастер, Метрика, GSC — кнопка «Подключить», токены шифр., token_refresh джоба.
     Статика: Wordstat Cloud key+folderId, Search API v2 key, PSI key опц., OpenCode Console key —
     paste, masked, write-only, test-connection. Несколько credentials на провайдера; scope workspace|project;
     project_integrations.credential_id выбирает аккаунт проекта.
10.2 Привязка: после OAuth подтянуть хосты/счётчики/property → выбор per-project; статусы ok|no_rights|broken;
     broken → зависимые джобы skip + уведомление «требует действия», не тихий провал.
10.3 Синки: Вебмастер — запросы/показы/клики/CTR/позиция, индексация/ошибки обхода, sitemap-статусы,
     регион, главное зеркало, безопасность; Метрика — трафик/каналы/landing/устройства/отказы/время/глубина/цели;
     GSC — search analytics, URL Inspection, sitemaps. → traffic_daily/webmaster_daily/index_checks. Квоты, батчинг, кэш.
10.4 Wordstat: WordstatProvider collect(queries[], region, freq_type base|phrase|exact) →
     {phrase, shows, freq_type, region, source cloud|agent, collected_at}. Тип частоты обязателен в хранении
     и отчёте. Cloud (триал) → агент (порт wordstat-api.js, persistent profile, троттлинг) → честная пометка
     «недоступно». Батч ≤1000. Сезонность если доступна. ToS-риск задокументировать.
10.5 PSI: keyless ограничен, с ключом больше; кэш per URL+strategy TTL 7д; CrUX field + lab; квота-guard.
10.6 IndexNow: key-файл на целевом домене → для клиентских сайтов только с их участием; иначе Вебмастер
     переобход (права на хост). Google Indexing API — только jobPosting/livestream; прочие — sitemap+GSC.
10.7 Индексация: свои сайты — GSC URL Inspection + Вебмастер (авторитетно, бесплатно, квоты/spike);
     конкуренты/оценки — SERP site: с пометкой приблизительности. → index_checks с source.
10.8 WHOIS per-TLD (.ru/.рф whois.tcinet.ru), троттлинг; crt.sh кэш/backoff/fallback Cert Spotter;
     Wayback CDX — возраст/первая индексация.
10.9 OAuth prereqs: владелец регистрирует Yandex OAuth-приложение и Google Cloud project;
     redirect_uri https://<domain>/api/oauth/<provider>/callback; scopes — spike.
10.10 Яндекс Директ — T3 (§15 T3-01), аккаунт рекламодателя позже; порт DirectProvider заложить, не реализовывать.

## 11. SERP
11.1 Способ сбора — чекбокс per-engine/per-run: «Yandex Cloud (платно, быстро)» / «Мой браузер (бесплатно,
     медленнее, капча)» / «Авто (cloud если есть ключ/квота, иначе browser)». Google — только browser.
     Дефолт per-engine в Admin; переопределение в форме запуска. Метод в манифесте/отчёте/UI-бейдже.
11.2 yandex_cloud: Search API v2 JSON, ключ шифр., бюджет per-request; триал может покрыть (spike);
     после триала — деградация на browser или честный отказ при выборе cloud.
11.3 browser: Playwright headed profile serp; адаптивный pacing старт 20–60с → пол 10–15с после N успехов;
     капча/429 → exp backoff + пауза + уведомление; 1 запрос одновременно на движок; captcha_rate в UI;
     дневные лимиты env/admin; serp_enabled flag.
11.4 Капча-флоу: paused → уведомление action_required + виджет дашборда; владелец решает в headed →
     «Возобновить». Таймаут (дефолт 12ч) → «не завершено: капча», частичные результаты сохранены,
     кредиты за выполненное. Resume — продолжение того же run с курсора (следующий необработанный unit),
     выполненное не переделывается.
11.5 Регион/устройство: Яндекс lr, Google gl/hl(+geo target); device desktop default, mobile опция.
     Регион из regions.
11.6 Парсинг: детерминированные парсеры + фикстуры; organic_results отдельно от serp_features
     (ads, карты, маркет, видео, новости, быстрый ответ, Алиса/Нейро, AI Overview, колдунщики).
     Позиция = индекс в organic (1-based); not_found → position=null, status not_found (не 0/100);
     несколько наших URL → our_urls + флаг каннибализации.
11.7 Кэш TTL 24ч+; повторный анализ/discovery/отчёт — без повторного запроса.
11.8 Прокси: публичные бесплатные запрещены; авторизованные сессии через прокси никогда; ProxyConfig-порт
     (приватные, будущее); мобильный IP — ручной escape hatch (4G reconnect, один выход).
11.9 Подсказки: suggest.yandex.ru/suggest-ya.cgi, suggestqueries.google.com/complete/search?client=firefox —
     бесплатно, без браузера; троттлинг, кэш, рекурсия 2–3, минус-слова, батч ≤1000, дедуп по лемме. Spike.
11.10 ИКС: публичного API нет; spike (счётчик/Вебмастер); experimental, кэш 7д, «н/д», не симулировать.
11.11 SERP используется для точечных задач (§15), не для массового мониторинга позиций (это TopVisor).

## 12. TopVisor — основной источник позиций
12.1 Импорт выгрузок (CSV/XLSX/TSV) — бесплатная основа позиций. Примера выгрузки сейчас нет →
     универсальный маппер + сохраняемые пресеты; точные пресеты — после получения примера (spike).
12.2 Минимальные поля: запрос, позиция, дата, движок, регион. Опциональные: URL ранжирования, устройство,
     частотность (+тип если указан), позиции конкурентов (wide: колонка на домен, или long: домен+позиция),
     ТОП-10 URL, ИКС, индексы. Отсутствие опциональных — норма, деградация §12.5.
12.3 Мастер импорта: загрузка → детект кодировки/разделителя → превью 20 строк → автопредложение маппинга
     по словарю синонимов колонок (RU/EN) → ручная правка → выбор «сохранить как пресет» → валидация →
     dry-run (отчёт: ok/error/дубли) → commit. Неизвестные обязательные колонки → блокировка commit до маппинга.
12.4 Нормализация: позиции «>100», «-», «0», «нет» → not_found с depth_checked.
     depth_checked: колонка маппинга → значение формы → preset default → null.
     null → degradation depth_unknown; строки исключаются из depth-чувствительных агрегатов
     (top3/10/50 counts, SoV по глубине) с явным предупреждением в UI/отчёте. Дефолт 100 молча не подставлять.
12.5 Деградация при отсутствии опциональных данных:
     - нет частот → weighted_visibility с равномерными весами (пометка «вес=1, частот нет»);
     - нет конкурентов → SoV не считается, предлагается discovery (§17.14) или ручной список;
     - нет ТОП-10 → кластеризация по ТОП требует SERP-сбора (смета) или lemma/mask группировка без SERP;
     - нет URL ранжирования → каннибализация по смене URL недоступна, только по нашим URLs из SERP spot.
12.6 Дедуп/повтор: ключ (project, keyword, engine, region, device, date, source); режим skip/update выбирается;
     повторный импорт той же даты — обновление, не дубли. История импортов + ошибки построчно.
12.7 API TopVisor — опция T3 (spike: доступ, методы, квоты); до этого только файл. Автоимпорт из папки — T3.
12.8 Кредиты: импорт = 0 за сбор; пересчёт метрик — по правилам tool_costs.

## 13. Нейро-видимость
13.1 Движки и точки входа (spike: актуальные URL/параметры):
     | Яндекс Нейро | блок в выдаче Яндекса + отдельная нейро-страница | сессия Яндекса опц. | sources/ответ |
     | Google AI Overview | блок в выдаче Google | без логина (капча-риск) | sources/ответ |
     | ChatGPT | chatgpt.com web | логин обязателен | ответ + ссылки если есть |
     | Perplexity | perplexity.ai | логин опц. | ответ + sources (обычно есть) |
     | DeepSeek | chat.deepseek.com | логин | ответ + ссылки если есть |
     | Qwen | chat.qwen.ai | логин, регион | ответ + ссылки если есть |
13.2 Сессии: browser_sessions per (purpose, engine, scope), persistent profile, шифр. at-rest; UI статус
     active|expired|captcha|login_required; обновление — headed скрипт в пользовательской сессии;
     neuro_session_health джоба ежедневно + уведомление при проблеме. Через прокси не гонять.
     Нейро по умолчанию workspace (один аккаунт на движок), выделенная project-сессия — опция.
     Acceptances.neuro_shared_account: при workspace-нейро-сессии история промптов разных клиентов хранится
     в одном аккаунте движка — принять письменно; иначе создавать project-сессии.
     Резолв сессии при постановке джобы:
      1) Ищем (purpose, engine, project_id) — если есть, используем её (независимо от status);
      2) Если нет — ищем (purpose, engine, NULL) — workspace-сессия;
      3) Если нет ни одной → честный отказ error_class=session_missing + уведомление с deep-link на Admin UI
         (создание с предзаполненными purpose/engine/scope).
     Fallback с project-scoped на workspace ЗАПРЕЩЁН (разные клиенты, privacy).
     status=expired|captcha|login_required у выбранной сессии → джоба ставится, при выполнении
     fails session_login_required/captcha_timeout + уведомление; автоматического пересоздания нет.
13.3 Проверка: prompt_set проекта (бренд, домен, конкуренты, регион, язык) → по каждому prompt × engine:
     открыть entry point, отправить промпт, дождаться ответа, сохранить evidence (HTML+screenshot+text),
     извлечь sources/citations (детерминированный парсер per-engine + фикстуры), brand/domain mentions
     (детерминированный brand-match + нормализация доменов PSL), competitor mentions, fanout_queries если
     показаны (experimental). LLM — только для sentiment/claims/тематической классификации опционально,
     не для факта упоминания.
13.4 Лимиты (дефолт, конфиг): ≤20 промптов/запуск/движок; pacing 20–60с адаптивно; 1 запрос/движок
     одновременно; дневные квоты per-engine; капча/login-wall → пауза + уведомление + таймаут 12ч →
     честный статус, частичные результаты сохранены. Расписание — croner (дефолт weekly, настраивается).
13.5 Метрики (по своей базе, с пометкой «по нашим проверкам, N»; точное определение знаменателя — §13.9):
     mention_rate = доля проверок с упоминанием бренда; citation_rate = доля с сайтом в sources;
     avg_source_position = средняя позиция сайта в sources (когда cited);
     competitor_sov = доля упоминаний/цитирований среди отслеживаемых конкурентов;
     geo_rank = частота цитирования домена за 180д относительно максимума в нашей базе (0–100);
     динамика по датам/движкам/промптам; per-engine breakdown.
     Нет данных → «н/д», не 0 и не симуляция.
13.6 Хранение: каждый результат → ai_checks (бессрочно, база растёт); агрегаты → neuro_metrics_daily;
     отчёт «Нейро-видимость» + секция в «Мониторинг».
13.7 Честность: это периодическая выборочная проверка по промптам проекта, не realtime всего рынка;
     результаты персонализированы сессией/регионом — фиксировать в манифесте и помечать в отчёте.
13.8 ToS движков/логин-стены — риск принять письменно; объёмы малые, feature-flag per-engine.
13.9 Знаменатель geo_rank: max citation_count среди всех доменов в sources ai_checks ЭТОГО проекта за 180д.
     В breakdown хранить denominator_domain/value/domains_count/checks_count. Метрика проектно-локальная,
     между проектами несравнима; для сравнения — абсолютный citation_rate.
     Дополнительно sov_tracked среди {наш домен} ∪ tracked-конкурентов; tracked_set_hash в breakdown и
     competitor_snapshots; смена hash → маркер на графике, значения между разными hash несравнимы.

## 14. Кредиты, резервы, списания
tool_costs (конфиг): SERP-запрос=1, Wordstat-фраза=1 (за тип), краул-страница=0.1, LLM-вызов=5,
  нейро-проверка=2 (браузер-время) + LLM опц., кластеризация=по уникальным фразам, ТЗ=смета,
  discovery=по новым SERP, TopVisor импорт=0, индексация API=0.2/URL, sitemap/техпроверки=0.1/URL.
Жизненный цикл: смета → атомарный резерв (row-lock, гонки защищены) → списание за завершённые unit →
  возврат неиспользованного при done/failed/timeout → credit_ledger.
Резерв per-run (не per-unit); списание per-unit (может быть дробным, numeric(12,4)).
Недостаточно → честный отказ с требуемым количеством. admin override снимает лимит, расход пишется.
Платит инициатор (admin на чужом проекте — своими; audit_log фиксирует владельца).
Обнуление 00:00 MSK; резервы датированы, переживают полночь.
UI: смета до запуска (пайплайн = сумма шагов), расход в карточке run, дашборд.
Go-бюджет ($) — отдельный guard поверх кредитов.
Provider-бюджеты: тот же резерв/списание/возврат, что у кредитов; смета по цене за запрос (конфиг, spike);
  при достижении лимита: method=auto → деградация на browser + пометка; method=cloud явно → честный отказ;
  hard_stop=true → отказ при любом method (включая auto); hard_stop=false → auto деградирует, cloud отказывает.
  Reset: croner daily 00:05 MSK (period=daily) и 1-го числа 00:05 MSK (period=monthly) + ленивая
  идемпотентная проверка reset_at при каждом резерве.
  Алерты 80% и 100%; дашборд Admin.
LLM-кредиты: 5 за логический вызов, дошедший до провайдера (ретраи внутри вызова не удваивают);
  $ cost фиксируется по каждой попытке в provider_usage_ledger; вызов не дошёл до провайдера → 0 кредитов.
  Резерв = 5 × планируемое число логических вызовов.
Таблица error_class → spend_policy (применяется при терминале unit):
| error_class | policy | пояснение |
| validation | refund 100% | работа не начиналась |
| acceptance_required | refund 100% | |
| credits_exhausted | refund 100% | не наша вина |
| provider_budget_exhausted | refund 100% | |
| llm_budget_exceeded | refund 100% | |
| no_rights / token_expired | refund 100% | |
| source_unavailable | partial 0.5 | |
| provider_error | partial 0.5 | |
| rate_limited | refund 100% | |
| network_error | partial 0.5 | |
| timeout | partial 0.5 | |
| captcha_timeout | spend (browser-time) | min(1, browser_seconds / timeout_seconds) × cost |
| session_login_required | refund 100% | |
| session_missing | refund 100% | |
| engine_unavailable | refund 100% | |
| parse_error | spend 100% | работа проделана, парсер не разобрал |
| cancelled | refund 100% | |
| dependency_failed | refund 100% | |
| chunk_insert_failed | refund 100% | |
| unknown | partial 0.0 | консервативно |
jobs.completeness ∈ [0,1] пишется джобой при терминале через finalizeUnit.
spend = cost_per_unit × completeness; refund = reserved_unit − spend.
Дефолты по error_class (когда джоба не задала completeness явно):
 source_unavailable | provider_error | network_error | timeout | unknown → 0.5;
 parse_error → 1.0;
 captcha_timeout → min(1, browser_seconds / captcha_timeout_seconds);
 validation | acceptance_required | session_missing | session_login_required | credits_exhausted |
 provider_budget_exhausted | llm_budget_exceeded | no_rights | token_expired | rate_limited |
 engine_unavailable | cancelled | dependency_failed | chunk_insert_failed → 0.0.
Если джоба не может оценить факт работы → completeness=0 (консервативно) + запись в jobs.last_error.
Провайдерский бюджет списывается по фактическим вызовам (provider_usage_ledger), независимо от
 completeness кредитов.

## 15. Функции (детальные карточки)
### 15.0 Общие контракты (применяются ко всем карточкам, не повторять в каждой)
- Входы общие: project_id? (или «без проекта»), initiated_by, region/device где применимо, лимиты,
  способ сбора где применимо. Все входы Zod-валидируются; форма генерируется из реестра tools.
- Выходы общие: run_id, status, result jsonb по схеме функции, evidence_refs, credits_used, cost_usd,
  errors[], notifications. Результат сохраняется, доступен в истории, экспорт xlsx/csv.
- Кредиты: смета до запуска, резерв/списание/возврат (§14).
- Ошибки/деградация: честные статусы unavailable|partial|paused|not_found|no_rights|budget_exceeded;
  частичные результаты сохраняются; уведомление в UI; не выдумывать данные.
- UI: /tools карточка (форма→смета→запуск→прогресс SSE→результат→экспорт), история, три действия §7.4.
- Отчёт: привязка указана в карточке; рендер report_render из сохранённых результатов.
- Тесты базовые: unit алгоритма, integration джобы/кредитов/доступа, фикстуры источников, golden где указано.
- Манифест/evidence/provenance по §7.
- enqueueRun — публичный API; enqueueUnit — внутренний метод репозитория, вызывается только
  pipeline_orchestrator. Сигнатура enqueueUnit: {run_id, kind, lane, payload, unit_index?, depends_on?,
  idempotency_key, method?, cost_estimate}.

### T1 — F3 (первый релиз)
#### F-T1-01 Импорт TopVisor
Назначение: загрузить ядро с позициями (опц. частоты/конкуренты/ТОП) как основной источник позиций.
Входы: файл CSV/XLSX/TSV; проект; kind=topvisor; mapping_id или новый маппинг; режим дублей skip|update;
  дата/движок/регион/устройство из формы если нет в файле.
Выходы: import_files, import_errors, keywords/keyword_sets, positions, competitor_positions (если есть),
  wordstat_results (если есть частоты, freq_type из колонки или source_unspecified), serp TOP (если есть),
  пересчёт каннибализации/видимости/SoV (по доступным данным), уведомление.
Алгоритм: §12.3–12.6 пошагово.
Источники: файл TopVisor. Кредиты: 0 сбор + пересчёт по правилам.
Лимиты: ≤50MB / ≤100k строк (конфиг).
Ошибки: нераспознанные обязательные колонки → блок commit; битые строки → import_errors, не тихий пропуск;
  конфликт дата/регион → отчёт dry-run.
UI: Проект→Позиции→«Импорт TopVisor», мастер, история импортов, пресеты маппинга.
Отчёт: «Мониторинг», «Видимость/конкуренты» (если данные есть).
Тесты: фикстуры выгрузок (разные колонки/кодировки/wide/long конкуренты/>100), golden импорт, дедуп.
#### F-T1-02 Универсальный импорт списков
Назначение: импорт keyword-sets / URL-списков / произвольных списков.
Входы: файл CSV/XLSX/TSV, тип keywords|urls|generic, маппинг колонки, проект/сет, минус-слова.
Выходы: keyword_sets/keywords или url_groups или list result; import_errors.
Алгоритм: детект кодировки/разделителя → маппинг → валидация → лемма-дедуп (keywords) → запись.
Кредиты: 0. Лимиты: ≤20MB/≤50k строк.
Ошибки: как F-T1-01. UI: /tools «Импорт списков». Отчёт: приложения аудита/семантики.
Тесты: CP1251/BOM/zip-bomb/formula-injection фикстуры.
#### F-T1-03 Работа со списками
Назначение: дедуп, пересечения, отличия, сравнение, нормализация списков строк/URL/фраз.
Входы: 1–2 списка (текст/файл), операция, опции (лемматизация, регистр, trim, PSL для доменов).
Выходы: результат список + статистика.
Алгоритм: детерминированные set-операции; лемма-дедуп опц.
Кредиты: 0. Лимиты: ≤100k строк. UI: /tools. Отчёт: нет. Тесты: unit операции/лемма/PSL.
#### F-T1-04 Wordstat частоты
Назначение: массовая частотность по региону с указанием типа.
Входы: фразы ≤1000, регион, freq_type base|phrase|exact, провайдер auto|cloud|agent.
Выходы: wordstat_results (shows, freq_type, source), xlsx.
Алгоритм: §10.4; cloud→agent→недоступно; кэш; троттлинг агента.
Кредиты: 1/фраза/тип. Лимиты: батч ≤1000, дневная квота агента.
Ошибки: капча → пауза+таймаут; нет триала → agent; нет сессии → login_required уведомление.
UI: /tools + проект→Семантика. Отчёт: «Wordstat: ключи», «Семантика».
Тесты: mock cloud/agent, фикстуры ответов, freq_type labeling.
#### F-T1-05 Подсказки (Яндекс / Google / комплекс)
Назначение: сбор поисковых подсказок, рекурсивное расширение ядра.
Входы: фразы ≤1000, источники yandex|google|both, регион, глубина 1–3, минус-слова, перебор вкл/выкл.
Выходы: suggest_cache, объединённый дедуп-список (по лемме), xlsx.
Алгоритм: endpoint → рекурсия по подсказкам до глубины → минус-слова → дедуп → кэш.
Кредиты: 0.1/запрос endpoint (конфиг). Лимиты: троттлинг per-endpoint, дневной cap.
Ошибки: endpoint недоступен → частичный результат + пометка источника.
UI: /tools. Отчёт: «Семантика». Тесты: фикстуры JSON, рекурсия, минус-слова, дедуп.
#### F-T1-06 Лемматизация и группировка без SERP
Назначение: нормализация фраз, дедуп, кластеры по леммам/маскам без затрат на выдачу.
Входы: список фраз, метод lemma|mask, порог общности, минус-слова.
Выходы: clusters/cluster_items (method lemma|mask), леммы, дедуп-список, xlsx.
Алгоритм: §17 лемматизация → маска (набор лемм/вхождение) → union-find по общности ≥ порога.
Кредиты: 0. Лимиты: ≤50k фраз. UI: /tools + Семантика. Отчёт: «Семантика».
Тесты: ≥95% лемм на 200 фраз (§19), кластеры golden.
#### F-T1-07 Выгрузка запросов Вебмастер/GSC
Назначение: реальные запросы сайта (показы/клики/CTR/позиция) для ядра и discovery.
Входы: проект, период, источник webmaster|gsc|both, лимит строк, сортировка по показам.
Выходы: keyword_set (source webmaster/gsc), webmaster_daily/traffic_daily, xlsx.
Алгоритм: integration_sync → выборка → нормализация → запись.
Кредиты: 0 (API). Лимиты: квоты API, батчинг.
Ошибки: no_rights/broken → статус + уведомление. UI: проект→Семантика/Аналитика.
Отчёт: «Мониторинг». Тесты: mock API, квоты, provenance.
#### F-T1-08 Текстовые анализаторы (страница / текст)
Назначение: SEO-метрики текста: тошнота, водность, частотность, символы/слова, облако, внутренняя уникальность.
Входы: URL или текст; опции: шинглы 3–5, стоп-словарь, сравнение с корпусом (свой краул).
Выходы: scores(kind=text, breakdown), findings, метрики jsonb, облако, xlsx.
Алгоритм: §17.11 формулы; charset→UTF-8; леммы; шинглы Jaccard vs свой корпус; пороги из scoring_config.
Кредиты: 0.1/URL (краул) или 0 (текст). Лимиты: ≤20MB текст.
Ошибки: URL недоступен/403 → честный статус. UI: /tools. Отчёт: «Технический аудит» контент-секция,
  «Оценка текста». Тесты: формулы golden, CP1251, RU-фикстуры.
#### F-T1-09 Релевантность зон и переоптимизация
Назначение: распределение запроса по зонам документа; признаки переоптимизации/Баден-Баден.
Входы: URL, запрос(ы), опц. медиана ТОП (если есть из T2).
Выходы: zone_relevance jsonb, findings, признаки (не диагноз).
Алгоритм: §17.12 + §17.11 vs пороги; без ТОП — абсолютные пороги с пометкой.
Кредиты: 0.1/URL. UI: /tools. Отчёт: аудит контент. Тесты: зоны golden.
#### F-T1-10 SEO-теги списка URL + генератор TDH
Назначение: выгрузка Title/Description/H1 по списку URL; генерация оптимизированных тегов.
Входы: URLs ≤1000; шаблон/семядро для генерации; LLM опц. (F4).
Выходы: таблица тегов, findings (дубли/пустые/длины), сгенерированные TDH (LLM v2), xlsx.
Алгоритм: single-URL fetch (F2a) → extract → pixel-width → правила; генерация: порт seo-metatags + LLM.
Кредиты: 0.1/URL; LLM если генерация. Lane: service (render_js → browser).
UI: /tools. Отчёт: аудит. Тесты: порт-сравнение, фикстуры.
#### F-T1-11 Структура сайта / все страницы
Назначение: древо сайта, список страниц, папки, глубины.
Входы: URL, scope (§18.6), лимиты.
Выходы: crawl_pages, tree jsonb, xlsx.
Алгоритм: краул → группировка по path → древо.
Кредиты: 0.1/стр. UI: /tools + проект→Аудиты. Отчёт: аудит структура. Тесты: древо golden.
#### F-T1-12 Технические проверки URL
Назначение: код ответа, TTFB/скорость/размер, SSL, security headers, redirect-цепочки (батч).
Входы: URLs ≤1000, опции (follow redirects, check ssl, headers).
Выходы: таблица метрик, findings, xlsx.
Алгоритм: safe-fetch → timing → tls → headers → цепочка; 403/429 ≠ broken.
Кредиты: 0.1/URL. Лимиты: per-origin throttle. UI: /tools. Отчёт: аудит техника.
Тесты: redirect/ssl/header фикстуры, SSRF.
#### F-T1-13 Анализ XML-sitemap
Назначение: валидность sitemap, битые/неиндексируемые URL, indexable-missing, вложенные индексы.
Входы: URL sitemap или авто-discovery из robots/Вебмастер.
Выходы: findings, таблица URL, xlsx.
Алгоритм: порт Krawlify sitemap → сверка с краулом (опц.) → правила.
Кредиты: 0.1/URL. UI: /tools. Отчёт: аудит. Тесты: вложенные индексы/XSL/namespace фикстуры.
#### F-T1-14 Быстрый аудит (сценарий)
Назначение: lite-аудит 100–500 стр. + базовые правила + скор + отчёт.
Входы: URL, лимит 100–500, регион.
Выходы: run(pipeline), findings, scores(seo), report docx/xlsx.
Алгоритм: crawl-lite → checks → score §17.17 → report v1 fact-only.
Кредиты: смета по шагам. UI: /tools + проект. Отчёт: «Технический аудит» lite.
Тесты: golden отчёт, воспроизводимость.
#### F-T1-15 Генераторы
Назначение: robots.txt / sitemap.xml / JSON-LD / UTM / превью сниппета и хлебных крошек.
Входы: параметры per-генератор (домен, директивы, URL-список, schema-тип, utm-поля, текст сниппета).
Выходы: файл/текст/превью.
Алгоритм: детерминированные шаблоны + валидация (robots Яндекс-директивы, schema rich results).
Кредиты: 0. UI: /tools. Отчёт: приложения. Тесты: валидность вывода, schema-фикстуры.
#### F-T1-16 Доступность сайта для нейроботов
Назначение: проверить robots/ответ сервера для AI-ботов + llms.txt.
Входы: домен/URL.
Выходы: таблица bot→allowed/disallowed/unknown, llms.txt валидность+покрытие (если краул есть), findings.
Алгоритм: robots parse против dictionaries.ai_bots → fetch с bot-UA (опц.) → llms.txt validate.
Кредиты: 0.1/проверка. UI: /tools + GEO. Отчёт: GEO/AEO. Тесты: robots/llms.txt фикстуры.
#### F-T1-17 Региональная привязка сайта
Назначение: регион сайта в Яндекс Вебмастере.
Входы: проект.
Выходы: регион(ы), статус.
Алгоритм: Вебмастер API.
Кредиты: 0. Ошибки: no_rights. UI: проект→Настройки/Аналитика. Отчёт: Мониторинг. Тесты: mock API.
#### F-T1-18 Трафик и цели (Метрика/GSC)
Назначение: своя посещаемость, каналы, цели, динамика для графиков и фильтров.
Входы: проект, период, источник metrika|gsc.
Выходы: traffic_daily, графики.
Алгоритм: integration_sync (§10.3).
Кредиты: 0. Ошибки: no_rights/broken. UI: проект→Обзор. Отчёт: Мониторинг. Тесты: mock, квоты.
#### F-T1-19 KPI-калькулятор
Назначение: 13 бизнес-KPI (ROI, LTV, CAC, CPA, CR, CTR, CPC, доход и т.д.).
Входы: числовые поля per-метрика.
Выходы: расчёт + пояснения.
Алгоритм: детерминированные формулы.
Кредиты: 0. UI: /tools. Отчёт: нет. Тесты: unit формулы.
#### F-T1-20 Экспорт / удаление проекта
Назначение: портability и очистка.
Входы: project_id, режим export|delete, подтверждение.
Выходы: zip (runs/reports/positions/keywords/competitors/neuro) или cascade delete.
Алгоритм: сбор данных → zip; delete cascade: project-scoped credentials, project_integrations,
  project-scoped browser_sessions + profile-каталоги, runs/jobs/findings/scores/crawl_*/reports(файлы)/
  positions/competitor_positions/keywords/sets/clusters/query_metrics/todo/snapshots/events/ai_checks/
  neuro_metrics/neuro_prompt_sets/neuro_prompts/import_files/import_errors/import_mappings(project-scoped)/
  notifications/competitor_candidates/project_competitors/competitor_snapshots/filter_checks/index_checks/
  traffic_daily/webmaster_daily.
  llm_cache: строки с project_id удаляемого проекта УДАЛЯЮТСЯ (FK CASCADE).
  evidence_objects: refcount--, GC при 0.
  Глобальные кэши (сохраняются, обезличиваются): serp_cache, suggest_cache, domain_facts, subdomains_cache,
  mirrors_cache, wordstat_results → keyword_id=NULL, project_id=NULL, origin_project_ref=старое значение.
  Опция «Полная очистка клиентских данных» → дополнительно удаляет глобальные кэш-строки с
  origin_project_ref = удаляемый проект.
  Сохраняются: workspace credentials, audit_log (project_id→null + meta.snapshot имени), acceptances,
  config_versions, regions/dictionaries.
  Джобы: queued/paused → cancelled; running → cancel_requested=true, кооперативная отмена между unit,
  чекпоинт, освобождение резервов.
  Перед удалением: dry-run списка удаляемого + предложение экспорта + подтверждение.
Кредиты: 0. UI: проект→Настройки. Тесты: cascade, изоляция, zip целостность.
#### F-T1-21 url_groups CRUD
Назначение: управление группами продвигаемых URL.
Входы: project_id, name, urls (paste/import/авто-группы по path-паттерну из краула), привязка keywords.
Выходы: url_groups, keyword_targets.
Алгоритм: создание/переименование/удаление; наполнение вручную/paste/импорт/авто-группы; привязка keywords.
Кредиты: 0. UI: Проект→Семантика→Группы URL. Тесты: паттерны, привязки, изоляция.
#### F-T1-22 project_events UI
Назначение: аннотации правок на таймлайне позиций/трафика/скоров.
Входы: project_id, date, title, kind правка|релиз|кампания|внешнее, description, url_group?.
Выходы: project_events, маркеры на графиках.
Алгоритм: добавить/править/удалить; опция авто-события из TO DO done.
Кредиты: 0. UI: Проект→Обзор→таймлайн. Тесты: маркеры, сравнение снапшотов.

### T2 — F5/F5b
#### F-T2-01 Точечная проверка позиции (SERP)
Назначение: ad-hoc позиция по запросу (не массовый мониторинг).
Входы: запрос(ы) ≤50, домен, регион, device, engine, метод cloud|browser|auto, глубина 10–100.
Выходы: positions(source serp), serp_features, our_urls, xlsx.
Алгоритм: §11; organic position; not_found; кэш.
Кредиты: 1/запрос. Ошибки: капча-пауза/таймаут. UI: /tools. Отчёт: Мониторинг (spot).
Тесты: парсеры фикстуры, organic vs features.
#### F-T2-02 ТОП-URL и сниппеты
Назначение: выгрузка TOP-N URL и сниппетов (+подсветки для ТЗ).
Входы: запросы ≤100, регион, device, engine, метод, глубина 10–200.
Выходы: serp_cache, organic_results, snippets+highlights, xlsx.
Алгоритм: §11 + пагинация pacing.
Кредиты: 1/запрос/страница выдачи. UI: /tools. Отчёт: ТЗ/ТОП-анализ. Тесты: фикстуры.
#### F-T2-03 Анализ ТОП-10 по показателям
Назначение: сравнение конкурентов из TOP-10 (запрос или группа).
Входы: запросы, регион, device, метод, глубина 10.
Выходы: таблица домен×метрики (title/H1/объём/schema/скорость/коммерц-сигналы), скоринг, xlsx.
Алгоритм: SERP → краул-lite каждого домена → метрики → сравнение с нашим.
Кредиты: SERP + 0.1/стр конкурентов. UI: /tools + Конкуренты. Отчёт: ТОП-анализ/ТЗ.
Тесты: фикстуры SERP+краул.
#### F-T2-04 Конкуренты: discovery + близость + SoV
Назначение: найти/подтвердить конкурентов, считать видимость.
Входы: проект, источник manual|serp_discovery|real_queries|topvisor, TOP-N, регион, device, метод,
  порог queries_seen, смета.
Выходы: competitor_candidates, project_competitors (после подтверждения), competitor_snapshots, SoV.
Алгоритм: §17.14 + §12 (если TopVisor дал конкурентов — source topvisor, 0 SERP);
  manual → нормализация PSL; discovery → агрегация метрик; классификация site_type; кандидат→tracked человеком.
Кредиты: 0 если кэш/TopVisor; иначе смета новых SERP.
Ошибки: нет частот → вес=1 пометка; нет конкурентов в TopVisor → предложить discovery.
UI: проект→Конкуренты (кнопка Найти, кандидаты, tracked, график SoV, группа Агрегаторы).
Отчёт: Мониторинг/Видимость. Тесты: PSL/IDN, Jaccard, классификация, no-auto-track.
#### F-T2-05 Индексация: проверка и отправка
Назначение: статус индексации своих/чужих страниц; ускорение переобхода.
Входы: URLs ≤10k, проект, режим check|submit, источник gsc|webmaster|serp_site|indexnow.
Выходы: index_checks, статусы, отчёт об отправке.
Алгоритм: свои → API-first (§10.7); чужие/оценки → site: SERP с пометкой; submit → Вебмастер/IndexNow
  (key-файл проверка) / Google только jobPosting/livestream честно.
Кредиты: API 0.2/URL; SERP 1/запрос. Лимиты: квоты API, батчинг.
Ошибки: no_rights, нет key-файла → честный отказ. UI: /tools + проект→Индексация.
Отчёт: Мониторинг. Тесты: mock API, IndexNow key, квоты.
#### F-T2-06 Быстрый анализ списка сайтов
Назначение: массовая проверка доменов: ИКС, индекс-оценки, SSL, возраст.
Входы: домены ≤500.
Выходы: domain_facts, таблица, xlsx.
Алгоритм: ИКС experimental (§11.10), site: оценки (SERP смета), ssl/whois/wayback.
Кредиты: смета per-домен. Лимиты: квоты/троттлинг. UI: /tools. Отчёт: нет.
Тесты: фикстуры, «н/д» деградация.
#### F-T2-07 Каннибализация и перелинковка
Назначение: конфликты URL по запросам; рекомендации внутренней перелинковки.
Входы: проект, набор запросов, окно ≥3 снятий, опц. краул.
Выходы: конфликты, рекомендации «откуда→куда→анкор», TO DO.
Алгоритм: §17.15 (наш_urls из SERP/positions, смена ranking_url, кластер>1 target) +
  §17.16 (link equity/orphans/анкоры).
Кредиты: 0 по имеющимся данным; краул если нужен. UI: проект→Семантика/Аудит.
Отчёт: аудит/TO DO. Тесты: сценарии конфликтов.
#### F-T2-08 Кластеризация по ТОП
Назначение: soft/hard кластеры по пересечению выдачи.
Входы: набор фраз, регион, device, engine, метод, порог (дефолт 3), soft|hard.
Выходы: clusters/cluster_items, лидеры (частота если есть), xlsx.
Алгоритм: §17.1; reuse serp_cache/TopVisor ТОП если есть; partial-policy при капче/квоте.
Кредиты: по уникальным новым SERP; смета до запуска.
Ошибки: partial → bucket unclustered + «Дозаполнить». UI: Семантика. Отчёт: Семантика.
Тесты: union-find, partial, кэш-reuse.
#### F-T2-09 Анализ запроса (комплексный)
Назначение: интент, геозависимость, локализация, коммерциализация, конкурентность, тематические слова, частоты.
Входы: фразы, регионы ≥2 для гео, device, метод, Wordstat опц.
Выходы: query_metrics, xlsx.
Алгоритм: §17.2–17.3 + Wordstat + SERP (кэш); LLM-fallback интент спорных.
Кредиты: SERP×регионы + Wordstat + LLM опц. UI: /tools + Семантика. Отчёт: Семантика.
Тесты: пороги гео, классификация, фикстуры.
#### F-T2-10 Семантика конкурента и связанные запросы
Назначение: расширить ядро из сайта конкурента / связанных запросов.
Входы: домен конкурента или запрос, лимит страниц ≤500, регион.
Выходы: кандидаты фраз + частоты (Wordstat опц.), связанные запросы, xlsx.
Алгоритм: §17.8 (краул→ngrams→кандидаты→Wordstat→TOP опц.) + блок «связанные» SERP/рекурсия подсказок.
Кредиты: краул+Wordstat+SERP смета. UI: /tools. Отчёт: Семантика. Тесты: ngrams, фикстуры.
#### F-T2-11 Оценка качества оптимизации (URL×запрос)
Назначение: per-page скор оптимизации под запрос.
Входы: URL, запрос, опц. медиана ТОП.
Выходы: scores(kind=optimization, scope=page), findings, рекомендации, LLM-нарратив опц.
Алгоритм: §17.13 + §17.11/12 vs ТОП.
Кредиты: краул+SERP опц.+LLM. UI: /tools. Отчёт: аудит. Тесты: golden.
#### F-T2-12 ТЗ на SEO-копирайтинг
Назначение: ТЗ копирайтеру на основе TOP-10 (агентская ценность).
Входы: запрос, регион, device, метод, опц. наш URL.
Выходы: рекомендованный объём/структура/LSI/подсветки, .docx «SEO-center».
Алгоритм: §17.7.
Кредиты: SERP + краул TOP + LLM. UI: /tools. Отчёт: ТЗ. Тесты: golden docx, tf-idf.
#### F-T2-13 Визуальный HTML-редактор
Назначение: Word→HTML, таблицы, очистка тегов.
Входы: HTML/текст.
Выходы: очищенный HTML.
Алгоритм: sanitize whitelist тегов.
Кредиты: 0. UI: /tools. Тесты: XSS/sanitize.
#### F-T2-14 Полная диагностика (сценарий)
Назначение: полный аудит + Яндекс/PSI + скоры + LLM + TO DO + отчёты.
Входы: проект, лимиты, регион.
Выходы: pipeline run, findings, scores, todo, reports.
Алгоритм: crawl→checks→integrations→scores→LLM→TO DO→report.
Кредиты: смета шагов. UI: проект. Отчёт: Технический аудит full + xlsx.
Тесты: e2e, golden, воспроизводимость.
#### F-T2-15 Зеркала и поддомены
Назначение: найти зеркала домена и поддомены.
Входы: домен.
Выходы: mirrors_cache, subdomains_cache, findings (склейка), xlsx.
Алгоритм: §17.5–17.6 (redirect/hash/robots; crt.sh CT + DNS).
Кредиты: 0.1/проверка. UI: /tools. Отчёт: аудит техника. Тесты: IDN/PSL, CT фикстуры.
#### F-T2-16 Доп. аудит-категории (WCAG / perf-score / hreflang)
Назначение: статический WCAG (14 правил, без contrast честно), per-page perf без PSI, hreflang.
Входы: краул run.
Выходы: findings категории a11y/perf/hreflang, scores.
Алгоритм: порт Serpent правила/формулы.
Кредиты: 0 (по evidence). UI: аудит tabs. Отчёт: аудит. Тесты: фикстуры, honest no-contrast.
#### F-T2-17 Фильтры Яндекса (панель признаков)
Назначение: признаки Баден-Баден/переоптимизации/АГС/выпадения — не диагноз.
Входы: проект, URL опц., период.
Выходы: filter_checks (signals, verdict «признаки X», confidence, baseline), TO DO.
Алгоритм: §17.4 (порог трафика, база 4 нед/YoY, веса, дедуп 7д).
Кредиты: 0 по данным; SERP если проверка выпадения. UI: проект→Санкции. Отчёт: Мониторинг.
Тесты: малый трафик gate, ложные срабатывания, confidence.
#### F-T2-18 Нейро-проверка (spot-check)
Назначение: разовая проверка появляемости сайта/бренда в нейроответах.
Входы: prompt_set или список промптов ≤20, движки (6), регион, язык, сессии.
Выходы: ai_checks, метрики spot, отчёт.
Алгоритм: §13.3–13.4; evidence; детерминированное извлечение; LLM опц. sentiment.
Кредиты: 2/проверка + LLM опц. Лимиты: ≤20/запуск/движок, pacing, квоты.
Ошибки: login_required/captcha → пауза+уведомление+таймаут; no_answer → честно.
UI: /tools + проект→Нейро. Отчёт: Нейро-видимость.
Тесты: парсеры per-engine фикстуры, session-health, no-simulation.
#### F-T2-19 Нейро-мониторинг и аналитика базы
Назначение: регулярные проверки + накопленная база + метрики/динамика/GEO Rank.
Входы: проект, prompt_set, движки, расписание (weekly default), регион/язык.
Выходы: ai_checks (база), neuro_metrics_daily, scores(neuro), графики, отчёт.
Алгоритм: croner neuro_check → neuro_aggregate → §13.5 метрики (пометка «наша база, N»);
  geo_rank 180д relative max; динамика; per-engine breakdown; fanout где показан (experimental).
Кредиты: по проверкам. Лимиты: дневные per-engine.
Ошибки: движок недоступен → «н/д» по нему, остальные продолжаются.
UI: проект→Нейро (дашборд, промпты, история, сессии, динамика).
Отчёт: Нейро-видимость + секция Мониторинг.
Тесты: агрегаты golden, база growth, honest labels, drift canary.
#### F-T2-20 Мониторинг (сценарий)
Назначение: регулярная сводка проекта: позиции(TopVisor), нейро, индексация, трафик, конкуренты, фильтры.
Входы: проект, расписание, период.
Выходы: pipeline run, снапшот, отчёт «Мониторинг», уведомления.
Алгоритм: импорт/напоминание TopVisor + neuro_check + index_check + integration_sync +
  competitor snapshot + filters → aggregate → report.
Кредиты: смета. UI: проект→Обзор/Мониторинг. Отчёт: Мониторинг docx/xlsx.
Тесты: e2e сценарий, partial degradation.
#### F-T2-21 SEO-теги по запросу
Назначение: пайплайн F-T2-02 (ТОП-URL по запросу; SERP с чекбоксом метода) → F-T1-10 (теги по полученным URL).
Входы: запрос(ы) ≤50, регион, device, engine, метод, глубина.
Выходы: таблица тегов TOP-URL + findings + xlsx.
Кредиты: SERP + 0.1/URL. Lane: по method + service.
Ошибки: капча-пауза/таймаут SERP-шага; частичный результат сохраняется.
UI: /tools «SEO-теги по запросу». Отчёт: ТОП-анализ. Тесты: e2e пайплайн, фикстуры SERP.

### T3 — бэклог (отдельное решение владельца, не в базовой оценке)
#### F-T3-01 Яндекс Директ: прогноз бюджета / подбор слов
Назначение: частоты/прогноз/подбор через API Директа (аккаунт рекламодателя появится позже).
Входы: проект, фразы, регион, тип прогноза.
Выходы: wordstat_results(source direct) / прогноз jsonb.
Алгоритм: spike (сервисы/методы API, требования доступа, квоты units); OAuth того же Яндекс-аккаунта;
  DirectProvider порт. До spike — не реализовывать.
Кредиты: по квотам API. UI: /tools + Семантика. Отчёт: Семантика.
Статус: ждёт аккаунт + spike.
#### F-T3-02 Семантические эмбеддинги
Назначение: смысловая близость страниц/запросов (каннибализация глубже, semantic search).
Входы: корпус краула/фразы.
Выходы: embedding_vectors, similarity, кластеры.
Алгоритм: EmbeddingProvider облачный бесплатный тариф (Jina/HF/Cloudflare/OpenCode — spike);
  pgvector опция; без локальных моделей.
Кредиты: по тарифу. Статус: опция.
#### F-T3-03 LLM-контент и GEO-материалы
Назначение: SEO-статьи, темы, промпты для GEO, материалы для GEO (порт навыков seo-articles/seo-topics).
Входы: бренд/тема/регион/семядро/промпты.
Выходы: текст/список тем/промпты/материал .docx.
Алгоритм: LLM-рубрики + Wordstat опц.; версии промптов; кэш.
Кредиты: LLM+Wordstat. UI: /tools. Отчёт: контент/GEO.
#### F-T3-04 Agent-чат по данным проекта
Назначение: read-only чат с данными проекта через opencode-bridge.
Входы: вопрос, project_id.
Выходы: ответ со ссылками на данные.
Алгоритм: retrieval по данным проекта → LLM; деструктивные действия только с подтверждением.
Кредиты: LLM. UI: проект→Чат.
#### F-T3-05 Прочее (по решению)
PDF-отчёты (print CSS); Web Push/email уведомления; автоимпорт TopVisor (API/папка);
ПФ-аудит Метрики; анализ рекламных блоков Директа в SERP; LanguageTool орфография;
эмоджи сниппетов / QR / синтаксический разбор. Каждое — отдельная карточка перед реализацией.

## 16. Сценарии, проекты, TO DO, конкуренты
16.1 Сценарии: Быстрый аудит (T1), Семантика (подсказки+Wordstat+лемма-группировка+опц. ТОП),
     Полная диагностика (T2), Мониторинг (T2), Конкуренты (T2), Нейро-мониторинг (T2).
     Пайплайн = шаблон в packages/tools, pipeline_orchestrator ставит unit-джобы с depends_on,
     резерв общий per-run, отмена каскадная.
16.2 Проект: вкладки Обзор(дашборд), Аудиты, Семантика, Позиции, Конкуренты, Индексация, Нейро,
     TO DO, Отчёты, Настройки. url_groups, keyword_targets, project_events (аннотации правок на таймлайне),
     project_snapshots (positions+traffic+ИКС+index+SoV+neuro на дату) и сравнение.
     Графики: позиции + трафик + события + маркеры смены ruleset/scoring на одной оси.
     Result-tabs аудита: Pages/Links/Issues/Redirects/Images/Duplicates/Sitemap/Directives/Hreflang/
     Security/A11y/Perf — server-side пагинация, пресеты, поиск, сортировка, bulk-export, URL-state.
16.3 TO DO: источники findings/query_analysis/positions/filters/GEO-AEO/competitor gaps.
     impact/effort из реестра правил (дефолты), severity floor; переопределение через версионированный
     scoring_config.rule_impact. Приоритет = 10×(0.65×impact+0.35×(11−effort)).
     Агрегация: одна задача на (rule_id+scope), scope site|url_group|page (дефолт site со списком affected).
     Дедуп task_key hash; повторные прогоны обновляют, не плодят.
     Lifecycle: open→in_progress→done|ignored; finding исчез в сопоставимом прогоне → resolved_auto;
     регресс → reopen; ignored persists с причиной. assignee/due опц.
     Дайджест weekly в UI + виджет; секция «Приоритетные задачи» в отчётах.
16.4 Конкуренты: §12 (TopVisor если есть) + §17.14 discovery; кандидаты подтверждает человек;
     автотрекинг запрещён; агрегаторы отдельной группой; SoV история.

## 17. Алгоритмы и скоры (детерминированные, фикстуры, веса в scoring_config версионируются)
17.1 Кластеризация по ТОП: TOP-10 per фраза; soft union-find пересечение ≥ порога (3); hard + общий главный
     URL; лидер макс частота; reuse кэш/TopVisor ТОП; partial → unclustered bucket + дозаполнить.
17.2 Геозависимость: TOP-10 ≥2 региона, overlap=|∩|/10; <0.3 гео, 0.3–0.7 слабый, >0.7 независимый;
     локализация: карты/организации/локальные домены.
17.3 Коммерциализация 0–100: доля коммерц-сигналов TOP + ads; интент правила-маркеры + LLM-fallback;
     тип сайта эвристики+словарь+LLM-fallback+ручное переопределение.
17.4 Фильтры: панель признаков (ББ текст, переоптимизация плотность vs ТОП, падение трафика, выпадение
     по title/уникальной подстроке, ИКС=0, падение показов). База: медиана 4 недель по дням недели,
     YoY при ≥12 мес. Порог ≥100 визитов/нед из Яндекса. confidence = нормированная взвешенная сумма.
     Вердикт «признаки X (уверенность N%)», не «фильтр применён». Дедуп 7д.
17.5 Зеркала: http/https×www/non-www redirect+hash+robots/sitemap; свои — Вебмастер главное зеркало.
17.6 Поддомены: crt.sh CT → дедуп → DNS → опц. индекс; без брутфорса; кэш/backoff/fallback.
17.7 ТЗ копирайтинг: TOP-10 → краул → корпус лемм; tf-idf; термины у ≥40% TOP и недоиспользованы у нас;
     объём медиана TOP ±20%; структура H2 у ≥30% TOP кластер по леммам; подсветки из сниппетов; LLM→docx.
17.8 Семантика конкурента: краул ≤500 → ngrams title/H1/анкоры → кандидаты → Wordstat → TOP опц.
17.9 GEO Rank: своя база ai_checks 180д, частота цитирования домена relative max → 0–100,
     пометка «по нашей базе (N)».
17.10 Fan-out: извлечь поисковые запросы из нейроответа где показаны; не показаны → пусто.
17.11 Текстовые метрики: символы с/без пробелов, слова, предложения, ср. длина; частотность лемм;
     классическая тошнота=f_max; академическая=sqrt(f_max); водность=доля стоп-слов; заспамленность=
     доля повторных лемм сверх нормы; внутренняя уникальность шинглы 3–5 + Jaccard vs свой корпус.
     Формулы зафиксировать + тесты + калибровка с владельцем (spike).
17.12 Релевантность зон: распределение запроса/лемм title/H1/H2/body/анкоры vs эталон/медиана ТОП.
17.13 Оценка оптимизации: правила + vs медиана ТОП + per-page скор + LLM опц.
17.14 Конкуренты/SoV: нормализация PSL/IDN/зеркала; источники manual/serp_discovery/real_queries/topvisor;
     queries_seen, top3/10/50, V(d)=Σ(freq_q×w(pos)), w=1/log2(pos+1) (альтернатива CTR-кривая),
     SoV=V/ΣV, closeness=Jaccard(Q_us,Q_comp), co_visibility, site_type, direct_competitor=commercial
     И closeness≥0.15; порог кандидата queries_seen≥2; подтверждение человеком.
     Нет частот → вес=1 + пометка. Нет конкурентов в TopVisor → discovery/ручной.
17.15 Каннибализация: >1 наш URL в TOP по запросу; смена ranking_url ≥3 снятий; кластер >1 target.
17.16 Перелинковка: PageRank link equity + orphans + анкор-распределение → рекомендации.
17.17 SEO-скор: coverage_r=affected/crawlable; penalty_r=w_r×min(1,coverage_r/target_r),
     w={30 critical,10 warning,2 info}, target_r дефолт 0.10 per-rule; score=max(0,round(100−Σpenalty));
     breakdown в scores; сопоставимость между сайтами; версия в манифесте; история аннотируется.
17.18 AEO: 6 столпов веса 20/20/15/15/15/15 (донор aeo-score.ts:5-18); spike извлечь состав →
     измеримые подпроверки; если не подходит — черновой набор (schema, Q&A, цитируемость/атрибуция,
     сущностная ясность, доступ AI-ботам, фактическая плотность) согласовать. Композиция 0..1→веса→0..100.
17.19 GEO-скор: подпроверки §20 (llms.txt, AI-доступ, schema, answer-ready, citation, entities),
     веса geo_weights; per-page + агрегат медиана топ-страниц по link equity.
17.20 Нейро-метрики: §13.5, веса neuro_weights, breakdown, honest labels.
17.21 Лексическая близость: TF-IDF cosine, simhash (~90% near-dup), шинглы Jaccard, пересечение лемм.
17.22 Версионирование правил: правило = модуль packages/core/rules/<rule_id>.ts с метаданными
     {id, impl_version, params, severity, impact, effort, deps: string[]}. deps — явно объявленные
     shared-модули, влияющие на поведение. source_hash = sha256(содержимое модуля правила).
     Транзитивный авто-хэш НЕ используется.
     core_helpers_version — единая версия shared-хелперов packages/core/helpers (ручной bump).
     build:manifest (Node, без bundler/metafile): rules-manifest.json = {core_helpers_version,
     shared_reachable_hash, rules: sorted[{id, impl_version, params, severity, impact, effort, deps,
     source_hash}]}; shared_reachable_hash = hash(содержимое всех модулей packages/shared, достижимых
     из helpers по import-graph; type-only imports НЕ учитываются).
     ruleset_version = sha256(stable_stringify(rules-manifest)).
     Сборка: tsc для типов + скрипт pnpm --filter @seo/core build:manifest, запускается до build/start;
     манифест коммитится.
     CI-gates: (1) source_hash изменился без bump impl_version → fail;
     (2) файл в helpers изменился без bump core_helpers_version → fail;
     (3) shared_reachable_hash изменился без bump core_helpers_version → fail;
     (4) rules-manifest.json не соответствует исходникам → fail;
     (5) import-graph rules → shared запрещён (правила импортируют ТОЛЬКО helpers).
     Изменение shared/helpers меняет ruleset_version глобально → маркер истории по config_versions.active_from,
     сопоставимость прогонов — по §7.5.

## 18. RU-корректность
18.1 Charset детект (CP1251/UTF-8, iconv-lite) → UTF-8 до парсинга/метрик.
18.2 IDN .рф/punycode; дедуп IDN/ASCII.
18.3 PSL registrable domain (psl_sync, версия в манифесте); тесты .рф/многочастные.
18.4 Yandex robots: Clean-param, Crawl-delay, Sitemap; Host устарел — не флагать; UA Yandex/YandexBot/Googlebot.
18.5 URL-нормализация (версия): trailing slash, lowercase host, default ports, fragment drop,
     param-stripping (utm_*, fbclid, gclid, yclid, _openstat, from, ref...), canonical-дедуп.
18.6 Crawl scope: домен(опц. поддомены)|поддомен|папка|URL-list; include/exclude regex; лимиты.
18.7 JS-рендер эвристика: static text <500 символов ИЛИ app-root маркеры И static/rendered ratio<0.5
     на выборке 5 стр.; cap ≤20% run или per-project render-all; rendered flag.
18.8 Регионы: regions (Яндекс lr, Google geotargets CSV), админ-редактируемый.
18.9 SERP-фичи/колдунщики: §11.6.
18.10 AI-боты: dictionaries.ai_bots (community ai-robots.txt, spike).
18.11 Schema.org валидаторы per-тип (Product/Offer/AggregateRating, Organization, BreadcrumbList,
     FAQPage, Article) по rich results; порт claude-seo + AutoSEO; версия.

## 19. Лемматизация (spike F3)
TS на OpenCorpora + суффиксные правила; ≥95% на 200 фраз (эталон владельца).
Не достигнуто → изолированный pymorphy3-сайдкар за job-контрактом (единственное исключение TS-only,
по согласованию). LLM не использовать.

## 20. GEO/AEO on-site
llms.txt (структура+покрытие линков краулом), robots AI-ботов, schema-валидация, Q&A/FAQ/answer-ready
пассажи, цитируемость (автор/даты/источники), сущностная ясность, детерминированный brand-match.
Скоры §17.18–17.19. Нейро-видимость §13. Опция: анализатор access-логов → визиты AI-краулеров
(локально, только bot-hits, §8). Без симуляции упоминаний.

## 21. Навыки
Из seo-center переносим 24 навыка (smm-groups вне скоупа — соцсети). F4 триаж:
{skill_id, тип deterministic_rules|llm_rubric|report_section|data_collector, волна 1|2, зависимости}.
Волна 1: 8–12 критичных (утверждает владелец). SKILL.md — git-managed источник; детерминированное →
правила core; оценочное → версионированные рубрики. Каждый перенесённый: тест на эталонном сайте +
сравнение со старым результатом, расхождения объяснить.

## 22. Доноры
Лицензии: AutoSEO MIT+NOTICE (plugins/autoseo/NOTICE.md, адаптация open-seo); Krawlify MIT;
claude-seo MIT; Serpent MIT. Пин SHA, сверка HEAD, атрибуция.
### AutoSEO — github.com/codextde/autoseo
Взять: UI-слой shadcn/Tailwind v4/layout/таблицы/фильтры/графики/админ-паттерны; safe-fetch.ts:19-152;
url-policy.ts:8-179; crawl-throttle.ts; auth/crypto.ts:37-52; effective-access.ts:173-177;
project-access.ts:76-102; jobs/queue.ts:81-105,129-139; settings/registry.ts:81-170,273-311;
audit-crawler/registry.ts:50-296; aeo-score.ts:5-18 (spike состав); scoring.ts:13-17 (+impact/effort);
brand-match.ts:1-11; llm-pass.ts:8-67; croner; first-run setup-code; парольные share-ссылки (F6).
Критично не брать: dataforseo/client; ai/engines/simulated.ts; jobs/worker.ts (in-process);
api/plugin.ts runtime; схему без RLS как образец.
### Krawlify — github.com/kamenarov/krawlify-app
Взять: parse.ts:40-133; url.ts:12-72; sitemap.ts:43-132; robots.ts:9-46 (fail-closed+Yandex);
audit/*; jsonld.ts; finalize (inlinks/orphans/dup-rollups); persist.ts:9-71 паттерн→Drizzle;
events.ts:19-101 + ISSUE_CATEGORIES:124-147; browser.ts двухрежимная стратегия референс; result-tabs.
Критично не брать: engine.ts; BullMQ/Redis; demo-seed; CORS *; plaintext proxy creds;
robots fail-open; X-Robots-Tag=null; apiAuth без disabled-check.
### Serpent — github.com/danishashko/serpent
Взять: simhash.ts:1-66; crawl-filters.ts:7-84; llms-txt.ts; ngrams.ts; xlsx-writer (анти-formula);
soft-404/hreflang/security headers/uncrawlable links/HTML>2MB/broken links (403/429≠broken);
link equity PageRank (database.ts); comparison/diff; scheduled+auto-compare; scoping+param-strip
(crawler-orchestrator.ts); perf-score; static WCAG 14 правил; GSC merge+orphan; host-scoped auth crawl.
SERP-модуль: модель/парсеры референс. перезаудить GEO 4-axis (баг textRatio в аудите).
Критично не брать: Bright Data транспорт/Discover/cost monitor; Electron/SQLite/keytar оболочку.
### claude-seo — github.com/AgricIDaniel/claude-seo
Взять портом в TS: url_safety.py (validate_url_strict+pinned helpers); page_checks.py;
schema_ecommerce_validate.py; browser_proxy.py референс.
### seo-center — github.com/andreyradin2017-beep/seo-center (только донор)
Взять: lib/integrations.ts; lib/security.ts; skills/* (24); генераторы «SEO-center»;
skills/wordstat/wordstat-api.js; audit-store.ts схему (wordstatKey/wordstatFolderId:319-320);
генераторы robots/sitemap/JSON-LD.
Критично не брать: plugin/seo-ui.ts монолит; .queue.json; LLM-вызов скриптовых шагов; backup.ps1;
site_collect.py.
### Библиотеки
crawlee (respectRobotsTxtFile), better-auth, drizzle, zod, vitest, playwright, croner, docx/exceljs,
iconv-lite, psl, recharts, PM2, Caddy, restic, uptime-kuma (нативно, опц.).

## 23. Инфраструктура (нативно, ПК владельца)
23.1 Процессы: PostgreSQL служба; Caddy служба; web+service-worker службы (Windows: WinSW/NSSM;
     Linux: systemd system units); browser-worker через PM2 в интерактивной пользовательской сессии
     (Windows: Task Scheduler at-logon → pm2 resurrect; Linux: systemd user unit).
     Браузерные задачи headed в той же сессии. install-win.ps1 / install-linux.sh.
     infra/ecosystem.browser.config.cjs (один процесс browser-worker).
23.2 Доступ коллег (только браузер): 1) белый IP + Caddy + Let's Encrypt; 2) Cloudflare Tunnel
     (бесплатно, риск троттлинга в РФ); 3) Tailscale Funnel. VPN-клиенты у коллег не требуются.
23.3 Бэкапы: restic (pg_dump + evidence/reports/profiles + master-key), шифр., второй диск + off-box,
     расписание, проверка успеха → уведомление. master-key escrow offline у владельца.
     DR: восстановление на новой машине, RPO ≤24ч RTO ≤1ч, учебное в F6.
23.4 Мониторинг: /healthz /readyz; worker/browser heartbeat; Uptime Kuma нативно (опц.) → webhook
     POST /api/internal/alerts (shared secret, внутренняя сеть) → notifications admin.
     Метрики: queue depth/stuck/DLQ, disk, captcha_rate, LLM cost, crawl speed, session health → System UI.
23.5 Диск: квота evidence per-workspace/project, evidence_gc, orphan GC refcount, алерт, compression.
23.6 Миграции при старте единый runner + авто-бэкап. Версии пин; Renovate патчи ежемесячно,
     мажоры между фазами; license-CI.
23.7 TZ MSK везде; формат ru-RU.
23.8 SLOs: аудит 10k ≤60мин при concurrency 8; UI TTI <2с; SSE <1с; нейро/SERP в рамках дневных квот.
23.9 UPS рекомендация. docs/operations.md (деплой, доступ, бэкапы/escrow/DR, сессии, капча,
     мобильный IP, UA/IP, инциденты, риски) + docs/users.md.
23.10 Миграции M2/M5/M7/M11 (деструктивные) выполняются через advisory-lock:
     SELECT pg_try_advisory_lock(42424242, 1);
     если false → RAISE EXCEPTION 'Migration already in progress, abort' → ROLLBACK (не «service maintenance»);
     pre-flight: нет run в running|paused|queued, нет job в queued|running|paused;
     при нарушении → RAISE EXCEPTION 'Active runs/jobs detected, abort migration' → ROLLBACK;
     миграция;
     SELECT pg_advisory_unlock(42424242, 1).
     enqueueRun проверяет pg_try_advisory_lock: если заблокирован → честный отказ «сервис на обслуживании».
     Процедура «стоп→дренаж→миграция→старт» — опциональный fallback для ручного выполнения.

## 24. Уведомления (только UI)
Центр: колокольчик+badge, /notifications, фильтр «Требует действия», группировка по проекту,
mark-read, deep-link. Доставка SSE (NOTIFY), персистентность в БД, дедуп kind+entity+окно.
notification_rules сидируется ПОЛНОЙ матрицей при миграции. Seed (kind: окно / severity / action):
 job_completed: 0 / info / false; job_failed: 15 / critical / true; job_dead: 60 / critical / true;
 captcha_pause: 30 / critical / true; captcha_timeout: 60 / warning / true;
 session_login_required: 30 / critical / true; session_expired: 60 / critical / true;
 session_missing: 30 / critical / true;
 browser_lane_offline: 30 / critical / true; worker_down: 15 / critical / true;
 token_expiring: 1440 / critical / true; token_revoked: 1440 / critical / true; no_rights: 1440 / critical / true;
 credits_exhausted: 720 / warning / true; credits_low: 720 / info / false;
 provider_budget_80: 720 / warning / false; provider_budget_100: 720 / critical / true;
 llm_budget_exceeded: 720 / warning / false; model_unavailable: 360 / warning / true;
 model_drift: 1440 / warning / true; backup_failed: 60 / critical / true; disk_high: 360 / warning / true;
 evidence_gc_done: 1440 / info / false; evidence_missing: 1440 / info / false;
 report_ready: 0 / info / false; todo_digest_weekly: 10080 / info / false;
 positions_drop: 1440 / warning / false; traffic_drop: 1440 / warning / false;
 discovery_complete: 0 / info / false; import_done: 0 / info / false; import_errors: 60 / warning / true;
 neuro_check_done: 0 / info / false; neuro_engine_unavailable: 360 / warning / true;
 snapshot_created: 0 / info / false.
0 = без дедупа (каждое событие).
Внешние источники → internal webhook (Uptime Kuma, restic, cron-проверки) → notifications admin.
Дашборд «Требует действия» + ежедневный in-UI дайджест. Капча/сессия таймаут 12ч → честный статус.
Риск принять письменно: вне UI инцидент не увиден; митигация таймауты/дашборд/дайджест.

## 25. Admin UI
Integrations/Keys (§10): OAuth, статика masked/write-only/test-connection, multi-credential, scope,
статусы, ротация; browser_sessions статусы + обновление (создание ТОЛЬКО через Admin UI).
Привязка проекта: credential + host/counter/property, статусы прав.
LLM (§9): каталог/бейджи/enable/дефолт per-task/fallback/политика/usage.
Users: создание/блок/удаление/сброс/роли; guard себя/последнего admin; блок инвалидирует сессии/ключи;
сессии/устройства отзыв.
Credits: tool_costs, daily_limit per user/role, override, ledger.
SERP: engines, regions, method default per-engine (cloud|browser|auto), pacing, квоты, serp_enabled,
captcha_rate, ProxyConfig, мобильный IP.
Нейро: engines enable/limits/pacing/расписание, prompt_sets, sessions health, base size.
TopVisor: import_mappings пресеты, история импортов, ошибки.
Crawler defaults: UA/contact, scope, лимиты, robots, render, param-strip, auth-crawl.
Scoring/rules: версии scoring_config/ruleset (создание новой, не молчаливое), словари, регионы.
Reports/branding: ассеты «SEO-center», шаблоны git, golden.
Notifications prefs.
System/health: очередь/DLQ inspect-retry-discard, heartbeat, диск, бэкапы, бюджет, кредиты, captcha,
токены, audit-log viewer, версии/миграции.
First-run: ADMIN_EMAIL/SETUP_CODE env, код в лог, регистрация закрыта, после admin код инвалиден.
Acceptances: риски (SERP ToS, Wordstat ToS, домашний IP, Go ToS, LLM data policy, отсутствие внешних
каналов, нейро-движки ToS/login, нейро shared account, профиль шифрование) — записи с версией;
без acceptance serp/neuro flags off.
assertAcceptance(kind) — единая точка контроля в репозитории enqueueRun() и enqueueUnit(); API middleware
и UI-disable — дополнительные слои UX, не замена проверки. F6: DB-trigger на INSERT INTO jobs как defense-in-depth.

## 26. Фазы и оценки
F0 Фундамент 2–3: монорепо, CI, нативный install (PG/Caddy/PM2), Drizzle-схема, better-auth+bootstrap,
UI-каркас ru, доноры пин+NOTICE, спайки (Go models, Yandex Cloud триал, канал доступа), seed
regions/dictionaries/PSL, restic+escrow.
Приёмка: HTTPS-деплой логин, CI зелёный, миграция, NOTICE, спайк-отчёты.
F1 Шасси 3–4: очередь/локи/reclaim/DLQ/graceful, worker, Zod v1, SSE+notifications+webhook+дедуп,
credentials AES+key_version, fail-closed+кросс-тесты, audit-log, rate limits, кредиты резерв/возврат/ledger,
user-management, redaction, import-safety, health.
Приёмка: джоба цикл с ретраями/reclaim/DLQ; изоляция; секреты не в ответах; кредиты гонки/падение.
F2a crawler-core 2–3: Crawlee/fetcher, SSRF для всех outbound, charset/IDN/PSL/URL-нормализация
(версия), evidence CAS+redaction, single-URL checks engine, sitemap-парсер, per-origin throttle, чекпоинт.
Приёмка: single-URL fetch работает, SSRF-тесты, charset/IDN/PSL, evidence CAS.
F2b audit-domain 2–3 (+1–2 рендер-опция): реестр правил+impact/effort, скоры §17.17+breakdown,
finalize (inlinks/orphans/dups), simhash, a11y/perf/hreflang/link-equity, result-tabs, краул-регрессия,
auth-crawl, JS-рендер эвристика.
Приёмка: 10k воспроизводим; рестарт не теряет; robots fail-closed; скор breakdown; CP1251/IDN.
F3-noncrawl 3–4 (параллелен F2b ПОСЛЕ F2a): интеграции/OAuth/binding/синки, TopVisor импорт-маппер,
lemma-spike, центр уведомлений, Admin Integrations, url_groups/project_events CRUD, export/delete project.
F3-crawl 3–4 (требует F2a+F2b): T1 краул-зависимые функции (F-T1-11, F-T1-14, опции-надстройки 08/13/16
требующие корпуса краула), отчёты «SEO-center» v1 (golden), быстрый аудит.
Приёмка F3 (= F3-noncrawl + F3-crawl) — только после F2b. Первый релиз = конец F3.
F4 Навыки+LLM+TO DO+каталог 4–6: триаж 24 (волна1 8–12); каталог/политика/UI per-task/fallback/usage;
адаптеры A/B; бюджет; кэш; версии; отбор evidence; prompt-injection defense; eval-harness;
волна1; LLM-нарратив; TO DO lifecycle; diff+сопоставимость; drift.
Приёмка: Zod; повтор без LLM; бюджет→fact-only; навыки сравнены; A↔B конфигом; TO DO dedup/auto-resolve.
F5 GEO/AEO+нейро v1 4–5: on-site GEO/AEO (§20, скоры, spike столпов); нейро Яндекс+AI Overview
(сессии, парсеры, фикстуры, проверки, база, метрики, отчёт); access-log опция; волна2 навыков.
Приёмка: скоры breakdown воспроизводимы; нейро-метрики honest labels; сессии health; no simulation.
F5b SERP point+конкуренты+T2+нейро extended 6–8: спайки (Search API v2, suggest, ИКС, GSC квоты,
нейро ChatGPT/Perplexity/DeepSeek/Qwen entry points); SerpProvider+парсеры+canary; method checkbox;
pacing/капча/кредиты; T2 функции (§15): точечные позиции, ТОП/сниппеты, ТОП-анализ, конкуренты/discovery/
SoV, индексация, кластеризация, анализ запросов, фильтры, ТЗ, зеркала/поддомены, каннибализация/
перелинковка, WCAG/perf/hreflang, HTML-ред, полная диагностика, мониторинг-сценарий, SEO-теги по запросу;
нейро extended engines + fanout experimental.
Приёмка: метод в отчёте; капча таймаут; кэш-reuse; discovery no-auto-track; фильтры признаки+порог;
ТЗ golden; нейро 6 движков сессии/парсеры/метрики.
F6 Прод+SaaS 2–3: нагрузка 10k×3+SLO; RLS; REST v1+keys(hash/scopes/disabled/rate); guest share
(пароль/срок/отзыв/аудит); DR drill ≤1ч; license/Renovate finalize; docs final.
Приёмка: восстановление ≤1ч; SLO; MCP/публичный агентный API — отдельное решение (без OAuth не делать).
Граф: F0→F1→F2a→{F2b ∥ F3-noncrawl}; F3-crawl←F2a+F2b; F4←F1+F2b+F3; F5←F4; F5b←F4+F2b;
F5 ∥ F5b; F6←F5+F5b.
ИТОГО база: 38–54 чел.-нед с буфером. Соло ≈ 9–12,5 мес. Вдвоём по критическому пути
F0(2–3)+F1(3–4)+F2a(2–3)+max(F2b,F3-noncrawl)(3–4)+F3-crawl(3–4)+F4(4–6)+max(F5,F5b)(6–8)+F6(2–3)
= 25–35 недель ≈ 6–8 мес. Первый релиз соло ≈ 4–6 мес, вдвоём ≈ 3–4 мес.
T3 бэклог 6–10 чел.-нед отдельно.

## 27. Тесты и качество
Пирамида unit/integration/e2e. Security-тесты всегда: изоляция, секреты не в ответах, SSRF, CSRF/XSS,
formula-injection export+import, prompt-injection, redaction, кредиты гонки/возврат.
Golden отчётов docx/xlsx. Фикстуры: SERP Яндекс/Google desktop/mobile + колдунщики; нейро per-engine
ответы/sources; TopVisor выгрузки (колонки/кодировки/wide/long/>100); краул Bitrix/Laravel CP1251/.рф.
Canary джобы: parser_canary (SERP+нейро) ежедневно → drift alert + процедура обновления фикстур.
LLM eval-harness: размеченный набор интент/рубрики/интерпретация/нейро-извлечение, регрессия при смене
промпта/модели. Contract-тесты: mock Яндекс/GSC/PSI/Wordstat/Search API/TopVisor import.
CI gates: typecheck/lint/test/gitleaks/license; coverage порог security/access/credits; import-graph
(rules → helpers только, не shared напрямую).

## 28. Запреты
1. Не форкать AutoSEO; не тащить платные data-API и симулированные данные.
2. Не Redis/K8s/микросервисы при 5–10 пользователях.
3. Не кастомные роли/биллинг сейчас; RLS F6.
4. Не LLM для фактов; не LLM без Zod/кэша/версий; не LLM для лемм.
5. Не хардкод моделей; не клиентские данные в training-модели без opt-in+подтверждения+аудита.
6. Не секреты в ответах/plaintext/evidence/логах.
7. Не robots fail-open; не без общего throttle/контактного UA.
8. Не симулировать нейро-упоминания; не обещать realtime всего рынка; GEO Rank только «наша база».
9. Не все навыки до первого релиза; T1≤22, T2≤21, остальное бэклог.
10. Не триал без fallback; капча → пауза/таймаут/деградация, не обход любой ценой.
11. Не ПДн/куки/сырые логи в LLM.
12. Не публичный MCP без OAuth.
13. Не мажоры посреди фазы.
14. Не игнорировать SPOF ПК: бэкапы/escrow/мониторинг/restart.
15. Не публичные бесплатные прокси; не auth-сессии через прокси.
16. Не «фильтр применён»; не сигналы на малом трафике без порога.
17. Не внешняя уникальность/AI-детектор/бэклинки/ПФ конкурентов как достоверные.
18. Не image/video-gen; не локальные модели.
19. Не тихий обход кредитов; XLSX без формул.
20. Не Google Indexing API универсальный; не IndexNow без key на домене.
21. Не автотрекинг конкурентов; не агрегаторы как прямые; не registrable domain без PSL;
    не discovery без сметы при новых SERP.
22. Не молчаливая смена scoring; не дубли TO DO/расписаний.
23. Не капча-пауза без таймаута; не внешние каналы уведомлений.
24. Не позиция по фичам (только organic); не not_found→0/100.
25. Не смешивать типы частот/источники без пометки.
26. Не массовый собственный съём позиций (TopVisor — основной).
27. Не запускать F3-crawl до F2b.
28. Не исполнять Playwright в service-lane.
29. Не удалять глобальные кэсы при удалении проекта, но обязательно удалять llm_cache проекта.
30. Не считать run.paused при наличии running jobs.
31. Не оставлять error_class открытым множеством.
32. Не размещать браузерные профили на нешифрованном томе без принятия риска.
33. Не считать Sov/geo_rank сопоставимыми при смене tracked_set_hash/denominator.
34. Не переиспользовать llm_cache между проектами (ключ включает project_id).
35. Не оставлять llm_cache удалённого проекта.
36. Не создавать нейро-промпты в workspace-сессии без acceptances.neuro_shared_account.
37. Не делать re-lane поставленных джоб.
38. Резолвить auto только при постановке run (один раз); не per-unit, не per-batch.
39. Не хэшировать транзитивные зависимости правил.
40. Не менять helpers без bump core_helpers_version.
41. Не создавать canonical-индекс при непройденном post-check.
42. Не стартовать browser-worker на нешифрованном томе без acceptance.
43. Не трактовать evidence_complete=false как запрет перегенерации.
44. Не создавать jobs без run_id.
45. Не использовать parent_run_id у jobs.
46. Не расширять runs.kind значением unit.
47. Не создавать сессии автоматически в enqueue.
48. Не требовать acceptance для project-scoped сессии.
49. Не освобождать резерв целиком при нетерминальных unit.
50. Не оставлять completeness неопределённым (дефолт 0).
51. Не переиспользовать render-контекст между проектами.
52. Не писать section без нормализации.
53. Не делать fan-out внутри pipeline-шаблона (pipeline_steps — таблица метаданных, не job).
54. Не вставлять >1000 unit-джоб в одной транзакции.
55. Не использовать FK на evidence_objects в report_evidence_refs.
56. Не проверять allowlist в LlmProvider (только в репозитории).
57. Не выполнять деструктивные миграции без advisory-lock.
58. Не fallback с project-scoped сессии на workspace.
59. Не учитывать type-only imports в shared_reachable_hash.
60. Не удалять коды error_classes.
61. Не хранить engine в purpose.

## 29. Риски
| Риск | Митигация | Эскалация |
| Go ToS/лимиты | кэш, батчинг, guard, адаптер B | блокировки→bridge; мало→Go Plus решение |
| Wordstat анти-бот/ToS/триал | троттлинг, сессия, dual, freq_type | стабильная капча→деградация |
| SERP ToS/домашний IP | pacing, кредиты, капча-таймаут, method checkbox, acceptance | канал/мобильный IP/приватные прокси решение |
| Нейро-движки login/ToS/drift | сессии health, малые объёмы, per-engine flag, canary, honest | отключить движок/пересмотр объёмов |
| TopVisor формат variability | универсальный маппер, пресеты, dry-run, spike примера | получить пример/уточнить колонки |
| Конец триала Cloud | fallback агенты, деградация | платный канал/урезание решение |
| Доступ из РФ | белый IP+Caddy приоритет | смена канала |
| Лемматизация качество | spike ≥95%/200, fallback | TS-only исключение согласие |
| Кластеризация кредиты | кэш, смета, partial | пересмотр порогов |
| Ложные фильтры | порог трафика, база, confidence, дедуп | калибровка |
| ИКС нестабилен | experimental, кэш, н/д | отключить |
| Model drift | sync+fallback+alert | смена дефолта |
| OAuth expiry/no_rights | refresh, статусы, skip+alert | переподключение |
| Browser contention | изоляция профилей, лимиты, приоритеты | ресурсы/разнести |
| Disk exhaustion | квоты, GC, алерт | диск/retention |
| Parser drift | canary+фикстуры | обновление вне фазы |
| master-key loss | escrow+DR drill | восстановление |
| Инцидент вне UI | таймауты, дашборд, дайджест | Web Push/email T3 решение |
| Scope creep | волны/лимиты | пересмотр |
| Донор HEAD mismatch | пин SHA, сверка | отчёт фазы |
| Рост базы меняет знаменатель geo_rank | хранить denominator, использовать citation_rate для сравнений | |
| Смена состава tracked-конкурентов ломает сопоставимость SoV | маркер tracked_set_hash | |
| Удаление проекта при активных джобах | кооперативная отмена + освобождение резервов | |
| Ленивый reset бюджетов при простое планировщика | двойной механизм (croner + ленивая проверка) | |
| Общая нейро-сессия смешивает историю клиентов | acceptances.neuro_shared_account / project-сессии | |
| Windows Home без BitLocker | VeraCrypt + ручной шаг / принятие риска | |
| Шум CI-gate смягчён явными deps и единым core_helpers_version | | |
| Chunked INSERT при сбое чанка | run failed, пользователь видит partial, не silent loss | |
| Advisory-lock блокирует enqueueRun | пользователь видит «сервис на обслуживании» | |
| Триггерная цепочка evidence | покрыть integration-тестом: GC → refs → reports | |

## 30. Definition of Done
CI зелёный (typecheck/lint/unit+integration+e2e/gitleaks/license/import-graph).
Тесты изоляции/секреты/кредиты/redaction всегда зелёные.
Каждый run манифест+воспроизводим по evidence; LLM валидирован+кэш.
Скоры breakdown+версии; история аннотирована.
TO DO dedup/auto-resolve/reopen.
Конкуренты: кэш-reuse, подтверждение человеком, метрики объяснимы.
TopVisor импорт: опциональные колонки, деградация, provenance, dry-run.
Нейро: 6 движков сессии/парсеры/метрики, honest labels, no simulation, база растёт.
NOTICE актуален; LICENSE добавлен.
Бэкап+escrow восстановление ≤1ч проверено.
docs/operations.md + docs/users.md; acceptances оформлены.
Каждая функция: смета, экспорт, история, три действия, карточка §15 реализована+тесты.

## Appendix A. Источники/endpoint'ы (spike)
TopVisor: экспорт CSV/XLSX (примера нет — универсальный маппер), API (T3 spike).
Подсказки: suggest.yandex.ru/suggest-ya.cgi, suggestqueries.google.com/complete/search?client=firefox.
Yandex Search API v2 (Cloud, платно, триал) — квоты/цена/наличие нейро-блока в ответе.
Яндекс.XML закрыт с 11.2023 — не использовать.
ИКС: счётчик/Вебмастер — experimental spike.
GSC URL Inspection / Вебмастер / Метрика API — квоты.
PSI/CrUX — keyless/ключ.
IndexNow — key на домене; Google Indexing API — jobPosting/livestream.
crt.sh / Cert Spotter; Wayback CDX; WHOIS per-TLD.
OpenCorpora; Public Suffix List; Google geotargets CSV; Яндекс lr.
ai-robots.txt community.
Нейро entry points: Яндекс Нейро (выдача+страница), Google AI Overview (выдача), chatgpt.com,
perplexity.ai, chat.deepseek.com, chat.qwen.ai — актуальность/параметры/сессии spike.
Embeddings free tier: Jina/HF/Cloudflare/OpenCode — spike (T3).
Яндекс Директ API: сервисы/методы прогноза/подбора, требования доступа, квоты — spike (T3).
LanguageTool self-host — опция.

## Appendix B. Ссылки
Доноры: github.com/codextde/autoseo · github.com/kamenarov/krawlify-app ·
github.com/danishashko/serpent · github.com/AgricIDaniel/claude-seo ·
github.com/andreyradin2017-beep/seo-center
OpenCode: opencode.ai/docs/console/go/ · /docs/console/api/inference/ ·
/inference/go/v1/models · /inference/v1/models
Yandex: yandex.cloud/ru/services/search-api · yandex.ru/support/webmaster/ru/site-quality-index
TopVisor: документация/экспорт/API — уточнить у владельца (пример выгрузки нужен для пресетов).
Ориентир: tools.pixelplus.ru/tools/ · /faq/
Crawlee: crawlee.dev · llmstxt.org · Public Suffix List (Mozilla)

## Appendix C. Спики (go/no-go до зависимой реализации)
1. TopVisor: получить пример выгрузки → точные пресеты маппера; API доступ/методы/квоты (T3).
2. Go models API: фактические поля метаданных; трансляция API-семейств.
3. Yandex Cloud триал: Wordstat + Search API v2 квоты/цена; наличие нейро-блока в Search API ответе.
4. Нейро-движки: entry points, логин/сессии, парсеры ответов/sources, видимость fanout, лимиты, ToS.
5. suggest-endpoint'ы: актуальность/параметры/лимиты.
6. Лемматизация ≥95%/200.
7. ИКС метод.
8. GSC Inspection / Вебмастер / Метрика квоты; OAuth scopes/приложения.
9. AEO-столпы донора → измеримые подпроверки.
10. Serpent GEO 4-axis перезаудит (textRatio).
11. Текстовые метрики формулы + калибровка.
12. Канал доступа: белый IP vs Tunnel vs Funnel из РФ.
13. SERP парсеры фикстуры Яндекс/Google desktop/mobile + колдунщики.
14. Яндекс Директ API: доступ рекламодателя, сервисы/методы, квоты (T3).
15. Embeddings provider бесплатный тариф (T3).
16. checkVolumeEncryption на целевой ОС владельца.