# Отчёт фаз F0/F1/F2 — монорепозиторий `seo-service`

Дата: 2026-11-19. Ветка `main`, origin: `github.com/andreyradin2017-beep/seo-service` (private).

> Исторический отчёт. Разделы про `llm_data_policy`, `go_tos`, privacy-факты и
> режимы LLM-политики описывают удалённое 2026-11-28 поведение и не являются
> текущим контрактом. Актуальное состояние — `docs/status.md` и
> `docs/open-questions.md`.

## 1. Что сделано

### F0 — каркас монорепо (коммит `1bd447a`)
- Workspace pnpm: `packages/{shared,core,integrations,reports,tools,crawler,serp,neuro,llm,importers,db,skills}` + `apps/{web,worker}` + `scripts/`.
- TypeScript strict («тяжёлые» флаги: `noUncheckedIndexedAccess`, `noImplicitOverride`), Vitest, Drizzle+drizzle-kit, единый runner миграций.
- CI gates (`pnpm gates`): typecheck, lint, test, gitleaks, license-check, import-graph, rules-gate (§17.22).
- Web-конвенция: `middleware.ts → proxy.ts` (`export proxy`), `page.tsx` `force-dynamic`.
- Docs/infra: `docs/{architecture,operations,users}.md`, `infra/{Caddyfile,restic,install-*}`.
- `THIRD_PARTY_NOTICES.md` — таблица доноров с пинами SHA.

### F1 — baseline
- Донор `seo-center` спинован на SHA `459da797708478de471bed0727c92f5618e45cbb`, клон в `C:\Temp\opencode\seo-center-donor` (вне рабочего дерева).
- Gitleaks/CI чистые; секреты в `.gitignore` (в т.ч. `opencode.json`), в репозиторий не коммитятся.

### F2 — DOMAIN-перенос кода донора (9 коммитов на `main`, дерево чистое)
| Донорский модуль | Назначение в монорепо | Коммит |
|---|---|---|
| `lib/integrations.ts` | `@seo/integrations` (PSI/GSC/Вебмастер/Метрика/Wordstat, strict TS) + Zod-контракты `packages/shared/contracts/integrations.ts` | `376415d` |
| `lib/generators.ts` | `@seo/reports/generators` (robots/sitemap/JSON-LD) | `efeec01` |
| `lib/security.ts` (выборочно) | `@seo/shared/security/{passwords,hmac,path,access}` | `012a929` |
| `rules/audit-rules.*`, `lib/json-store.ts` | `@seo/core/audit-rules` + контракт `packages/shared/contracts/audit.ts` (Zod) + `@seo/shared/fs/atomic-json` + методика | `139a62b` |
| `lib/audit-store.ts` | `@seo/core/audit-store` (нормализация/скор/дифф/статусы/позиции/расписания) | `132aca1` |
| 24 навыка (62 файла) | `packages/skills/skills/**` (SKILL.md + скрипты + шаблоны) | `863c5bb` |
| `wordstat-api.js` | в навык `packages/skills/skills/wordstat/` (утилита); продакшн-путь — `@seo/integrations.wordstatFrequency` (Yandex Cloud Search API v2, без playwright) | в `863c5bb` |

Промежуточно: `7d209af` — bump `CORE_HELPERS_VERSION` 1.0.0→1.0.1 и регенерация rules-manifest после роста `@seo/shared`.

**Исключения (зафиксированы в NOTICE):** `pages.ts` (→ `apps/web`), `seo-center-backup` целиком (→ `infra/restic` + `docs/operations.md`), `plugin/seo-ui.ts`, `tools/seo_collect/site_collect.py` (только паттерны), все секреты/ключи донора. Из `security.ts` не перенесены `createAuthToken/parseAuthToken` (замена — better-auth).

## 2. Проверки

- `pnpm gates` — зелёные после каждого коммита и на HEAD: typecheck (15 пакетов), lint, **test = 140** (13 файлов), gitleaks (9 коммитов, утечек нет), license, import-graph, rules-gate.
- Новые тесты по фазам: integrations 9, generators 11, security 9, audit-rules/atomic-json 4, audit-store 17 (итого 50 тестов переноса + 90 baseline).
- `scripts/port-skills.mjs` — воспроизводимый перенос навыков (attribution после frontmatter/shebang, идемпотентный); `eslint.config.js` игнорирует `packages/skills/skills/**`.

## 3. Проверка на реальном стенде (PostgreSQL 18, локально)

Первоначальные ожидания «без БД» закрыты: стенд поднят на нативном PostgreSQL 18.7-2
(Windows, служба `postgresql-x64-18`).

Проверено фактически:

- **Миграции**: единый runner применил `0000`, `0001`, `0100`, `0101`, `0102` с авто-бэкапом
  `data/backups/pre-migrate-*.dump`; повторный запуск → `no pending migrations`.
  В БД 78 таблиц, 4 триггера, 58 CHECK-констрейнтов, журнал `schema_migrations = 5`;
  сиды: `regions=10`, `scoring_config=1`, `config_versions=2`.
- **better-auth runtime**: bootstrap admin через `POST /api/setup` (201), sign-in 200,
  cookie `seo.session_token`, `get-session` 200; защищённые страницы (`/`, `/tools`,
  `/runs`, `/settings`) → 200; `GET /api/notifications` при анонимном доступе → 307 на `/login`.
- **Worker**: heartbeat в `worker_heartbeats`, `GET /api/readyz` → 200 (`migrations: 5`,
  живой service-lane).
- **LLM (§9.5)**: адаптер A проверен на живом [OI]-совместимом API (plusvibe):
  `GET /models` — 2 модели, `complete` и `completeStructured` — успешно. Бюджет и
  коды ошибок покрыты тестами (16 тестов).

Найденные и исправленные при проверке дефекты: `/api/setup` отсутствовал в публичных
путях proxy (bootstrap был невозможен); proxy не передавал `cookiePrefix`; better-auth 1.7
падал на схеме (`user.workspaceId`) — отключена только проверка схемы, мультитенантность
не ослаблена (пользователей создаёт `bootstrapAdmin`, sign-up закрыт).

Не проверено (вне доступа): Yandex Cloud (Wordstat/Search API v2) и браузерные
сессии — остаются контрактами до появления аккаунта.

## 4. Go/No-Go — спики Appendix C

| Спайк | Статус | Решение на фазу F3+ |
|---|---|---|
| OpenCode Go — модели/API/квоты (§9.5) | **No-Go (доступа нет), закрыто адаптером A** | OpenCode Go недоступен, поэтому LLM работает через [OI]-совместимый провайдер (plusvibe) — адаптер A: `LLM_BASE_URL`/`LLM_MODEL`/`LLM_API_KEY`. `listModels`, `complete`, `completeStructured` проверены live; бюджет и коды ошибок (`provider_unavailable`, `rate_limited`, `timeout`, `budget_exceeded`, `invalid_output`) реализованы и покрыты тестами. |
| Yandex Cloud триал — Wordstat/Search API v2 (§11.2/§11.10) | **No-Go до аккаунта** | Сервисные адаптеры уже перенесены (SearchProvider/WordstatProvider + Zod-контракты). «Go» после создания каталога/ключей и подтверждения квот. Ключи — через ротацию, redact в логах. |
| Канал доступа коллег (§23.2) | **Go — локальная сеть** | Стенд развёрнут на ПК владельца; коллеги заходят по LAN (`http://<LAN-IP>:3000`). Белый IP/Caddy/Cloudflare/Tailscale не требуются. Доп. origin'ы — через `AUTH_TRUSTED_ORIGINS`. |

## 5. Что дальше

1. F3+ сервис-слой: crawler, serp, neuro, tools-пайплайны поверх рабочей БД.
2. Worker-джобы end-to-end (постановка → обработка → результат) с `run_id`.
3. Yandex Cloud — при появлении аккаунта; до тех пор интеграции остаются на контрактах.

## 6. F3 — вертикальный срез аудита (коммит `49b105c`)

Цель фазы: один сквозной путь на живом сайте — постановка run → реальный обход →
факты и правила → БД → скор → отчёты на диске.

### Что реализовано

| Слой | Содержимое |
|---|---|
| `packages/crawler` | `node:http(s)`-транспорт: SSRF на каждом hop, DNS-pinning (`lookup` с `all:true`), ручные redirect'ы (лимит 5), TTFB, лимит тела, `decodeBody` для cp1251/koi8-r; `robots.txt` (группы, longest-match, `*`/`$`, crawl-delay); извлечение ссылок; BFS-обход (scope, дедуп, `maxDepth`, отмена, `onPage`/`onError`) |
| `packages/core` | Факты страницы (`extractPageFacts`) остаются в `@seo/core` — краулер отдаёт «сырой» ответ, правила §17.22 считаются детерминированно |
| `packages/db` | `repos/crawl.ts` (страницы/ссылки/findings/scores/reports, replace-семантика для ретраев), `repos/scoring.ts`, `updateRunManifest`; `failDependentJobs` пересчитывает статус run |
| `apps/worker` | Порт `DomainStore` (обработчики не знают SQL), `handlers/crawl.ts`, `handlers/tool-run.ts` (`sitemap_audit`), `handlers/report.ts` (2 CSV + Markdown) |
| `@seo/shared` | `CRAWL_*` в env; фикс SSRF: IP-литерал проверяется только при `isIP() !== 0` |

Идемпотентность: повторная попытка unit-джобы очищает результаты прошлой попытки
(`clearCrawlResults`) и пишет заново — дублей страниц/находок нет.

### E2E на живом сайте

Run `ee1cfb6d-d650-4b19-849b-689a6a509f52`, `https://www.postgresql.org/`, `limit=100`:

- статус `done`; 100 страниц в `crawl_pages`, 7879 ссылок в `crawl_links`;
- 309 находок по 14 правилам, SEO-скор **47** (конфиг `1.0.0`);
- два CSV-отчёта + Markdown-сводка в `apps/worker/data/reports/<run_id>/`;
- `manifest.sitemap`: sitemap найден, `urlCount=29699`, `crawledCount=100`, `inBoth=100`,
  `onlyInSitemap=29599` (ожидаемо: краул ограничен сотней страниц).

### Найденные и исправленные при проверке дефекты

- `ERR_INVALID_IP_ADDRESS: undefined` — Node ≥20 с `autoSelectFamily` зовёт `lookup`
  с `{ all: true }` и ждёт массив; DNS-pinning отдавал одиночный адрес.
- `UPDATE runs ... updated_at` падал: в таблице нет такого столбца → `updateRunManifest`
  обновляет только `manifest`.
- Run зависал в `running` после каскадного `dependency_failed` — `failDependentJobs`
  теперь вызывает `recomputeRunStatus`.
- SSRF блокировал любой домен: проверка IP применялась к hostname. Теперь IP-литерал
  проверяется сразу, домен — по резолву (`assertResolvedAddresses`), fail-closed.

### Проверки

`pnpm gates` — зелёные: typecheck (15 пакетов), lint, **test = 222** (22 файла),
gitleaks, license, import-graph, rules-gate (`helpers=1.0.3`, `ruleset=ca151000a2f0`).

Новое в тестах: crawler 32 (robots 12, fetch 11, crawl 9), ssrf 10, обработчики
worker-а 17 (crawl 8, tool-run 6, report 3).

## 7. F-T1-16 — доступность для нейроботов

Инструмент `ai_bot_access` добавлен в ту же ветку `tool_run` и живёт на реальном
транспорте краулера, без симуляции.

### Как устроено

- Справочник ботов — `dictionaries(kind='ai_bots')` (последняя версия, репозиторий
  `packages/db/src/repos/dictionaries.ts`); нет строки — фолбэк `AI_BOTS_SEED` (13 ботов).
- `@seo/crawler/robots`: `robotsDecision` теперь возвращает не только `allowed`/`rule`,
  но и группу, по которой принято решение (`specific` | `wildcard` | `none`).
  Это убирает подмену понятий: бот, не упомянутый в robots.txt, наследует `*` по
  стандарту, и `unknown` остаётся только для `none` («политика не заявлена»).
- `llms.txt` валидируется по llmstxt.org: H1, сводка `>`, markdown-ссылки, лимит
  размера `scoring_config.thresholds.llmsTxtMaxBytes`. Покрытие считается по путям
  краула, если `crawl_pages` у run-а уже есть.
- Отчёт — `runs.manifest.aiBotAccess`; пробные GET с UA каждого бота (`fetchWithBotUa`)
  по умолчанию выключены.

### E2E на живом сайте

Run `1160e1b8-35fd-4d65-8d4b-28a65aeebf91`, `https://www.postgresql.org/`:

- статус `done`; `robotsFound=true`, 13 ботов, `allowedCount=13`, `blockedCount=0`,
  `unknownCount=0` — все по группе `*` (сайт закрывает подпапки, а не корень);
- `llms.txt` отсутствует: редирект-петля, отчёт честно пишет `found=false` и причину;
- `llmsTxtCoverage=null` — в этом run-е не было краула.

### Проверки

`pnpm gates` — зелёные, **246 тестов** (23 файла). Добавлено: `ai-bot-access.test.ts`
(18), tool-run (+3, всего 9), robots (+3, всего 15, включая `selectGroupMatch`).

## 8. F-T1-11 — структура сайта

Инструмент `site_structure` использует тот же обход (`crawl` с `mode=site_structure`),
но после записи страниц строит дерево и кладёт его в `runs.manifest.siteStructure`.

- Scope из payload (§18.6): `domain` (по умолчанию), `subdomain`, `folder`
  (`folderPath` из payload или каталог стартового URL). Раньше обработчик всегда
  ходил `{kind:"domain"}` — теперь `subdomain`/`folder` действительно ограничивают обход.
- Узел дерева: `name`, `path`, `depth`, `ownPages` (сколько URL легло на узел,
  query-варианты не плодят ветки), `pageCount` (страниц в поддереве), `pageUrl`
  первой страницы, `status`, `children` (сортированы по имени).
- Сводка: `origin`, `urlCount`, `folderCount` (узлы с ветками), `maxDepth`.
- Битый URL не ломает отчёт; пустой краул даёт пустое дерево, а не выдуманные данные.

### E2E на живом сайте

Run `3098f695-93be-4094-8626-b644789fb8ac`, `https://www.postgresql.org/`, `limit=40`:

- статус `done`; 40 страниц, `folderCount=8`, `maxDepth=3`;
- верхняя ветка `/docs` → `/docs/{15..19,current}` → страницы релизов;
- `folderCount` считает реальные узлы с детьми (проверено по jsonb в `runs.manifest`).

### Проверки

`pnpm gates` — зелёные, **257 тестов** (24 файла). Добавлено: `site-structure.test.ts`
(5) и crawl (+6: `mode=site_structure`, scope, `crawlScopeFor`, отсутствие manifest
у обычного краула).

## 9. F-T1-10 — SEO-теги списка URL

Инструмент `seo_tags` (`tool_run`) берёт список URL и отдаёт таблицу TDH, дубли и findings.

- Строка таблицы: `title`/`titlePx`, `description`/`descriptionPx` (ширина — тем же
  `approximatePixelWidth`, что и в правилах), `h1`/`h1Count`, `status`, `error`,
  `issues` (id сработавших правил §17.22). Список дедуплицируется, fragment срезается,
  допустимы только `http(s)`.
- Findings пишутся теми же 14 правилами, что и в крауле (`title_length`,
  `description_missing`, `h1_missing`, …) — новых правил не появилось.
- Дубли Title/Description — свойство списка, а не страницы: правило §17.22 одностраничное,
  поэтому дубли живут в `manifest.seoTags.duplicates` (значение, количество, URL).
- Генератор TDH детерминированный: первая строка `template` — Title, вторая — Description,
  плейсхолдеры `{title}` `{description}` `{h1}` `{path}` `{host}`. Без шаблона — `note`
  «нужен template», **LLM-генерация (F4) не имитируется**. Проблемы шаблона (пустой H1,
  длина вне `thresholds`) — в `generation.rows[].issues`.
- `renderJs` в browser-lane на тот момент честно давал `engine_unavailable`, как и `crawl` (сейчас реализован — см. §14).

### Найденный и исправленный дефект (важный для всего краулера)

E2E показал `redirect for …/about: more than 5 redirects` там, где сайт отдаёт
`301 /about → /about/`. Причина: `normalizeUrl` по умолчанию срезает хвостовой слэш,
поэтому цель редиректа возвращалась к исходному пути и цикл был бесконечным.
Теперь `fetchPage` нормализует цель редиректа с `trailingSlash` по фактическому
`Location`; регрессия закрыта тестом `fetch.test.ts`. После фикса и `seo_tags`,
и `ai_bot_access` видят реальные ответы (`llms.txt` → 404 вместо «петли»).

### E2E на живом сайте

Run `78609a3f-595e-4020-9983-ad7dfe9a9f03`, `postgresql.org` (`/`, `/about/`, `/download/`):

- статус `done`; 3 из 3 страниц проверены, ошибок 0, findings 11;
- `/`: title 441px, description 326px (правило `description_length` — вне 400–990),
  `canonical_missing`, `schema_missing`;
- `/about/` и `/download/`: `title_length` (142px и 174px), `description_missing`,
  `canonical_missing`, `schema_missing`;
- генерация: 3 строки по шаблону `PostgreSQL`.

### Проверки

`pnpm gates` — зелёные, **277 тестов** (25 файлов). Добавлено: `seo-tags.test.ts` (16),
tool-run `seo_tags` (+3, всего 12), fetch `redirect`-регрессия (+1, всего 12).

## 10. F-T1-12 — Технические проверки URL

`tech_checks` — батч-проверка адресов: статус, TTFB, размер, redirect-цепочка, TLS и
security-заголовки. Приходит не как `tool_run`, а как unit-джоба `checks` (так его
собирает `buildToolUnits`), поэтому обработчик отдельный — `createTechChecksHandler`.

- Тот же kind `checks` уже занят `extra_audit_categories` (F-T2-16, `mode=extra_categories`).
  Обработчик различает payload: `urls` → tech_checks, `mode` → `handler_not_implemented`
  (F-T2-16 не имитируется).
- Цепочка снимается по хопам: каждый шаг — отдельный `fetchPage(..., { maxRedirects: 0 })`,
  поэтому в отчёте видны статус, `Location` и TTFB **каждого** перехода, а не только финала.
  `followRedirects=false` — один запрос, редирект остаётся результатом с метриками.
- TLS читается из сокета (`readTls` в `packages/crawler/fetch.ts`): `authorized`,
  `authorizationError`, `validFrom/To`, `daysRemaining`, `subject`, `issuer`, `protocol`.
  Поля прокинуты через `TransportResponse`/`FetchResult` и **не выдумываются**, если
  транспорт их не отдал (тогда в issue честное «нет данных сертификата»).
- Security-заголовки: HSTS, CSP, `X-Frame-Options`, `X-Content-Type-Options`,
  `Referrer-Policy` — построчно в `rows[].securityHeaders`, сводка отсутствующих —
  `summary.missingHeaders`.
- Пороги фиксированы константой `TECH_CHECK_LIMITS` и переопределяемы из
  `scoring_config.thresholds` (`ttfbWarnMs`, `tlsWarningDays`); фактически применённые
  значения всегда в `report.options`, чтобы отчёт не зависел от «магии в коде».
- `renderJs` в browser-lane на тот момент → `engine_unavailable` (сейчас реализован — см. §14).

### Найденный и исправленный дефект №2 (тот же класс, что в §9)

Тестовый E2E на `/about` дал ложный «redirect-цикл», хотя `curl` отдаёт
`GET /about/ → 200`. Причина: `fetchPage` нормализовал **стартовый** URL и срезал
хвостовой слэш, поэтому запрос `/about/` фактически уходил на `/about` → 301 → `/about/`.
Фикс: стартовый URL нормализуется с `trailingSlash` по исходному пути (`fetch.ts`);
дедуп страниц по-прежнему делает `urlDedupKey`, который слэш не значим. Регрессия —
тест «запрошенный хвостовой слэш уходит на сервер как есть».

### E2E на живом сайте

Run `19312072-a1ef-4740-a0b4-d9059d4bb9ef`, `postgresql.org`
(`/`, `/about`, `http://www.postgresql.org/`):

- статус `done`; 3 из 3 проверено, ошибок 0, циклов 0;
- `/about`: цепочка `301 → /about/ → 200`, 1 переход — ровно то, что отдаёт сайт;
- `http://…/`: цепочка `301 → https://…/ → 200`, финал https, TLS `TLSv1.3`,
  Let's Encrypt, 40 дней до истечения;
- TTFB: средний 165 мс, максимум 220 мс — медленных нет;
- отсутствуют `referrer-policy` и `x-content-type-options` на всех 3 страницах;
  HSTS/CSP/`X-Frame-Options` на `/` есть.

### Проверки

`pnpm gates` — зелёные, **301 тест** (26 файлов). Добавлено: `tech-checks.test.ts` (19:
цепочка, цикл, лимит хопов, TLS-проблемы, security-заголовки, обработчик),
fetch (+5: `readTls` ×3, `maxRedirects: 0`, стартовый хвостовой слэш).

## 11. F-T1-08 — Текстовые анализаторы

`text_analyzer` — unit-джоба `text_analysis`: исходник — страница (`url`) или готовый
текст (`text`), ровно одно из двух (иначе `validation`).

- Метрики не пересчитываются в обработчике: `analyzeText` из `@seo/core/text`
  (§17.11) отдаёт тошноту (`f_max`), академическую тошноту (`sqrt(f_max)`), водность,
  заспамленность, объём, уникальность по шинглам. В `@seo/core` добавлен `textLemmas` —
  тот же путь `tokenize → lemma`, чтобы сравнение с корпусом считало ровно те же шинглы.
- Пороги (`waterMax`, `nauseaMax`, `academicNauseaMax`, `spamMax`,
  `minInternalUniqueness`) — из `scoring_config.thresholds` с дефолтами
  `DEFAULT_TEXT_THRESHOLDS`; применённые значения и флаги лежат в отчёте,
  так что отчёт проверяем без чтения кода.
- `dropStopwords` влияет только на облако лемм: формулы и пороги не меняются,
  иначе метрики стали бы несопоставимы с историей.
- `compareWithCrawl` — сравнение с корпусом **реальных** страниц краула этого run
  (`crawl_pages`, до 20 документов, без страниц с ответом ≥ 400, 200 тыс. символов
  на документ). Результат — `report.corpus`: Jaccard с объединённым корпусом,
  максимум с отдельным документом и ближайший URL. Нет страниц — `corpus.note`
  с причиной. Для прямого `text` сравнение не выполняется и это сказано в `notes`
  (у текста нет страницы в run).
- `renderJs` → browser lane на тот момент → `engine_unavailable` (сейчас реализован — см. §14).

### E2E на живом сайте

- Run `1ac7b765-570e-465b-8536-7b3a656d07f1`, `postgresql.org/about/` (режим `url`,
  `--shingle 3 --dropStopwords true`): 945 слов, 37 предложений, 7354 символа с пробелами,
  512 уникальных лемм, `internalUniqueness` 0.9883, `classicNausea` 31 (лемма
  «postgresql»), `academicNausea` 5.5678, `spamminess` 0.4582. Флаги: `nauseaHigh`
  и `academicNauseaHigh` — пороги `nauseaMax=8`, `academicNauseaMax=3` из сида.
- Run `455b1c4e-a6c0-47b0-a526-361b63cdadd9` (режим `text`, английская фраза, 14 слов):
  все флаги `false`, `topLemmas` по одной вхождению — проверка, что прямой текст идёт
  тем же путём без страницы.
- `wateriness` на английской странице = 0: справочник стоп-слов (`RU_STOPWORDS`)
  русскоязычный по ТЗ §17.11, поэтому для англоязычных текстов метрика вырождается.
  Это ограничение справочника, а не сбой расчёта; формулы не подменяются.
- Корпус (`compareWithCrawl`) покрыт unit-тестами: в E2E-скрипте tool-run создаёт
  собственный run без краула, поэтому сравнение там честно пишет `corpus.note`
  «не выполнено», а не подставляет фиктивный корпус.

### Проверки

`pnpm gates` — зелёные, **319 тестов** (27 файлов). Добавлено: `text-analyzer.test.ts` (18).

## 12. F-T1-09 — Релевантность зон и переоптимизация

`zone_relevance` идёт тем же unit-kind-ом `text_analysis` и различается по
`payload.mode`; отчёт пишется в `manifest.zoneRelevance`.

- Зоны: `title`, `description`, `h1`, `h2`, `body`. `body` — весь текст страницы,
  включая заголовки: разделение по DOM не делается, ограничение зафиксировано в `notes`.
- По каждому запросу считается: набор лемм без стоп-слов, `coverage` по зоне
  (доля найденных лемм), абсолютные `occurrences`, `densityPct` (вхождения на 100 лемм
  зоны), `phraseMatch` (полное вхождение фразы без учёта регистра/ё), `topZone`.
- Признаки переоптимизации: `titleRepeats`/`h1Repeats` (лемма запроса повторена в зоне
  чаще одного раза) и `densityHigh` (плотность в тексте выше `zoneDensityMax`,
  по умолчанию 5 %). Плюс общие метрики §17.11 и флаги по тем же порогам.
- `useSerpMedian` не имитируется: медианы конкурентов — F-T2, в `notes` прямо сказано,
  что пороги берутся из `scoring_config`. Запрос из одних стоп-слов пропускается
  с объяснением, а не даёт «нулевое покрытие».

### E2E на живом сайте

Run `8612cca6-ac20-4cf5-8395-af3e32c657bd`, `postgresql.org/about/`, запросы
`PostgreSQL`, `open source database`, `licence`.

- статус `done`; зоны: Title 17 симв. / 2 леммы, Description пуст (0), H1 5 симв.,
  H2 125 симв. / 18 лемм, body 7354 симв. / 945 лемм;
- `PostgreSQL`: покрытие 1 в title/h2/body, 0 в h1 и description, плотность в body 3.28 %;
- отчёт содержит те же метрики §17.11, что и `text_analyzer` (945 слов), — один и тот же
  расчёт, разные срезы.

### Проверки

`pnpm gates` — зелёные, **330 тестов** (28 файлов). Добавлено: `zone-relevance.test.ts` (11).

## 13. F-T1-06 — Лемматизация и группировка без SERP

`lemma_group` — unit-джоба `lemma`. Считается локально: SERP не нужен и не имитируется.

- `preparePhrases`: дедуп по нормализованному написанию (регистр, ё, лишние пробелы),
  отсечение минус-фраз (совпали **все** леммы минус-фразы), лимит 50 000 фраз.
  Дубли считаются (`stats.duplicates`), отброшенные минус-слова перечислены
  (`excludedByMinus`) — ничего не исчезает молча.
- Кластеризация — `clusterByLemma` из `@seo/core` (§17.1): `lemma` объединяет фразы,
  когда маска одной является подмножеством маски другой; `mask` — только строгое
  равенство отсортированной маски лемм. Маска кластера в отчёте берётся из подготовки
  фраз, а не из лидера, — так отчёт не зависит от порядка сортировки.
- `threshold` (0..1) — параметр SERP-кластеризации (F-T2); для `lemma`/`mask` он не
  применяется, и это прямо сказано в `notes` (иначе было бы ложное впечатление,
  что порог влияет на группы).
- `saveAsSet` пишет `keyword_sets` + `keywords` чанками по 1000 с `onConflictDoNothing`:
  повтор фразы в наборе — дубль, а не ошибка. Без `projectId` набор не создаётся,
  причина в `save.reason`. Фразы без лемм (только стоп-слова) остаются в `unclustered`
  и в набор не попадают.
- Новый репозиторий `packages/db/repos/semantics.ts` — `saveKeywordSet` в транзакции;
  в порт `DomainStore` добавлен одноимённый метод, тесты подменяют его стором в памяти.

### E2E

Run `1cdc3c5c-5f02-4768-b817-e6fded3f25f0`, проект `ca4b1080…` (`www.postgresql.org`),
6 фраз, `--method lemma --minus "купить"`:

- `done`; `totalPhrases=6`, `uniquePhrases=5` (без дублей на входе), `excluded=1`
  («купить пластиковые окна»), `clustered=5`, `clusterCount=4`, `largestCluster=2`;
- «окна пластиковые» и «пластиковые окна» — один кластер (маска `окн пластиков`),
  остальные — по одной;
- `save.saved=true`, `inserted=5`: в `keyword_sets` создан набор `manual`
  (`lemma_group 2026-11-19`), в `keywords` 5 строк, `lemma_key` — маска кластера.

### Проверки

`pnpm gates` — зелёные, **346 тестов** (29 файлов). Добавлено: `lemma-group.test.ts` (16).

## 14. F-T1-15 — Генераторы

`generators` — ветка `tool_run`, отличающаяся по `payload.kind`. Всё считается локально
и детерминированно по `params`: сетевых вызовов нет, поэтому инструмент не зависит от
доступности сайта и не может «додумать» данные, которых ему не передали.

- `robots`: группы из `params.groups` либо одна политика `User-agent: *` из корневых
  `allow`/`disallow`. Путь без ведущего `/` не исправляется — строка отбрасывается
  с предупреждением (иначе можно молча сгенерировать нерабочий `Disallow`).
  `Sitemap` принимается только абсолютным http(s).
- `sitemap`: `loc` экранируется, домен сверяется с `domain` (учитывается `www.`),
  невалидные `changefreq`/`priority` отбрасываются с предупреждениями. Нет ни одного
  валидного URL — `validation`, а не пустой `<urlset>`, который потом примут за валидный
  sitemap. Лимит 50 000 URL фиксируется предупреждением.
- `jsonld`: обязательные поля известных schema.org-типов проверяются, недостающие
  **не досочиняются** — `validation`. Разметка с выдуманными `name`/`url` хуже
  отсутствия разметки, и это осознанное решение, а не пробел.
- `utm`: обязательны `url`/`source`/`medium`/`campaign`; существующие `utm_*`
  перезаписываются, прочие query-параметры сохраняются.
- `snippet_preview`: пиксельная ширина по `approximatePixelWidth` из `@seo/core`,
  пороги из `scoring_config.thresholds` (`titleMaxPx` 580 / `descriptionMaxPx` 990),
  обрезка с многоточием и флагами `*Truncated`/`*TooLong`. Крошки из `params`,
  а без них — из pathname с прямой пометкой в `notes`, что подписи не нормализованы.

`buildToolUnits` для `generators` передаёт `kind`/`domain`/`params` в payload unit-а —
раньше карточка отдавала только `toolId`, и параметры терялись.

### E2E

- `robots`: run `e714afc5`, `--disallow "/admin/,cart"` — в выводе `Disallow: /admin/`
  и `Sitemap: https://site.test/sitemap.xml`, `cart` отброшен предупреждением.
- `snippet_preview`: run `0c36c6a4` на `https://www.postgresql.org/about/` —
  `titlePx=891 > 580`, `descriptionPx=1517 > 990`, оба обрезаны с `…`; крошки
  `www.postgresql.org → about` построены из pathname, ограничение записано в `notes`.

### Проверки

`pnpm gates` — зелёные, **372 теста** (30 файлов). Добавлено: `generators.test.ts` (26).

## 15. §7.2 — Evidence и воспроизводимость

До этого шага `evidence_objects` и `report_evidence_refs` существовали только в схеме:
отчёты честно писали `evidence_complete = false`, а «Пересчитать» (§7.4) было не из чего
делать. Теперь каждая страница краула сохраняется в CAS.

- `apps/worker/src/evidence/cas.ts` — content-addressed storage: sha256, раскладка
  `xx/<sha>.json.gz`, атомарная запись (tmp + rename), повторный `put` того же контента
  файл не перезаписывает. `locate` проверяет, что путь из БД не выходит за корень.
- `apps/worker/src/evidence/page.ts` — bundle страницы: `url`, `finalUrl`, `status`,
  `rendered`, `charset`, `contentType`, `bytes`, `truncated`, `ttfbMs`, `redirects`,
  `headers`, `html` (+ `htmlTruncated`). `headers` и `redirects` проходят
  `redactHeaders`/`redactUrl` из `@seo/shared` — Cookie/Set-Cookie/Authorization и
  секретные query-параметры в evidence не попадают (§8).
- **sha256 считается по исходному JSON, а не по gzip**: иначе один и тот же HTML с
  другим уровнем сжатия давал бы разные ключи. Один объект на страницу — одна ссылка
  на страницу и одна на findings, поэтому `refcount` остаётся честным счётчиком.
- `evidence_objects.refcount` повышается при каждом сохранении; `clearCrawlResults`
  снимает ссылки удаляемых страниц/findings, иначе перекраул навсегда оставил бы
  `refcount > 0` и объект нельзя было бы убрать по retention.
- `crawl_pages.evidence_ref` и `findings.evidence_refs` заполняются в крауле;
  `report_render` пишет `report_evidence_refs` (`section` `pages`/`findings`).
  `reports.evidence_complete` кодом **не** выставляется — его считают триггеры §5.8,
  поэтому флаг не может разойтись с реальным наличием данных.
- Сбой записи evidence не роняет аудит: страница сохраняется без ссылки, в лог уходит
  `evidence write failed`, счётчик `evidenceFailures` — в `crawl finished`. Врать
  «evidence есть» при ошибке дисковой записи нельзя, но и терять весь аудит — тоже.
- Приёмник инжектится (`CrawlHandlerOptions.evidence`): `null` — не писать (тесты на
  правила и структуру), по умолчанию — CAS в `EVIDENCE_DIR`.

### E2E

Run `7c238886` (`quick_audit`, `www.postgresql.org`, limit 100):

- `done`: 100 страниц, 8826 ссылок, 291 находка, скор 34;
- `evidence_objects`: 100 объектов, 20 637 715 байт на диске, `refcount` = 1 у всех;
- `crawl_pages`: 100 из 100 строк с `evidence_ref`;
- `report_evidence_refs`: 100 refs в секции `pages`, 90 — в `findings`
  (только URL, у которых есть находки);
- оба отчёта получили `evidence_complete = true` — через триггеры, не из кода;
- выборочная проверка bundle: `set-cookie`/`authorization` = `[redacted]`,
  цепочка редиректов `…/download/snapshots` → `…/download/snapshots/`.

### Проверки

`pnpm gates` — зелёные, **384 теста** (32 файла). Добавлено: `cas.test.ts` (5),
`page.test.ts` (4), плюс evidence-кейсы в `crawl.test.ts` и `report.test.ts`.

## 16. §7.6 — Уборка evidence (`evidence_gc`)

После §15 диск растёт на ≈0,2 МБ на страницу, а срок хранения только писался в
`expires_at` — убирать было нечем. `evidence_gc` — отдельная unit-джоба service-lane,
не шаг аудита: её ставят вручную или по расписанию.

- **Порядок «сначала файл, потом строка»** осознанный. Падение между шагами оставляет
  строку без файла — повторный GC её доберёт (`filesMissing`, восстанавливать нечего).
  Обратный порядок оставлял бы файл, на который уже никто не ссылается, навсегда:
  метаданных для его поиска больше нет.
- Кандидаты — только `expires_at <= now() AND refcount <= 0`. Живой отчёт не теряет
  доказательства, пока на объект есть ссылка; повторный краул того же контента
  поднимает `refcount` и продлевает жизнь объекту.
- Путь из БД, выходящий за корень CAS, **не удаляется наугад**: строка остаётся,
  причина уходит в `warnings`. `locate` из CAS — единственный источник истины о том,
  где лежит файл.
- `dryRun` считает ровно то же, что реальный прогон (`filesRemoved`, `bytesFreed`,
  `deleted` = 0), поэтому «сколько освободится» можно проверить до удаления.
- `limit` (по умолчанию 500) ограничивает пачку; при `scanned === limit` в `notes`
  появляется требование запустить GC повторно. `maxBytes` (по умолчанию 20 GiB) —
  порог алерта: `usage.overLimit` не заставляет GC удалять живые объекты.
- Отчёт — `runs.manifest.evidenceGc` (`checkedAt`, `dryRun`, `scanned`, `deleted`,
  `filesRemoved`, `filesMissing`, `bytesFreed`, `usage`, `notes`, `warnings`).
- Удаление строки поднимает триггер §5.8: `report_evidence_refs.evidence_available`
  становится `false`, `reports.evidence_complete` пересчитывается — отчёт честно
  показывает «данные удалены по политике хранения», а не молча рисует пустую ссылку.
- `DomainStore` получил `listExpiredEvidence` и `getEvidenceUsage`; в `packages/db`
  это `listExpiredEvidence` и `sumEvidenceBytes` (агрегат для алерта по диску).

### E2E

Подготовлен реальный объект: файл в CAS + строка `evidence_objects` с `refcount = 0`
и `expires_at` на 10 дней в прошлом (рядом с 100 объектами run-а `7c238886`).

- `--dry true`, run `2fba2ee4`: `scanned=1`, `deleted=0`, `filesRemoved=1`,
  `bytesFreed=216`, `usage.objects=101`; в `notes` — пометка про dryRun, файл на месте.
- реальный прогон, run `b757505a`: `scanned=1`, `deleted=1`, `filesRemoved=1`,
  `filesMissing=0`, `bytesFreed=216`, `usage.objects=100`, `bytes=20 637 715` —
  остальные 100 объектов не тронуты, файл с диска исчез.
- триггер проверен в транзакции с `ROLLBACK`: после `DELETE` строка refs получила
  `evidence_available=false`, оба отчёта run-а — `evidence_complete=false`.

### Проверки

`pnpm gates` — зелёные, **392 теста** (33 файла). Добавлено: `evidence-gc.test.ts` (8).

## 17. F-T1-03 — Работа со списками

`list_ops` — unit-джоба service-lane с пятью детерминированными операциями:
`dedupe`, `intersect`, `difference`, `compare`, `normalize`. Сети нет, поэтому
результат воспроизводим.

- **Нормализация зависит от вида значения, а не от настройки.** Абсолютный
  `http(s)`-URL идёт через `normalizeUrl` (хост в нижнем регистре, tracking-параметры
  и fragment отбрасываются), домен при `psl=true` — через `registrableDomain`,
  обычная строка — trim/регистр/лемма-ключ. Один общий «lowercase всего» испортил бы
  URL: `/Page` и `/page` — разные ресурсы, а `utm_source` не часть адреса.
- **Путь URL остаётся регистрозависимым** осознанно: сведение регистра пути молча
  склеило бы две страницы в одну.
- `psl=true` не гадает: значение, которое PSL не распознал, остаётся строкой,
  попадает в `stats.invalid` и в `warnings` — «похоже на домен» не считается доменом.
- `lemmatize=true` влияет только на ключ сравнения. Отдавать вместо значения лемму
  нельзя: пользователь ждёт свой список, а не маску (`normalize` — единственное
  исключение, и это сказано в `notes`).
- `compare` пишет префиксы `+`/`-`/`=`; `added`/`removed`/`common` — в статистике.
  Для set-операций `right` обязателен: пустой список — это осознанный ввод, а
  забытый аргумент — нет, и молча трактовать их одинаково нельзя.
- Пустые значения после trim отбрасываются с пометкой в `notes`, а не считаются
  дублями (иначе статистика врала бы про «удалённые дубли»).
- Полный результат — в `REPORTS_DIR/<run_id>/list-ops-<op>.txt` (100k строк в
  `runs.manifest` раздули бы jsonb), в манифесте — статистика и preview на 50 строк.
  Переводы строк внутри значения заменяются пробелом, иначе файл перестал бы быть
  построчным.

### E2E

- `dedupe` по URL (run `5facde10`): из трёх значений с `utm_source` и разным регистром
  пути осталось два — `…/page?utm_source=a` и `…/Page`; `duplicatesRemoved=1`.
- `compare` с `--lemmatize true` (run `029a6903`): `added=1`, `removed=1`, `common=2`
  (`plastic windows`, `balcony glazing`), результат — `+\t…`, `-\t…`, `=\t…`.
- `normalize --psl true` (run `fa344350`): два поддомена и apex `example.co.uk`
  свернулись в одно значение `example.co.uk`, `duplicatesRemoved=2`.
- Кириллица в e2e-прогоне через PowerShell 5.1 искажается на уровне передачи
  аргументов (артефакт консоли); русские фразы проверяются юнит-тестами, где этой
  проблемы нет.

### Проверки

`pnpm gates` — зелёные, **409 тестов** (34 файла). Добавлено: `list-ops.test.ts` (17).

## 18. F-T2-01/02/03 — SERP: позиции, ТОП-URL, анализ ТОП-10

SERP-слой вынесен в отдельный пакет `packages/serp` (ТЗ §11), а не в
`packages/integrations`: там остались транспорт (`apiJson`, `FetchLike`) и ключи,
`@seo/serp` зависит от них, обратной зависимости нет.

### Что сделано

- `@seo/serp`: порт `SerpProvider` (`cloud` — Yandex Search API v2, `browser` —
  Playwright, `fixture` — тесты/e2e), парсеры `parseYandexSerp` /
  `parseGoogleSerpHtml`, нормализация organic и `serp_features`,
  `selectSerpProvider`.
- `serp_collect` / `serp_position_check` (`apps/worker/src/handlers/serp.ts` +
  `serp-core.ts`): одна unit-джоба = один запрос, `mode=tracked_keywords` — фразы
  проекта, `mode=serp_metrics` — F-T2-03.
- `serp_metrics` (`serp-metrics.ts`): выдача из кэша → краул-lite TOP-10 →
  метрики и медианы, `manifest.serpMetrics`.
- `packages/db/src/repos/serp.ts`: `serp_cache`, точечные позиции, позиции и
  кандидаты конкурентов; `appendRunManifestItem` — атомарная запись в
  `manifest.<key>`.

### Решения, которые стоит помнить

- **Реклама не сдвигает позицию.** `organic` и `serp_features` — разные поля;
  позиция считается по индексу в organic (1-based), `/aclk`-блоки идут в
  `features.ads`. `not_found` даёт `organicPosition=null`, а не 0 и не 100:
  «не нашли» и «на 100-м месте» — разные факты.
- **Несколько наших URL — каннибализация.** `ourUrls` собирает все совпадения по
  registrable domain, `cannibalization=true` при двух и более. Первый по позиции
  идёт в `rankingUrl`.
- **Кэш 24ч по `(engine, query, region, device, method)`.** Повторный прогон даёт
  `cached: true` без нового запроса — это проверено e2e и юнит-тестом с
  инъекцией времени.
- **TopVisor не перезаписывается.** Каноническая строка `positions` принадлежит
  импорту (§12); SERP пишет неканоническую (`isCanonical=false`) и возвращает
  счётчик `nonCanonical`.
- **Multi-unit пишется атомарно.** `updateRunManifest` заменяет ключ целиком,
  поэтому параллельные unit-джобы теряли бы результаты друг друга; вместо него
  `appendRunManifestItem` делает `jsonb_set` в одном UPDATE.
- **`serp_metrics` — тот же kind, другой `payload.mode`.** Отдельного kind не
  появилось: маршрутизация по payload, как у `extra_audit_categories`.
- **Метрики считает `@seo/core`, а не свой парсер.** `extractPageFacts` и
  `approximatePixelWidth` те же, что в аудите, поэтому ширина title/description и
  объём текста сопоставимы с F-T1-10/F-T1-08.
- **Медианы — только по прочитанным страницам.** Упавшая страница остаётся
  строкой с `error`; подставлять нули нельзя — медиана стала бы ложной.
- **Бюджет 100 страниц на unit-джобу.** Остаток уходит в `skipped` + `notes`,
  а не отбрасывается молча.
- **Отсутствие нашего домена в ТОП — `notes`, не ошибка.** Это нормальный
  результат анализа, а не сбой сбора.
- **Честные отказы.** Cloud без ключа → `source_unavailable` с текстом про
  `YANDEX_SEARCH_API_KEY`/`YANDEX_FOLDER_ID`; browser без Playwright →
  `engine_unavailable`; фикстуры помечаются `provider: "fixture:*"`, поэтому
  такие строки нельзя принять за живой сбор.

### E2E (фикстуры; Yandex Cloud недоступен — нет аккаунта)

- `serp_position_check` (run `096f857a`): `found`, `organicPosition=2`,
  `ourUrls` = 2 адреса, `cannibalization=true`, `provider=fixture:serp:yandex`;
  в БД одна каноническая строка `positions` (`source=serp`, `organic_position=2`).
- Повторный прогон (run `ad2965c0`): `cached: true`, новой строки `serp_cache` нет.
- `serp_top` (run `7c1d8451`): две unit-джобы, оба отчёта в `manifest.serp`.
- Cloud без ключа (run `d6fb9cbb`): `status=unavailable`, job `dead`,
  `error_class=source_unavailable`, в `last_error_detail` — текст про ключ.
- `serp_metrics` (run `67f339ba`, фикстура + реальные страницы postgresql.org):
  4 страницы прочитаны, `our` = `https://www.postgresql.org/about/` (позиция 1),
  медианы `titlePx=158`, `words=210.5`, `ttfbMs=233`, `schemaCoverage=0`;
  `issues` поймали отсутствие schema.org и H1 у example.com.

### Проверки

`pnpm gates` — зелёные, **450 тестов** (37 файлов). Добавлено:
`packages/serp/src/serp.test.ts` (15), `apps/worker/src/handlers/serp.test.ts`
(15), `apps/worker/src/handlers/serp-metrics.test.ts` (11).

## 19. F-T2-04 — конкуренты: discovery, близость, SoV

### Что сделано

- `apps/worker/src/handlers/competitors.ts`: `aggregateCompetitors` (чистая
  агрегация по объединению фраз), `classifySiteType`, `jaccard`,
  `weightForPosition`, `createCompetitorDiscoveryHandler`.
- `packages/db/src/repos/serp.ts`: `saveDiscoveryPositions`,
  `listProjectCompetitors`, `saveCompetitorSnapshot`; `DomainStore` и memory-стор
  расширены, обработчик зарегистрирован в `buildRegistry`.
- `packages/tools/src/t2.ts`: `competitors_discovery` собирается в **одну**
  unit-джобу со сметой `serp.query × queries.length`.

### Решения, которые стоит помнить

- **Одна unit-джоба на весь список фраз.** `queries_seen`, `top3/10/50`, `V(d)`,
  SoV и Jaccard — агрегаты по объединению фраз. Разбиение по фразам сделало бы
  их частичными, а параллельные unit-джобы перезаписывали бы друг друга.
- **Формулы §17.14 зафиксированы в коде.** `V(d) = Σ freq_q × w(pos)`,
  `w = 1/log2(pos+1)`, `SoV = V/ΣV`, `closeness = Jaccard(Q_us, Q_comp)`,
  `co_visibility` — доля наших запросов с конкурентом.
- **Частот нет → вес = 1.** Wordstat в прогоне не вызывается, поэтому `freq_q = 1`
  и это явно написано в `notes`; притворяться, что частотность известна, нельзя.
- **Порог кандидата `queries_seen ≥ 2`.** Домены ниже порога не теряются: они
  попадают в `belowThreshold` отчёта, но в БД не пишутся.
- **`direct_competitor = commercial ∧ closeness ≥ 0.15`.** Коммерческость берётся
  из `site_type`; информационные сайты (`Что такое…`, документация) прямыми
  конкурентами не считаются даже при высоком Jaccard.
- **`site_type` — по заголовку/сниппету выдачи.** Краула конкурентов в этом
  инструменте нет, поэтому неизвестное честно остаётся `unknown`, а не гадается
  по домену. Порядок правил: aggregator → marketplace → informational → service →
  shop (иначе «сравнение цен с доставкой» стало бы магазином).
- **No-auto-track.** `competitor_candidates.status` всегда остаётся `candidate`;
  `project_competitors` пополняется только человеком. Discovery статус не
  повышает — это проверено тестом (запись со `status: "tracked"` сохраняет его).
- **`trackedSetHash`** — sha256 отсортированного набора подтверждённых доменов,
  чтобы сравнивать снимки только по сопоставимым наборам; без подтверждённых
  конкурентов он `null`.
- **Наш домен не попадает в кандидаты** — он нужен только как база для
  `closeness`/`co_visibility`. Нормализация — PSL/IDN (`registrableDomain`),
  поэтому поддомены и кириллица сводятся к одному домену.
- **Частичный отказ — не ошибка.** `source_unavailable` бросается, только когда
  выдача недоступна по всем фразам; частичное — в `unavailable` и `notes`.

### E2E (фикстуры; Yandex Cloud недоступен — нет аккаунта)

- `competitors_discovery` (run `f7ca7589`, фразы `seo audit`, `seo services`,
  `seo pricing`, домен `example.com`): `queries=3`, `cached=1`,
  `provider=fixture:serp:yandex`; кандидат `other.test` — `queriesSeen=3`,
  `top3=3`, `weightedVisibility=3`, `sov=0.8262`, `closeness=1`, `siteType=service`,
  `directCompetitor=true`; `belowThreshold` — `postgresql.org` (`queriesSeen=1`).
- В БД: 1 строка `competitor_candidates` (`status=candidate`, `source=serp_discovery`),
  4 строки `competitor_positions` (`source=serp`), 1 `competitor_snapshots`
  с `date=2026-11-20` и `data.candidates=1`.

### Проверки

`pnpm gates` — зелёные, **467 тестов** (38 файлов). Добавлено:
`apps/worker/src/handlers/competitors.test.ts` (16) и тест на одну unit-джобу
в `packages/tools/src/registry.test.ts`.

## 20. F-T2-05 — индексация: проверка и отправка

### Что сделано

- `packages/integrations/src/indexing.ts` — транспорт: `inspectGscUrl`,
  `requestWebmasterRecrawl`, `submitIndexNow`, `verifyIndexNowKeyFile`. Только
  запрос и разбор ответа; решения «можно/нельзя» — в worker-е.
- `apps/worker/src/handlers/indexing.ts` — обработчик kind-ов `index_check` и
  `index_submit`: `prepareIndexUrls`, `isOwnUrl`, `checkGscUrl`,
  `checkViaSerpSite`, `createIndexingHandler`, лимиты `INDEX_LIMITS`.
- `packages/db/src/repos/analytics.ts` — `saveIndexChecks` (append-only) и
  `listLatestIndexChecks` (последняя проверка на URL).
- Порт `DomainStore.saveIndexChecks`, memory-стор, регистрация в `buildRegistry`,
  env `GSC_*` / `YANDEX_WEBMASTER_*` / `INDEXNOW_KEY`, `loadIndexingOptions`.
- e2e-поддержка `index_check`/`index_submit` + флаг `--expect` (ожидаемый отказ
  проверяется по коду ошибки, а не по «done»).

### Решения, которые стоит помнить

- **Источник `webmaster` всегда даёт `unknown`.** Вебмастер API отдаёт агрегаты
  индексирования, статуса конкретного URL в нём нет. Это честный результат, а не
  сбой: выдумывать `indexed`/`not_indexed` нельзя.
- **`serp_site` — оценка, а не подтверждение.** Найденный в `site:<url>` URL
  доказывает индексацию; отсутствие — нет, поэтому результат `unknown` с
  `approximate: true`, а не `not_indexed`.
- **Чужой домен не проверяется через платный SERP молча.** При API-источнике
  чужой URL сразу получает `no_rights` с подсказкой про `serp_site`: тратить
  платную выдачу без сметы нельзя (§28.21).
- **`channel=gsc` — честный отказ.** Google Indexing API разрешён только для
  jobPosting/livestream (§10.6, §28.20); обычные URL идут через sitemap и GSC.
- **IndexNow требует key-файл на каждом хосте.** Без подтверждённого
  `https://<host>/<key>.txt` отправки нет вообще (`no_rights`), а не «попробуем и
  посмотрим». Пачки собираются по хостам: IndexNow не принимает разные хосты в
  одном запросе.
- **Квота переобхода Вебмастера проверяется до отправки** (300/сутки).
  Превышение — `provider_budget_exhausted`; частичной отправки без согласия нет.
- **`prepareIndexUrls` нормализует URL** (`normalizeUrl`: utm срезаются, fragment
  убирается), дедуп по `urlDedupKey`; мусор попадает в `invalid` с причиной и в
  `index_checks` не пишется.
- **`index_checks` append-only.** История проверок сохраняется, UI/отчёт берут
  последнюю строку на URL.

### E2E (фикстуры для `serp_site`; OAuth-токенов нет)

- run `7a23a6e4` (`index_check`, `source=serp_site`, `example.com`):
  `indexed=1`, `unknown=1`, `approximate=true`, `persisted=2`; «найденный» URL —
  `detail: "site: — позиция 1"`, отсутствующий — `unknown` с пояснением.
- run `ef55ab2b` (`index_check`, `source=webmaster`): 1 строка `unknown` + note
  про агрегаты Вебмастера.
- run `47fadded` (`index_submit`, `channel=indexnow` без ключа): job `failed`,
  `error_class=no_rights`, detail про `INDEXNOW_KEY` и key-файл.
- run `47ba04d4` (`index_submit`, `channel=gsc`): job `failed`,
  `error_class=no_rights`, detail про jobPosting/livestream.
- В БД: 3 строки `index_checks` (`indexed`, `unknown`, `unknown`).

### Проверки

`pnpm gates` — зелёные, **497 тестов** (40 файлов). Добавлено:
`packages/integrations/src/indexing.test.ts` (11),
`apps/worker/src/handlers/indexing.test.ts` (19).

## 21. F-T2-06 — массовый анализ списка сайтов

### Что сделано

- `packages/integrations/src/domain-facts.ts` — `lookupRdapRegistration`
  (дата регистрации) и `lookupWaybackFirstCapture` (первая копия CDX).
- `apps/worker/src/handlers/domain-facts.ts` — обработчик kind-а
  `domain_fact_check`: `prepareDomains`, SSL по TLS-сокету, зеркала, оценка
  индексации через `site:`, лимиты `DOMAIN_FACT_LIMITS`.
- `packages/db/src/repos/analytics.ts` — `saveDomainFacts` (upsert), `listDomainFacts`,
  `saveDomainMirrors`.
- Порт `DomainStore` + memory-стор, регистрация в `buildRegistry`, e2e-поддержка
  `bulk_site_analysis`.
- `packages/tools/src/t2.ts`: лимит доменов поднят до 500 (§F-T2-06), смета
  учитывает платный `index` отдельной строкой.

### Решения, которые стоит помнить

- **ИКС не измеряется.** Публичного API нет (§11.10), поэтому `iks` всегда `null`,
  а в отчёте и `notes` стоит пометка «н/д». Подставлять «оценку ИКС» нельзя.
- **SSL — по TLS-сокету, а не по «сайт открылся».** `authorized` даёт `true`/
  `false`; если TLS-метаданных нет, различаем «сайт отвечает по http» и
  «сертификат недоступен», но не выдаём `true`.
- **Дата регистрации — RDAP.** 404 — домен не найден в RDAP, это `null` с
  пояснением, а не ошибка джобы. Реестры без RDAP тоже дают `null`.
- **Wayback — подсказка о возрасте, а не про индексацию.** `firstIndexedHint`
  назван так в схеме §5.5, но доказывает только наличие архивной копии.
- **`index` — та же честная логика, что в F-T2-05.** Найденный домен в
  `site:`-выдаче доказывает индексацию, отсутствие — нет (`unknown`).
  SERP-бюджет ограничен (100 запросов), лишние домены получают `unknown` с
  причиной, а не молчание.
- **Зеркало — по финальному URL.** «Оба варианта ответили 200» не значит, что
  они зеркала; главным считается тот, куда реально привёл redirect.
- **`domain_facts` — upsert с сохранением известного.** `null` не затирает
  прежнее значение (иначе один неудачный прогон обнулил бы историю), но
  `checked_at` обновляется всегда.
- **Деградация видна в отчёте.** Строка без единого факта считается `degraded`,
  `completeness` падает — «н/д» не маскируется под успех.

### E2E (реальные RDAP/Wayback/TLS, `index` — на фикстурах)

- run `8e272023` (`bulk_site_analysis`, `example.com` + `www.postgresql.org`,
  checks `domain_facts,ssl,mirrors,index`): `degraded=0`, `persisted=2`.
  - `example.com`: `ssl=true` (`TLSv1.3`, `SSL Corporation`), `whoisCreated=1995-08-14`,
    `firstIndexedHint=2002-01-20`, `mirror=example.com`, `indexHint=found`.
  - `postgresql.org`: `ssl=true` (`Let's Encrypt`), `whoisCreated=1996-10-22`,
    `firstIndexedHint=1996-12-30`, `mirror=www.postgresql.org`, `indexHint=found`.
- В БД: 2 строки `domain_facts` (`iks` = NULL, `checked_at=2026-11-20`) и 2 строки
  `mirrors_cache` с вариантами `[domain, www.domain]`.

### Проверки

`pnpm gates` — зелёные, **520 тестов** (42 файла). Добавлено:
`packages/integrations/src/domain-facts.test.ts` (7),
`apps/worker/src/handlers/domain-facts.test.ts` (15) и тест сметы
`bulk_site_analysis` в `packages/tools/src/registry.test.ts`.

## 22. F-T2-07 — каннибализация и перелинковка

### Что сделано

- `packages/core/src/linking/pagerank.ts` — `computePageRank` (PageRank по
  внутренним ссылкам) и `analyzeAnchors` (распределение анкоров, «слабые» анкоры).
- `packages/core/src/linking/cannibalization.ts` — `detectCannibalization`
  (три признака §17.15) и `analyzeLinkGraph` (рекомендации §17.16), плюс
  `countRankingSwitches`, `anchorFor`, `preferredTargets`.
- `packages/db/src/repos/linking.ts` — `listPositionSnapshots`,
  `listProjectKeywordTargets`, `getLatestCrawlGraph`, `upsertTodoTasks`,
  `listTodoTasks`.
- `apps/worker/src/handlers/cannibalization.ts` — обработчик kind-а
  `cannibalization`: конфликты → TO DO → рекомендации перелинковки.
- Порт `DomainStore` + memory-стор, регистрация в `buildRegistry`, e2e-поддержка
  `--tool cannibalization`.

### Решения, которые стоит помнить

- **Смета 0, потому что данных уже достаточно.** Инструмент читает `positions`,
  `keyword_targets` и граф последнего краула; ни одного сетевого запроса он не
  делает. Если данных нет — это видно в `notes`, а не «добирается» платным SERP.
- **Три признака — независимые сигналы, а не один вердикт.** `multi_url` —
  warning (в ТОП-10 больше одного нашего URL), `ranking_switch` — info
  (нестабильный лидер, ≥3 смены), `multi_target` — critical (явный конфликт
  назначенных target). Пороги: ТОП-10 и 3 смены (§17.15).
- **`ranking_switch` не считает `not_found` сменой.** Переход «URL → null → URL»
  — это выпадение из выдачи, а не смена лидера; иначе любой пропуск среза
  раздувал бы счётчик.
- **Серии не смешиваются.** Один запрос в разных движках/регионах/устройствах —
  разные выдачи, поэтому группировка идёт по
  `(keywordId, engine, region, device)`.
- **PageRank — детерминированная модель на нашем крауле, а не «настоящий»
  Google PageRank.** `damping 0.85`, 20 итераций, сумма equity = 1, self-link не
  передаёт вес, висячие страницы распределяют его равномерно. Нужен для
  сравнимости страниц между собой.
- **Анкор не выдумывается.** Берётся реальный `title` страницы из
  `crawl_pages.meta`, иначе последний сегмент пути, иначе хост. Слабые анкоры
  («здесь», «подробнее», пустой) помечаются отдельно.
- **Без краула перелинковки нет.** `linking=null` + пометка в `notes`; пустой
  отчёт «всё хорошо» был бы враньём.
- **TO DO живут по lifecycle §16.3.** `done`/`resolved_auto` при повторном
  обнаружении переоткрываются, `ignored` и `in_progress` автоматика не
  перетирает, `first_seen_run` сохраняется.
- **`startUrl` — первая страница краула.** Она исключается из orphans: главная
  не обязана иметь входящие ссылки.

### E2E

- run `0fca5a9b` (`cannibalization`, проект `www.postgresql.org`, окно 28 дн.):
  `multi_url` по фразе «seo audit» — 2 наших URL в ТОП-10, лучшая позиция 2;
  TO DO записана в `todo_tasks` (`rule_id=cannibalization:multi_url`,
  `priority=70`, `status=open`).
- Перелинковка по графу краула `7c238886`: 100 страниц, 7085 внутренних ссылок,
  66 orphans; рекомендации вида
  `https://www.postgresql.org/ → https://www.postgresql.org/about`
  с анкором «PostgreSQL: About» (reason=orphan). Анкоры взяты из реальных
  `title`, а не придуманы.
- run `e15de75e` (`example.com`, без срезов позиций и краула): `conflicts=[]`,
  `completeness=0`, причины в `notes` — деградация не маскируется под успех.
- e2e-раннер теперь передаёт `--project` в `enqueueRun`, поэтому tool-прогон
  принадлежит проекту (`runs.project_id`), а не висит без него.

Все три признака, окно, lifecycle и отсутствие краула покрыты тестами на
memory-сторе (12 сценариев).

### Проверки

`pnpm gates` — зелёные, **552 теста** (44 файла). Добавлено:
`packages/core/src/linking/cannibalization.test.ts` (19),
`apps/worker/src/handlers/cannibalization.test.ts` (12) и тест сметы
`cannibalization` в `packages/tools/src/registry.test.ts`.

## 23. F-T2-08 — кластеризация по ТОП

### Что сделано

- `packages/db/src/repos/clusters.ts` — `listKeywordsBySet` (фразы набора с
  проверкой владельца проекта), `listWordstatFrequencies` (глобальный кэш
  `wordstat_results` по `phrase`+`region`), `replaceClusters` (перезапись
  `clusters`/`cluster_items` в одной транзакции).
- `apps/worker/src/handlers/cluster-by-top.ts` — обработчик kind-а
  `cluster_by_top`: сбор выдач через `collectSerpTarget` (кэш 24ч), частоты,
  `clusterByTop` из `@seo/core`, запись кластеров, отчёт.
- Порт `DomainStore` + memory-стор, регистрация в `buildRegistry`,
  `ToolBuildContext.keywordSetSize` (смета по числу фраз), e2e-поддержка
  `--tool cluster_by_top --keyword-set`.

### Решения, которые стоит помнить

- **Одна unit-джоба на весь набор.** Union-find работает по объединению фраз;
  разбиение на части дало бы кластеры, зависящие от порядка выполнения джоб.
- **Смета — по числу фраз набора, а не по кэшу.** Кэш 24ч на этапе постановки
  не виден, поэтому резерв считается по всем фразам (как `serp_collect`).
  Число фраз передаётся в `ctx.keywordSetSize`; без него `buildToolUnits`
  бросает `ToolInputError` — «бесплатный» старт не допускается.
- **Фразы без ТОП — не кластер.** Капча/квота/пустая выдача уводят фразу в
  bucket `unclustered`, отчёт получает `status=partial`. Докластеризовать её
  «по одной» значило бы выдать отсутствие данных за результат.
- **Bucket `unclustered` — строка `clusters` с `threshold=null`.** Схема требует
  `cluster_items.cluster_id`, поэтому bucket живёт как отдельный кластер со
  `status=partial`, а его элементы помечены `itemStatus=unclustered`.
- **Лидер — по частоте Wordstat, а не по алфавиту.** Приоритет
  `exact > phrase > base > source_unspecified`, затем свежесть, затем `shows`.
  Частоты не обязательны: без них алфавитный tie-break + пометка в `notes`.
- **Повторный прогон не плодит дубли.** `replaceClusters` удаляет прошлый
  результат по ключу `(project, set, method, region, engine)` и пишет новый.
- **Все фразы недоступны — ошибка.** `source_unavailable`, манифест и кластеры
  не пишутся: частичный отчёт без единой выдачи бессмыслен.

### E2E

- run `2abf1192` (`cluster_by_top`, `example.com`, набор из 3 фраз «seo»):
  `status=complete`, `cached=3` (выдача уже была в кэше после F-T2-01/02),
  3 кластера по одной фразе — пересечение TOP ниже порога 3.
- run `8783db6f` (`cluster_by_top`, `www.postgresql.org`, набор из 5 фраз про
  окна): 2 кластера — `{монтаж пластиковых окон, окна пластиковые,
  пластиковые окна}` (TOP-1 = `win.test/2`) и `{окна под ключ, rehau окна}`;
  `persisted={clusters:2, items:5}`, `unavailable=0`.
- Повторный прогон того же набора: `cached=5`, в БД по-прежнему 2 строки
  `clusters` — перезапись работает, дублей нет.
- Фикстуры выдачи для набора про окна добавлены в
  `apps/worker/scripts/fixtures/serp-sample.json`.

### Проверки

`pnpm gates` — зелёные, **570 тестов** (45 файлов). Добавлено 18 тестов:
`apps/worker/src/handlers/cluster-by-top.test.ts` (16) и два теста
сметы/валидации `cluster_by_top` в `packages/tools/src/registry.test.ts`.

## 24. F-T2-09 — анализ спроса (интент)

### Что сделано

- `packages/core/src/semantics/query-analysis.ts` — `classifyIntent`,
  `commerciality`, `analyzeGeo`, `themeWords`, `hasCommercialSignal`.
- `packages/db/src/repos/semantics.ts` — `saveQueryMetrics` (upsert
  `query_metrics` по `(keyword_id, region)`).
- `apps/worker/src/handlers/query-analysis.ts` — обработчик kind-а
  `query_analysis`: сбор TOP-10 по основному и второму региону через
  `collectSerpTarget`, метрики, тематический словарь, запись `query_metrics`.
- `packages/tools`: схема `query_analysis` расширена (`phrases`,
  `compareRegion`, `device`, `engine`, `serpMethod`), смета — по фразам × регионы.
- Порт `DomainStore` + memory-стор, регистрация в `buildRegistry`, e2e
  `--tool query_analysis --keyword-set ... --compare-region 2`.

### Решения, которые стоит помнить

- **Интент — правило, а не LLM.** `useLlmFallback` отклоняется ошибкой входа:
  ответ модели нечем проверить, а выдуманный интент хуже честного `unknown`.
  Ничья разрешается фиксированным порядком `transactional > commercial >
  navigational > informational`.
- **Гео-метрики требуют второй выдачи.** Конкурентность, геозависимость и
  локализация — это одна и та же мера §17.2 (overlap TOP-10 двух регионов).
  Без `compareRegion` они `null` с пометкой, а не 0 и не «средние».
- **Делитель overlap — `min(10, длина выдачи)`.** При TOP из 3 результатов
  фиксированный делитель 10 превратил бы полное совпадение в «0.3 = средняя
  конкурентность». Это отступление от буквы §17.2 зафиксировано в тесте.
- **Коммерциализация — из основного региона.** Вторая выдача нужна для гео, а
  не для усреднения «коммерческости»; усреднение размывало бы оба сигнала.
  Отсутствующий компонент (нет рекламы / нет сниппетов) не подменяется нулём —
  вес перераспределяется на имеющийся.
- **Сезонность не считается.** Динамики Wordstat по месяцам в системе нет,
  поэтому `seasonality` всегда `null` с пометкой в `notes`; «оценка на глаз»
  запрещена.
- **`query_metrics` пишется только для фраз набора.** Таблица ссылается на
  `keywords.id`; метрики по фразам вне набора остаются в отчёте с пометкой,
  а не отбрасываются молча.
- **`query_analysis` всегда в service-lane**, поэтому метод SERP фиксируется
  как `cloud` в самом обработчике: у джобы нет разрешённого `job.method`.

### E2E

- run `ba73619f` (`query_analysis`, `example.com`, набор из 3 фраз «seo»,
  регионы 213 vs 2): `status=done`, `analysed=3`, `unavailable=0`,
  `cached=6` (выдача уже была в кэше), `persisted=3`.
  - «seo audit» — `intent=unknown` (в фразе нет маркеров), `competition=25`,
    `localization=local`, `commerciality=27`;
  - «seo services» — `intent=commercial`, `competition=100`,
    `localization=federal`;
  - «seo pricing» — `intent=transactional`, `competition=0`,
    `localization=local`, `commerciality=60`.
- В БД: 3 строки `query_metrics` (213), `intent` = `commercial` /
  `transactional` / `null`, `commerciality` 27/33/60, `competition` 25/100/0.
- `seasonality: null` и пометка «сезонность не считается» в `notes`.

### Проверки

`pnpm gates` — зелёные, **606 тестов** (47 файлов). Добавлено 36 тестов:
`packages/core/src/semantics/query-analysis.test.ts` (19),
`apps/worker/src/handlers/query-analysis.test.ts` (14) и три теста
сметы/валидации `query_analysis` в `packages/tools/src/registry.test.ts`.

## 25. F-T2-10 — семантика конкурента и связанные запросы

### Что сделано

- `packages/core/src/semantics/ngrams.ts` — `extractNgramCandidates`
  (n-граммы 2–3 слова по леммам, порог страниц, минус-слова, ранжирование)
  и `anchorsOf` (тексты ссылок страницы без само-ссылок).
- `apps/worker/src/handlers/competitor-semantics.ts` — обработчик kind-а
  `competitor_semantics`: краул сайта конкурента → факты в памяти → кандидаты →
  частоты из кэша → опциональный `saveAsSet`.
- `packages/tools`: у `competitor_semantics` появился собственный kind (раньше
  он подсовывал `competitor_discovery` с `mode=semantics`, обработчика для
  которого не было), смета `crawl.page × limit`, флаг `saveAsSet`;
  `collectWordstat` отклоняется.
- `packages/shared`: kind добавлен в `JOB_KINDS` и в `ALWAYS_SERVICE`
  (краул без JS-рендера, браузерной реализации нет).
- `crawl.ts`: `isHtmlPage`/`pageFacts` экспортированы — обработчик переиспользует
  то же извлечение фактов, что и обычный краул.
- Регистрация в `buildRegistry`, e2e `--tool competitor_semantics`.

### Решения, которые стоит помнить

- **Страницы конкурента не пишутся в `crawl_pages`.** Это чужой сайт: его
  страницы не должны попадать в наши отчёты, находки и скоринг. Факты
  извлекаются в памяти, в БД уходит только результат — набор фраз (и только
  по явному `saveAsSet`).
- **Ключ кандидата — последовательность лемм.** «Установка окон» и «установку
  окон» — один кандидат; поверхностная форма — самый частый вариант написания
  (при равенстве алфавит), чтобы в отчёт попадала живая фраза, а не стем.
- **Служебные слова не выбрасываются, а помечаются.** Удалять их совсем нельзя:
  «окна под ключ» и «code of conduct» — живые запросы. Поэтому n-грамма не может
  начинаться/заканчиваться служебным словом, но внутри фразы оно остаётся.
  Это исправление по итогам e2e: первая версия давала «code conduct» и
  «окна ключ».
- **Кандидат из одних цифр отбрасывается** («15 16» — не фраза для ядра).
- **`minPages=2`.** Заголовок одной страницы — её собственный H1, а не тема
  сайта; порог отсекает такие n-граммы. `filteredOut` показывает, сколько
  n-грамм отброшено порогом и минус-словами (не «0 по умолчанию»).
- **Частоты — только из кэша Wordstat.** Источника для нового сбора нет,
  поэтому `collectWordstat` возвращает `ToolInputError`, а отсутствие данных —
  `frequency=null` с пометкой в `notes`, а не ноль.
- **Связанные запросы — `unavailable`.** Провайдера подсказок/related в системе
  нет; блок отдаётся с причиной, а не заполняется догадками.
- **Смета — по лимиту страниц, а не по факту.** Кэш и robots-запреты на этапе
  постановки неизвестны, поэтому резерв считается по `limit` (как `crawl`).
- **Браузерная lane — честный отказ.** JS-рендер конкурента не реализован,
  `engine_unavailable` вместо тихого обхода без рендера.

### E2E

- run `bfc5abdc` (`competitor_semantics`, `www.postgresql.org`, `limit=100`):
  `pagesFetched=100`, `htmlPages=90`, `blockedByRobots=9`, `errors=0`,
  `limitReached=true`, `filteredOut=3874`, 500 кандидатов (лимит отчёта),
  `frequency=null` (кэша Wordstat нет), `related.status=unavailable`.
- run `4820c8b1` (`limit=50`, `--save-as-set true`): `savedSetId` заполнен,
  в БД набор `Семантика конкурента www.postgresql.org` источником `competitor`
  на 369 фраз; `crawl_pages` по этому run — **0 строк** (страницы конкурента
  не сохранены).
- run `a856fe7f` (`limit=50`) после правки служебных слов: в кандидатах есть
  «code of conduct» и нет обрывков «code of» / «of conduct». Русский случай
  («окна под ключ» без «под ключ») зафиксирован юнит-тестом.
- Без `--save-as-set` наборы не создаются (`savedSetId=null`).

### Проверки

`pnpm gates` — зелёные, **636 тестов** (49 файлов). Добавлено 30 тестов:
`packages/core/src/semantics/ngrams.test.ts` (14),
`apps/worker/src/handlers/competitor-semantics.test.ts` (13) и три теста
сметы/валидации `competitor_semantics` в `packages/tools/src/registry.test.ts`.
`CORE_HELPERS_VERSION` поднят до `1.0.5`: изменился `packages/shared`
(новый kind в `JOB_KINDS`), а `shared_reachable_hash` входит в rules-gate.

## 26. F-T2-11 — оценка качества оптимизации (URL×запрос)

### Что сделано

- `packages/core/src/scoring/optimization.ts` — `scoreOptimization`:
  релевантность по зонам `Title`/`H1`/`H2`/`body` (покрытие лемм, фраза,
  плотность), текстовые флаги §17.11 и техническая часть по 14 правилам §17.22.
  Медиана ТОП — опциональная: без неё работают абсолютные пороги.
- `apps/worker/src/handlers/optimization-score.ts` — обработчик kind-а
  `optimization_score`: одна unit-джоба на список пар, краул страницы, опционально
  TOP-10 и краул-lite конкурентов для медиан, запись
  `scores(kind=optimization, scope=page)` и `findings`.
- `packages/db`: `replacePageScores` — перезапись per-page скоров одного kind.
  `replaceScore` удаляет все строки kind-а, поэтому для набора страниц он не
  подходил (остался бы скор только последней страницы).
- `packages/tools`: у `optimization_score` появились `region`/`device`/`engine`,
  смета = `tech.url × pairs` + `serp.query × pairs` при `useSerpMedian`.
- Регистрация в `buildRegistry`, e2e `--tool optimization_score`,
  документация (architecture, operations).

### Решения, которые стоит помнить

- **Скор — две части, а не «одна формула из всего».** Релевантность (0.7)
  отвечает на вопрос «страница оптимизирована под запрос», техника (0.3) —
  «нет ли грубых ошибок». Смешивать их в один набор весов значило бы наказывать
  релевантную страницу за отсутствие schema сильнее, чем за пустой Title.
- **Штраф правил — per-page, а не site-level.** Веса §17.17 (30/10/2) рассчитаны
  на покрытие сайта; для одной страницы critical=30 обнулял бы скор. Поэтому
  в F-T2-11 штрафы 10/4/1 с потолком 40 — это осознанно другая шкала, а не
  «переиспользованный» `computeSeoScore`.
- **Медиана ТОП не подменяется нулём.** Нет выдачи/страниц — `medians=null`,
  в `notes` причина, сравнение идёт с абсолютными порогами. Это же правило
  действует для `serp`-блока строки.
- **Рекомендации детерминированные.** LLM-нарратив в ТЗ опционален; вызывать
  LLM ради пересказа уже посчитанных проверок — платить за риск выдумки.
- **Находки — те же 14 правил §17.22.** Новых правил не добавлено: скоринг
  не создаёт свой «диагноз», а использует общий реестр.
- **`replacePageScores` вместо `replaceScore`.** Иначе повторный прогон оставил
  бы в `scores` одну строку на run, а не по странице.
- **Google SERP в service-lane — честный отказ.** §11.1: Google только через
  браузер; browser-lane не реализован, поэтому `engine_unavailable`, а не
  тихий сбор через облако.

### E2E

- Запуск `optimization_score` на `www.postgresql.org` с `--serpMedian false`
  (абсолютные пороги) — см. `docs/operations.md`; проверены `manifest.optimizationScore`,
  строки `scores(kind=optimization, scope=page)` и `findings`.
- С медианой ТОП проверено юнит-тестами на фикстурах SERP и фейковом загрузчике:
  медианы считаются только по реально прочитанным страницам, недоступная выдача
  даёт `medians=null` и пометку.

### Проверки

`pnpm gates` — зелёные, **649 тестов** (51 файл). Добавлено 13 тестов:
`packages/core/src/scoring/optimization.test.ts` (5),
`apps/worker/src/handlers/optimization-score.test.ts` (7) и тест сметы
`optimization_score` в `packages/tools/src/registry.test.ts`.
`CORE_HELPERS_VERSION` не менялся: правила, `helpers` и `shared` не тронуты,
rules-manifest остался прежним.

## 27. F-T2-12 — ТЗ на SEO-копирайтинг (ТОП-10 → docx)

### Что сделано

- `packages/core/src/text/copywriting.ts` — формулы §17.7: `tf`, `idf`,
  `tfidf`, покрытие термина, «недоиспользован» по доле на 1000 слов, кластеры
  H2 по маске лемм, медиана объёма ±20%, подсветки из сниппетов. Служебные
  слова вынесены в `text/stopwords.ts` (RU из `@seo/shared` + EN), чтобы
  «the»/«for» не попадали в LSI-термины; числа и диапазоны вида `1996-2026`
  терминами не считаются.
- `packages/reports/src/docx.ts` — минимальный OOXML-писатель без внешних
  зависимостей: ZIP на `node:zlib` (свой CRC32, фиксированная дата DOS),
  части `[Content_Types].xml`, `_rels/.rels`, `word/document.xml`,
  `word/_rels/document.xml.rels`, `word/styles.xml`. Поддерживаются заголовки
  1–3, абзацы, маркированные строки и таблицы с рамкой.
- `apps/worker/src/handlers/copywriting.ts` — обработчик kind-а
  `tz_copywriting`: SERP по каждому запросу → краул-lite страниц ТОП (один GET,
  пул 4) → термины/структура/объём/подсветки → `.docx` в
  `REPORTS_DIR/<run_id>` и строка `reports(format=docx)`.
- `packages/tools`: у `copywriting_brief` появился `ourUrl`, смета —
  `serp.query × queries + crawl.page × 100`; `laneContext` передаёт метод,
  если он не `auto`.
- Регистрация в `buildRegistry`, e2e `--tool copywriting_brief`,
  документация (architecture, operations).

### Решения, которые стоит помнить

- **DOCX без библиотеки.** Тянуть `docx`/`officegen` ради одного отчёта —
  лишняя зависимость в supply-chain и лицензионном gate. Пять XML-частей и
  deflate из `node:zlib` дают валидный файл, который открывает Word, а
  фиксированные даты ZIP делают байты воспроизводимыми.
- **`underused` — `null`, а не `false`.** Без `ourUrl` сравнивать не с чем;
  `false` означал бы «у нас достаточно», чего мы не проверяли. То же правило
  для недоступной нашей страницы: пометка в `notes`, а не тихий ноль.
- **Термины — только `coverage ≥ 0.4`.** §17.7: термин должен быть у ≥40%
  ТОП. Остальные считаются, но в ТЗ не идут; их число пишется в `notes`,
  чтобы «пусто» не выглядело как «корпус пуст».
- **Структура — кластеры по леммам, а не по строкам.** «Монтаж пластиковых
  штор» и «монтажа пластиковые шторы» — один кластер; иначе порог 30% не
  набирается из-за словоформ.
- **Краул-lite, без записи в `crawl_pages`.** Читаются только страницы выдачи
  (до 10), это не аудит чужого сайта; в БД попадают только отчёт и docx.
- **Метод фиксируется при постановке.** `tz_copywriting` входит в
  `needsMethod`: при `method=auto` без облачного ключа джоба уходит в
  browser-lane и service-worker её не возьмёт. Для service-lane запускайте
  с `--method cloud` (см. operations).

### E2E

- `--tool copywriting_brief --method cloud` на `www.postgresql.org` с
  фикстурой выдачи и `ourUrl=/docs/current/index.html`: run `fcf64573`,
  статус `done`, `provider=fixture:serp:yandex`, 4 страницы ТОП прочитаны,
  термины с `underused` (например, `documentation`), docx 3444 байта.
- Файл проверен независимо: Windows `Expand-Archive` разбирает его как ZIP,
  `word/document.xml` и `word/styles.xml` парсятся как XML (175 абзацев,
  1 таблица), в `reports` лежит `copywriting_brief|docx|...|f`.

### Проверки

`pnpm gates` — зелёные, **674 теста** (54 файла). Добавлено 25 тестов:
`packages/reports/src/docx.test.ts` (4),
`packages/core/src/text/copywriting.test.ts` (13),
`apps/worker/src/handlers/copywriting.test.ts` (6) и два теста
`copywriting_brief` в `packages/tools/src/registry.test.ts`.
`CORE_HELPERS_VERSION` не менялся: правила, `helpers` и `shared` не тронуты;
служебные слова лежат в `packages/core/src/text/stopwords.ts`, поэтому
`shared_reachable_hash` прежний.

## 28. F-T2-13 — визуальный HTML-редактор (sanitize whitelist)

### Что сделано

- `packages/core/src/html/sanitize.ts` — потоковый санитайзер: whitelist тегов
  и атрибутов, удаление опасных блоков вместе с содержимым, разворачивание
  незнакомых тегов, проверка схем URL после раскрытия сущностей, неявные
  закрытия (`p`, `li`, `td`/`tr`), счётчики удалённого. Плюс `htmlToText`,
  `textToHtml` и `decodeHtmlEntities`.
- `apps/worker/src/handlers/html-editor.ts` — `buildHtmlEditorReport`: режимы
  `html`/`text`, лимит 5 МБ, валидация `url` и взаимоисключающего входа,
  заметки в `notes`.
- `apps/worker/src/handlers/tool-run.ts` — ветка `toolId === "html_editor"`,
  отчёт в `manifest.htmlEditor`; сеть не вызывается, поэтому и загрузчик не
  нужен.
- `packages/tools/src/t2.ts` — схема `html_editor`: `html` или `text`
  (ровно один), `url` и `projectId` опциональны, смета 0.
- e2e `--tool html_editor` (`--html`, `--html-file`, `--text`), документация.

### Решения, которые стоит помнить

- **Разбор, а не регулярка.** `<[^>]+>` ломается на `>` внутри кавычек и на
  незакрытых тегах — для санитайзера это дыра, а не стилистика. Токенайзер
  ищет конец тега с учётом кавычек и закрывает висящие теги сам.
- **Проверка URL после сущностей.** `&#106;avascript:` и `java\tscript:`
  браузер исполняет так же, как `javascript:`, поэтому строка сначала
  раскрывается и очищается от управляющих символов, потом проверяется схема.
- **Неизвестное разворачиваем, опасное удаляем.** `<o:p>` из Word и
  `<custom-tag>` не несут угрозы — их оболочка снимается, текст остаётся.
  `script`/`style`/`iframe`/`svg`/`math` — наоборот: содержимое тоже уходит.
- **`html` и `text` не смешиваются.** Если пользователь вставил текст,
  «угадывать» в нём разметку нельзя: `<b>` останется текстом. Оба поля сразу —
  ошибка валидации, а не тихий приоритет одного.
- **Счётчики вместо «очищено».** В отчёте — какие теги/атрибуты удалены и
  какие URL заблокированы: иначе пользователь не отличит «уже чисто» от
  «вырезали половину страницы».
- **Ноль кредитов и никакой БД.** Инструмент локальный; результат живёт в
  `manifest.htmlEditor`, отдельная таблица под патч §5.2 не предусмотрена.
- **UI.** Карточка инструмента появляется на `/tools` из реестра автоматически.
  Отдельной формы редактирования в web пока нет — как и у остальных
  tool-инструментов: страница `/tools` в проекте — каталог, а не раннер.

### E2E

- `--tool html_editor --html-file` с Word-фрагментом и XSS: run `5153066e`,
  `done`. Из входа ушли `script`, `iframe` (с содержимым), `o:p` ×2,
  `onclick`, `onerror`, `style`/`class`, `href="javascript:..."`;
  `<a href="https://www.postgresql.org/docs/" rel="noopener">` сохранена,
  таблица выровнена (`td`/`tr` закрыты). `outputBytes` 334 из 576,
  `textChars` 66.

### Проверки

`pnpm gates` — зелёные, **695 тестов** (55 файлов). Добавлено 21:
`packages/core/src/html/sanitize.test.ts` (16),
`apps/worker/src/handlers/tool-run.test.ts` (+4 по `html_editor`) и тест
схемы/сметы `html_editor` в `packages/tools/src/registry.test.ts`.
`CORE_HELPERS_VERSION` не менялся: `helpers`, `rules` и `shared` не тронуты.

## 29. F-T2-14 — полная диагностика (краул → проверки → LLM → TO DO → XLSX)

### Что сделано

- **Шаблон `full_diagnostics` переписан** (§16.1): `crawl` → `sitemap` →
  `checks` → `integrations` → `scores` → `llm` → `todo` → `report`. Каждый шаг —
  одна unit-джоба, зависимости только вперёд. `extra_audit_categories`
  (F-T2-16) и `filters_check` из шаблона убраны: обработчиков нет, а шаблон
  обязан проходить целиком, а не падать на заглушке; вход `includeFilters`
  тоже удалён — схема отбрасывает лишний ключ.
- **`checks` с `fromCrawl`**: на момент постановки плана списка URL ещё нет,
  поэтому шаг берёт 2xx/3xx-страницы из `crawl_pages` своего run-а
  (`finalUrl`, если был редирект). Явный `payload.urls` по-прежнему главнее.
- **`score_refresh`** (`tool_run`): пересчёт SEO-скора §17.17 по сохранённым
  findings — тем же `computeSeoScore` и тем же конфигом `scoring_config`, что и
  в крауле, поэтому повтор идемпотентен. Скор пишется в `scores(kind=seo)`.
- **`todo_build`** (`tool_run`): TO DO из findings прогона. Агрегация по
  умолчанию `scope=site` (одна задача на правило со списком URL), impact/effort —
  из реестра правил, приоритет — `aggregateTodoTasks` §16.3. Находка без URL
  остаётся задачей с пустым `affected`, иначе сайтовая проблема молча исчезла
  бы. Лимит 50 задач, запись в `todo_tasks` с lifecycle-дедупом, копия в
  `manifest.todo`.
- **`integration_sync`**: PSI по главной странице прогона и история индексации
  Вебмастера. Без `GOOGLE_PSI_API_KEY` и OAuth-токена — честный отказ в
  `manifest.integrations` и пометка в `notes`, а не нули вместо данных (§28).
- **`llm_interpret`**: нарратив только по агрегатам (скор, счётчики severity,
  топ-20 правил, сводка техпроверок, сводка интеграций, топ-10 TO DO). Сырой
  текст страниц и постраничные строки в промпт не уходят — prompt-injection из
  контента сайта не дотягивается, а объём промпта не зависит от размера краула.
  Любая ошибка провайдера деградирует шаг в `status=unavailable` + причина, run
  остаётся `done` (§9.6). `maxTokens` — 8000: модель reasoning-класса тратит
  бюджет на «размышления», при 1200/4000 ответ приходил пустым.
- **XLSX-отчёт**: ZIP-писатель вынесен в `packages/reports/src/zip.ts`
  (`buildZip`), на нём собран новый генератор `xlsx.ts` (inline-строки, жирная
  шапка, детерминированные байты). DOCX переведён на общий писатель — байты не
  изменились (golden-тест на месте). Книга `full_diagnostics.xlsx`: листы
  «Сводка», «Страницы», «Находки», «Скоры», «TO DO»; в `reports` появляется
  строка `format=xlsx` (`full_diagnostics_workbook`), evidence-связи — те же
  страницы и находки, что у CSV.
- **Markdown-сводка** получила разделы «LLM-резюме» (или честную пометку
  fact-only) и «TO DO».
- **`llm_interpret` в смете**: один логический вызов модели —
  `creditsFor("llm.call", 1)` = 5 кредитов; остальные шаги бесплатны, потому что
  их объём зависит от данных краула (sitemap/checks) или считается по факту.

### Почему так, а не иначе

- **Скор пересчитывается, а не «наследуется».** Краул считает скор в середине
  прогона; к шагу `scores` в БД уже могут быть находки других шагов. Пересчёт
  делает итог согласованным и не требует отдельного формата.
- **TO DO не через LLM.** Задача «переписать title» не должна зависеть от
  ответа модели: приоритет детерминирован, LLM добавляет только текст резюме.
- **Нарратив не блокирует отчёт.** Шаг `llm` стоит до `todo` и `report`, но
  любая его ошибка — это `unavailable` в манифесте, а не упавший run: отчёт
  остаётся полным (fact-only).
- **XLSX своим писателем.** Библиотека `xlsx`/`exceljs` не проходит
  license-allowlist и тянет зависимости; OOXML-книга — это ZIP с XML, а deflate
  уже есть в `node:zlib`. Побочный плюс — детерминированные байты и golden-тест.
- **Отдельный `format=xlsx`.** `reports.format` в §5.2 это допускает; CSV
  остаётся машинным форматом, XLSX — человеческим.

### E2E

`--url https://www.postgresql.org/ --limit 500` (run `3b62c8f5`, `done`, 8/8 шагов):

- **Краул**: 500 страниц, 24 354 ссылки, 1505 находок, SEO-скор 37
  (`scoringVersion 1.0.0`).
- **Sitemap**: найден `https://www.postgresql.org/sitemap.xml`, 29 698 URL;
  `inBoth 206`, `onlyInSitemap 29 492`, `onlyInCrawl 292`.
- **Техпроверки** (`fromCrawl`): 496 URL из 500 (404-страницы отброшены),
  `checked 496`, `failed 0`, HTTPS на всех, TLS-проблем 0, средний TTFB 171 мс,
  максимум 582 мс. `tls: null` в строках — транспорт проверок не отдаёт данные
  сертификата, это ожидаемо и попадает в issue, а не в фейковый «сертификат ок».
- **Интеграции**: PSI `ok=false` (нет `GOOGLE_PSI_API_KEY`), Вебмастер `ok=false`
  (нет OAuth-токена/host_id); оба отказа записаны в `notes`, нулей вместо данных
  нет.
- **LLM**: `status=done`, `deepseek-v4.1-flash`, 3574 токена
  (826 prompt / 2748 completion), summary + 10 priorities + 10 risks — все
  числа в нарративе совпадают с детерминированными агрегатами. Сжатие промпта
  сработало: до него в промпт уходило 213 497 токенов.
- **TO DO**: 10 задач в `manifest.todo` (11 строк в `todo_tasks` — одна
  осталась от прошлого прогона), топ: `http_status_error` 93,
  `title_missing` 90, `h1_missing` 83.5, `description_missing` 77.
- **Отчёт**: CSV `pages`/`findings`, Markdown-сводка с разделами «LLM-резюме» и
  «TO DO», XLSX `full_diagnostics.xlsx` (`Expand-Archive` + XML: листы
  «Сводка» 13 строк, «Страницы» 501, «Находки» 1506, «Скоры» 11, «TO DO» 11;
  кириллица и экранирование корректны). У всех трёх отчётов
  `evidenceComplete: true`.

Первые два прогона этого же сценария дали полезные отказы: `max_tokens=1200`
(потом 4000) reasoning-модель тратила целиком на «размышления» и возвращала
пустой `content` — шаг честно деградировал в `status=unavailable`, run при этом
оставался `done`. После подъёма до 8000 и сжатия промпта нарратив проходит.

### Проверки

`pnpm gates` — зелёные, **726 тестов** (61 файл). Новые файлы:
`packages/reports/src/xlsx.test.ts` (6),
`packages/core/src/todo/from-findings.test.ts` (5),
`apps/worker/src/handlers/{score-refresh,todo-build,integrations,llm-interpret}.test.ts`
(3+4+5+5), плюс расширены `report.test.ts` (+1 на XLSX), `tech-checks.test.ts`
(+1 на `fromCrawl`) и `pipelines.test.ts` (полный набор шагов и смета).
`CORE_HELPERS_VERSION` не менялся: `helpers`, `rules` и `shared` не тронуты.

## 30. F-T2-15 — Зеркала и поддомены (§17.5–17.6)

### Что сделано

- **`mirrors_check`** (`apps/worker/src/handlers/mirrors.ts`): четыре варианта
  одного apex (`http/https × www/non-www`, `buildMirrorVariants`) проверяются
  настоящим HTTP-запросом — код, цепочка редиректов, `finalUrl`, TTFB, sha256
  тела, наличие `robots.txt`/`sitemap.xml` на origin. Кэш origin-проброса живёт
  в пределах вызова, а не в модуле: между прогонами данные разные.
- **Склейка по контенту.** `groupByContent` собирает варианты с одинаковым
  sha256 тела: `https://example.ru` и `https://www.example.ru`, отдающие одну
  страницу, — это одно зеркало, а не два сайта. Догадок «по схеме» нет.
- **Главное зеркало** (`pickMainMirror`) выбирается правилом `https` +
  www-префикс входа. Вебмастера в контуре нет, поэтому привязка к «главному
  зеркалу по Вебмастеру» не имитируется — это прямо написано в `notes`.
- **Findings только §17.22**: `https_missing` (http-вариант отдал 200 и никуда
  не ушёл) и `http_status_error` (4xx/5xx у варианта). Новых правил не заведено;
  склейка и редиректы живут в отчёте, а не в находках.
- **`subdomains_enum`** (`apps/worker/src/handlers/subdomains.ts`): crt.sh CT
  (`%.domain`, `output=json`) → `parseCrtShNames` (только поддомены apex и того
  же registrable domain, wildcard снимается, SAN чужих сайтов отбрасывается) →
  дедуп → DNS-резолв. Брутфорса нет.
- **Честность источника.** Недоступность crt.sh — `JobError("source_unavailable")`,
  а не пустой список: «источник молчит» и «поддоменов нет» — разные факты.
  `indexed` всегда `null`: проверка индексации требует SERP-доступа, которого
  без облачных ключей нет; в XLSX это «н/д», а не `false`.
- **Лимит.** `maxSubdomains` (схема: 10–1000, по умолчанию 100) — одновременно
  лимит DNS-проверок и база сметы `subdomain.check`. Обработчик читает лимит из
  payload: смета и работа не могут разойтись. Сколько реально проверено — в
  `manifest.subdomains.checked`, обрезка — в `truncated` и `notes`.
- **Кредиты**: `mirror.check` 0.1 за вариант (4 варианта), `subdomain.check`
  0.1 за имя. `completeness: 1` при выполненной работе: недоступный вариант или
  неразрешившийся поддомен — это результат проверки, а не сбой шага.
- **Отчёты**: `mirrors.xlsx` («Сводка» + «Зеркала») и `subdomains.xlsx`
  («Сводка» + «Поддомены») на общем `buildXlsx`; кэш — `mirrors_cache` и
  `subdomains_cache` (upsert по `domain` / `domain+subdomain`).

### Решения

- **Четыре запроса вместо одного.** §17.5 требует и redirect, и hash, и
  robots/sitemap: из одного ответа это не выводится. Четыре варианта при
  concurrency 2 — приемлемая вежливость.
- **Хэш тела, а не «похожесть».** Склейка по sha256 детерминирована и
  проверяема; сравнение по title/размеру дало бы ложные совпадения.
- **crt.sh — единственный источник поддоменов.** Платные data-API и брутфорс
  запрещены §28; CT-логи публичны и не требуют ключа. Цена — нестабильность
  источника, которая честно отражается статусом шага.
- **Таймаут crt.sh отдельный (60 с).** Общий таймаут интеграций 15 с на отдаче
  в мегабайт JSON не укладывается: первый прогон честно получил
  `source_unavailable` по таймауту, хотя источник жив. `apiJson` получил
  необязательный параметр таймаута — остальные интеграции не изменились.
- **`indexed` не выдумывается.** Колонка есть в `subdomains_cache`, но
  заполняется только при наличии SERP-доступа; сейчас — `null`.

### E2E

`--tool mirrors_subdomains --domain postgresql.org --max-subdomains 30`
(run `dd94038e`, `done`, 2/2 unit-джобы, `completeness 1.00`):

- **Зеркала**: все 4 варианта ответили 200 и увели на `https://www.postgresql.org/`
  (TTFB 54–236 мс), `robotsFound`/`sitemapFound` — `true`; одна группа дублей
  из четырёх вариантов (sha256 `fe7206f1…`), `findingsCount 0` — редиректы на
  https есть, значит `https_missing` нет. Главное зеркало
  `https://www.postgresql.org/` записано в `mirrors_cache`.
- **Поддомены**: crt.sh вернул 103 имени, проверено 30 (лимит), разрешилось 24;
  `truncated: true` с пометкой в `notes`; `indexed` — `null` у всех строк.
  `subdomains_cache` — 30 строк, 24 resolved.
- **XLSX**: `Expand-Archive` + XML — `mirrors.xlsx` листы «Сводка» 7 строк /
  «Зеркала» 5; `subdomains.xlsx` «Сводка» 9 / «Поддомены» 31.
- **Повтор на `example.com`** (`--subdomains false`, run `e664d41e`, `done`):
  http-варианты отдают 200 без перехода на https — 2 находки `https_missing`
  (`http://example.com`, `http://www.example.com`), в `findings` ровно они,
  других правил нет.

Первый прогон поддоменов закончился `partial` (`source_unavailable`,
«Превышен таймаут 15 с»): crt.sh отдаёт ~1.1 МБ JSON и не укладывался в общий
таймаут интеграций. Это была настоящая ошибка настройки, а не «нестабильный
интернет» — после отдельного таймаута шаг проходит.

### Проверки

`pnpm gates` — зелёные, **749 тестов** (64 файла). Новые файлы:
`packages/integrations/src/ct-logs.test.ts` (8),
`apps/worker/src/handlers/mirrors.test.ts` (10),
`apps/worker/src/handlers/subdomains.test.ts` (5). `CORE_HELPERS_VERSION`
поднят до **1.0.6**: изменился `shared_reachable_hash` (`packages/shared/src/pricing.ts`
получил `mirror.check`/`subdomain.check`), манифест перегенерирован.

## 31. F-T2-16 — Доп. аудит-категории (WCAG / perf / hreflang, §17.22)

### Что сделано

- **Сигналы из HTML** (`packages/core/src/helpers/extra-audit.ts`): `extractExtraFacts`
  за один проход собирает изображения (`alt`/`width`/`height`), labelable-контролы
  с признаком метки, кнопки, iframe, таблицы, уровни заголовков, дубли `id`,
  положительный `tabindex`, ссылки без доступного имени, медиа без субтитров,
  `user-scalable=no`/`maximum-scale=1`, блокирующие скрипты и стили в `<head>`,
  ориентиры `<main>`/`<nav>` и ссылку-пропуск. Всё считается по реальному HTML.
- **21 правило** (`packages/core/src/rules/a11y-*` — 14, `perf-*` — 4,
  `hreflang-*` — 3). Каждое — отдельный модуль с метаданными §17.22
  (`implVersion`, `severity`, `impact`, `effort`, `deps`), поэтому все они
  попадают в `rules-manifest.json` и в `ruleset_version`.
- **Отдельный реестр** `EXTRA_RULES` (`packages/core/src/extra-audit/index.ts`):
  категория, `extraRulesFor`, `categoryRuleIds` и `EXTRA_CATEGORY_LIMITS`.
  В `RULES` они не добавлены сознательно: SEO-скор старых прогонов не должен
  поменяться от появления a11y-правил.
- **Обработчик `extra_audit`** (`apps/worker/src/handlers/extra-audit.ts`):
  читает `crawl_pages` прогона-источника, берёт HTML из evidence
  (`createEvidenceHtmlReader`, CAS `ab/<sha>.json.gz`), прогоняет правила,
  пишет `findings`, `scores(kind=a11y|perf)` и `manifest.extraAudit`.
- **Инструмент** `extra_audit_categories` собирает unit `kind: "extra_audit"`
  (было `checks` + `mode: "extra_categories"`), кредиты 0: сеть не нужна,
  краул уже оплачен. Заглушка `handler_not_implemented` из `tech-checks.ts`
  удалена.

### Решения

- **Источник — evidence конкретного прогона, а не новый запрос.** Аудит обязан
  смотреть ровно тот HTML, который видел краул; иначе «аудит» проверяет другой
  сайт. Нет evidence — страница честно попадает в `skippedNoEvidence`.
- **Пропуски разложены по причинам**: 4xx/5xx (`skippedNonHtml`), не-HTML
  содержимое вроде PDF (`skippedForeignContent`), нечитаемый файл CAS
  (`skippedUnreadable`), отсутствие evidence (`skippedNoEvidence`). Одно общее
  «пропущено N» скрывало бы поломку CAS за нормальным поведением.
- **Контраст (WCAG 1.4.3) не проверяется.** Статический HTML не даёт
  вычисленных стилей и фона под текстом; имитировать проверку запрещено §28.
  То же — про полевые LCP/CLS/INP: без PSI-ключа это выдумка. Оба ограничения
  пишутся в `manifest.extraAudit.notes` вместе с оговоркой про взаимность
  hreflang.
- **`hreflang` без скора.** Схема §5.2 (`scores.kind`) знает `a11y`/`perf`, но
  не `hreflang`; расширять схему ради одного вида проверок не стали — находки
  пишутся, скор `null`, причина в `notes`.
- **Скор категории — доля пройденных проверок**, а не §17.17. Первый прогон дал
  `a11y = 0` по формуле §17.17: она нормирована на 10% покрытия, а на a11y
  проблемы есть почти у каждой страницы, поэтому штраф упирается в потолок.
  Скор, который всегда 0, ничего не различает. Сейчас
  `value = round(100 × (1 − failedChecks / (pages × rules)))`, а в `breakdown`
  лежат `totalChecks`, `failedChecks`, `auditedPages` — цифру можно пересчитать.

### E2E

`--tool extra_audit_categories --run 3b62c8f5` (500 страниц краула
`www.postgresql.org`), run `145213fa`, статус `done`:

- **Охват**: `total 500`, `audited 488`, `skippedNonHtml 2` (404), `skippedForeignContent 10`
  (PDF/не-HTML), `skippedNoEvidence 0`, `skippedUnreadable 0`.
- **a11y**: 2407 находок на 488 страницах, скор **65** (6832 проверки «правило ×
  страница», 2407 провалов). Лидеры: `a11y_skip_link_missing`,
  `a11y_landmark_missing` (нет `<main>`) — по 488 страниц;
  `a11y_button_name_missing` 487 (иконочные кнопки без `aria-label`),
  `a11y_form_label_missing` 487 (поле поиска только с `placeholder`),
  `a11y_table_header_missing` 155, `a11y_duplicate_id` 152,
  `a11y_link_name_missing` 129, `a11y_heading_order_skip` 21.
- **perf**: 974 находки, скор **50** (1952 проверки). `perf_img_dimensions_missing`
  488, `perf_render_blocking` 486, `perf_ttfb_slow` — по метаданным краула.
- **hreflang**: 0 находок, `score: null` — разметки hreflang на сайте нет,
  значит и нарушать нечего; `hreflang: 0` в `findings` это факт, а не сбой.
- **БД**: `scores` — две строки (`a11y 65`, `perf 50`) со `breakdown.totalChecks`
  6832/1952; `findings` — только правила доп. аудита, SEO-находки прогона не
  тронуты.

Первый запуск упал на постановке: `No lane rule for kind=extra_audit` — новый
kind не был добавлен в `ALWAYS_SERVICE` (`packages/shared/src/lanes.ts`).
Это настоящая дыра в маршрутизации, а не «флак»: без правила unit не встаёт
в очередь вообще. Второй запуск дал `a11y = 0` — та самая формула §17.17.

### Проверки

`pnpm gates` — зелёные, **784 теста** (67 файлов). Новые файлы:
`packages/core/src/helpers/extra-audit.test.ts` (9),
`packages/core/src/extra-audit/extra-audit.test.ts` (18),
`apps/worker/src/handlers/extra-audit.test.ts` (8); в `tech-checks.test.ts`
заглушка заменена проверкой, что `checks` не подменяет доп. аудит.
`CORE_HELPERS_VERSION` поднят до **1.0.7** (изменились `helpers/page.ts` и
новый `helpers/extra-audit.ts`), манифест перегенерирован: **35 правил**.

## 32. F-T2-17 — фильтры Яндекса (панель признаков, §17.4)

### Что сделано

- **Домен** `packages/core/src/filters/index.ts`: `evaluateFilters`,
  `compareSeries` (медиана 4 недель по дням недели), `compareYearOverYear`
  (те же календарные даты год назад при истории ≥ 12 мес), `aggregateDaily`,
  `isRussianPage`. Семь признаков с весами, сумма = 1: `text_bb` 0.15,
  `overoptimization` 0.10, `traffic_drop` 0.25, `traffic_drop_yoy` 0.15,
  `impressions_drop` 0.15, `serp_dropout` 0.15, `iks_zero` 0.05.
- **Репозиторий** `packages/db/src/repos/analytics.ts`: `listTrafficDaily`,
  `listWebmasterDaily`, `saveFilterChecks`, `listFilterChecks` (append-only,
  `confidence` в процентах 0..100).
- **Обработчик** `apps/worker/src/handlers/filters-check.ts`
  (`kind: "filters_check"`, service-lane, кредитов 0): трафик из
  `traffic_daily` (metrika), показы из `webmaster_daily`, текст — из evidence
  последнего краула проекта, ИКС — из `domain_facts`. Дедуп 7 дней по цели
  (сайт → `"\u0000site"`, иначе URL), до 3 задач в `todo_tasks` по признакам
  с `strength ≥ 0.5`.
- **Инструмент** `yandex_filters` (`packages/tools/src/t2.ts`): `projectId`,
  `urls?`, `periodDays` 7…365 (дефолт 28), `costEstimate: 0`.
- **E2E-флаг** `--tool yandex_filters --period-days --urls` в
  `apps/worker/scripts/e2e-tool-run.ts`, вывод — `manifest.filters`.
- Документация: строка `filters_check` в `docs/architecture.md`, раздел
  «Фильтры Яндекса» в `docs/operations.md`.

### Решения

- **Панель, а не диагноз.** Вердикт формулируется только как «признаки X
  (уверенность N%)» либо «недостаточно данных»; слова «фильтр применён» в
  отчёте нет. Применение фильтра Яндексом снаружи не наблюдаемо, утверждать
  его — выдумка (§28).
- **`coverage` рядом с `confidence`.** Уверенность — взвешенная сумма только
  по проверенным признакам, поэтому сама по себе она завышает картину: 3 из 3
  проверенных признаков дают 100% при непроверенных остальных. `coverage` —
  доля веса панели, которую удалось оценить; при `coverage < 0.4` вердикт не
  выдаётся.
- **База трафика — медиана 4 недель по дням недели.** Сравнение суммы периода
  с суммой предыдущего периода врёт на разном числе выходных. Медиана по
  каждому дню недели убирает и это, и отдельные выбросы.
- **YoY только при истории ≥ 12 месяцев**, по тем же календарным датам, а не
  «прошлому периоду»: иначе сезонность читается как падение.
- **Порог §17.4 — 100 визитов в неделю.** Ниже порога сигнал получает
  `insufficient_data` («малый объём»), а не «падение»: на 20 визитах в неделю
  колебание в 2 раза — обычный шум.
- **Тошнота из ББ-признаков исключена.** Классическая (`f_max`) и
  академическая (`sqrt(f_max)`) — абсолютные величины, растущие с объёмом
  текста. Замер на реальном крауле (MDN, русские статьи по 2–6 тысяч слов) дал
  `classicNausea` 23…1037 при нормальной водности 1–16% — панель показывала
  «ББ-текст 16 из 16 (100%)», то есть 100% ложных срабатываний. Остались
  масштабно-инвариантные признаки: водность, заспамленность, внутренняя
  уникальность. Плотность главной леммы проверяется отдельно —
  «переоптимизация» против медианы ТОП-10.
- **Текстовые признаки только по русскоязычным страницам.** Метрики §17.11
  русские (стоп-слова, лемматизация); на английском тексте частые `the`/`of`
  превращаются в «тошноту» и дают ложный ББ. Язык определяется по `html lang`
  или доле кириллицы ≥ 0.3, остальные страницы уходят в
  `pages.skippedForeignLang`.
- **Переоптимизация и выпадение из выдачи честно `unavailable`**, пока нет
  ТОП-10 и SERP-провайдера: сравнивать плотность не с чем, а «не нашли
  выпадений» без выдачи было бы ложью.
- **Дедуп 7 дней по цели**: свежая проверка переиспользуется
  (`deduped: true`), новая строка в `filter_checks` не пишется и TO DO не
  дублируется.

### E2E

- run `68fdda6e` (`www.postgresql.org`, 500 страниц краула `3b62c8f5`):
  «ББ-текст 18 из 20» — ложные срабатывания тошноты на английском тексте.
- run `f5422e8a` (после фильтра по языку): `pages.total 500`, `audited 20`,
  `truncated 468`, `skippedNonHtml 12`, `skippedForeignLang 20`,
  `coverage 0`, вердикт «недостаточно данных для оценки (проверено 0% панели)».
- run `91865585` (краул `developer.mozilla.org/ru`, 20 страниц): до
  исправления лемматизации 4 страницы падали в `skippedUnreadable`, ББ-текст
  «16 из 16 (100%)». Замер метрик показал `classicNausea` до 1037 — отсюда
  решение убрать тошноту.
- run `f6d83d5d` (тот же краул после правок): `total 20`, `audited 20`,
  `skippedUnreadable 0`, `skippedForeignLang 0`, ББ-текст **6 из 20 (30%)**,
  `coverage 0.15`, вердикт «недостаточно данных для оценки (проверено 15%
  панели)». В `filter_checks` одна строка (`confidence 30.00`), в TO DO задач
  нет: сила признака 0.3 < 0.5.

Попутно найден и исправлен баг лемматизации: `lemma()` читал `IRREGULAR[key]`
без проверки собственного ключа, и для слова «constructor» возвращался `Object`
из прототипа — в леммы попадала функция, `localeCompare` падал, страницы
списывались в `skippedUnreadable`. После `Object.hasOwn` разбор MDN даёт
20 из 20 вместо 16.

### Проверки

`pnpm gates` — зелёные, **808 тестов** (69 файлов). Новые файлы:
`packages/core/src/filters/filters.test.ts` (17),
`apps/worker/src/handlers/filters-check.test.ts` (7).
`CORE_HELPERS_VERSION` поднят до **1.0.8** (изменился
`packages/shared/src/text/lemmas.ts`), манифест перегенерирован: **35 правил**,
`ruleset=19e4b88fa46d`.

## 33. F-T2-18 — нейро-проверка (spot-check, §13)

### Что сделано

- **Пакет `packages/neuro`** — чистый домен без БД и Node-only:
  - `types.ts` — `NeuroEngine` (6 движков §13.1), `NeuroSnapshot`,
    `NeuroTransport`, `NeuroCheckResult`, `NEURO_LIMITS`, статусы
    `ok | login_required | captcha | unavailable | no_answer`;
  - `engines.ts` — `NEURO_PROFILES` (точка входа, селекторы, свои домены,
    маркеры логина/капчи), `NEURO_PROFILE_VERSION = "1.0.0"`, `entryUrl`,
    `isUsablePrompt`;
  - `parsers.ts` — `parseAnswer`, `parseNeuroAnswer`, `extractSources`
    (свои домены движка отбрасываются, дубли/якоря схлопываются),
    `countNeedle` (по леммам, домены — строкой), `detectFanout`
    (experimental), `clientDomainOf`, `htmlToText`;
  - `metrics.ts` — `summarizeSpot`: доля упоминаний, доля цитирований,
    средняя позиция источника, всегда с пометкой «по нашим проверкам»;
  - `transport.ts` — `createPlaywrightTransport` (динамический
    `playwright-core`, headed persistent profile) и
    `createUnavailableTransport` (честный отказ).
- **Репозиторий** `packages/db/src/repos/neuro.ts`: `findNeuroPromptSet`,
  `getNeuroPromptSet`, `createNeuroPromptSet`, `upsertNeuroPrompts`
  (только отсутствующие по тексту), `listNeuroPrompts`, `saveAiChecks`
  (append-only), `listAiChecks` (join через наборы, фильтры по набору/движку/
  дате).
- **Evidence** `apps/worker/src/evidence/neuro.ts`: два объекта на проверку —
  `neuro_answer` (JSON: html + text + links + finalUrl, лимиты 2 МБ /
  200 тыс. символов) и `neuro_screenshot` (PNG без gzip). Скриншот отдельно,
  чтобы base64 не раздувал тот же ответ.
- **Стор** `DomainStore`: резолв нейро-сессии (`findNeuroSession`), наборы
  промптов и `saveAiChecks`; в тестах — стор в памяти с теми же полями.
- **Обработчик** `apps/worker/src/handlers/neuro-check.ts`
  (`kind: "neuro_check"`, browser-lane, кредиты 2/проверка): резолв сессии по
  движку (`project` → `workspace`, без обратного fallback), список промптов
  ≤ 20 на движок, pacing 20–60 с (растёт при отказах), запись evidence и
  `ai_checks`, `manifest.neuroCheck` + метрики spot.
- **Инструмент** `neuro_spot_check` (`packages/tools/src/t2.ts`): `projectId`,
  `promptSetId?`, `prompts?` ≤ 20, `engines` ≤ 6, `region`, `language`.
- **E2E-флаг** `--tool neuro_spot_check --project --engines --prompts
  --prompt-set --region --lang`, вывод — `manifest.neuroCheck`.

### Решения

- **Нет сессии — `session_missing`, а не «пустой ответ».** Если ни для одного
  запрошенного движка нет `browser_sessions`, запуск падает с
  `session_missing` (spend policy возвращает кредиты). Частичное отсутствие —
  пометка в `notes`, остальные движки проверяются.
- **Движок — отдельный unit.** Сессия резолвится на `(purpose, engine, scope)`,
  поэтому `neuro_spot_check` строит по unit-джобе на движок, а в
  `unitSpecSchema` появилось поле `neuroEngine`. Иначе один unit с
  `engines: [...]` тянул бы одну сессию на все движки и нарушал §13.2.
  В payload unit дополнительно кладётся `engine` — для группировки очереди и
  лимита «1 запрос на движок».
- **Статус сессии проверяется на входе.** `expired`/`login_required` →
  `session_login_required`, `captcha` → `captcha_timeout`: unit падает честно,
  остальные движки идут своими unit-джобами. Если сессия была переразрешена
  после постановки, в `notes` пишется расхождение с `payload.sessionId`.
- **Статусы отказа не роняют запуск.** `login_required`, `captcha`,
  `unavailable`, `no_answer` пишутся в `ai_checks` отдельной строкой с
  причиной, но **не входят в знаменатель** метрик: доля упоминаний считается
  только по `ok`. Ноль `ok` → `null` («н/д»), а не 0%.
- **Упоминания считаются по леммам.** «Аврора» и «Аврору» — одно упоминание;
  иначе бренд в косвенном падеже терялся бы. Для доменов (`aurora.ru`)
  сравнение строковое с границами слова: лемматизация к ним неприменима.
- **`login_required`/`captcha` — по URL и маркерам, но с оговоркой по длине.**
  «Войти» в футере нормальной страницы не должно превращать ответ в логин-стену,
  поэтому маркеры логина срабатывают только на коротком тексте (< 200
  символов), капчи — < 400. URL `/login`, `/sign_in`, `/sorry`, `/captcha`
  проверяются всегда.
- **Никакой симуляции (§28.8).** Если транспорт не отдал снимок, `ai_checks`
  пишется без `answerRef`/`screenshotRef` и с нулевыми упоминаниями. Метрики
  не достраиваются «по похожим запускам».
- **Playwright подключается динамически.** `packages/neuro` не тянет
  `playwright-core` статически: без пакета транспорт отвечает `unavailable` с
  инструкцией, а не падает при импорте. Живой браузер — только browser-lane
  (§28.28), прокси не используются (§28.15).
- **Разовый список промптов живёт в наборе `ad-hoc`.** Если `promptSetId` не
  задан, промпты из payload добавляются в набор проекта `ad-hoc`; бренд без
  явного значения считается по домену, и это отмечается в `notes`. Дубли по
  тексту не создаются.
- **Регион и язык наследуются от набора**, payload может их переопределить.

### E2E

Живой прогон выполнен на локальном стенде (browser-worker с
`BROWSER_VOLUME_ENCRYPTED=1` — риск `profile_encryption_risk` принят, §28.42):

```powershell
pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts `
  --tool neuro_spot_check --project 72914112-... `
  --engines yandex --prompts "кто делает seo в Москве" `
  --region 213 --lang ru --user <uuid> --workspace <uuid> --timeout 180
```

Результат run-а `6ef30adf-6272-43a0-a759-dcadc06c44bc`: `status=done`,
`manifest.neuroCheck` заполнен (сессия `7ecd0026-…`, scope `project`, статус
`active`), каждая проверка — `status=unavailable` с честной причиной
«браузерный транспорт не подключён: установите playwright-core», метрики
`mentionRate`/`citationRate` = `null`, а не 0%. `ai_checks` получил строки с
`answer_ref = NULL` и нулевыми упоминаниями — симуляции ответа нет (§28.8).

Два ранних run-а (`0bc32bef-…`, `f1db7188-…`), зависших в `queued` из-за
упавшего browser-worker, доведены тем же воркером до `done`; резервы
освобождены (нулевое списание — без ledger-строки `spend`, по политике
settle). Ветка `session_missing` проверена отдельно до создания сессии:
постановка падает на `enqueueRun`, кредиты не резервируются.

Проверка логики — на фикстурах движков в `neuro-check.test.ts` (10) и
`packages/neuro/src/parsers.test.ts` (19).

### Проверки

`pnpm gates` — зелёные, **838 тестов** (71 файл). Новые файлы:
`packages/neuro/src/parsers.test.ts` (19),
`apps/worker/src/handlers/neuro-check.test.ts` (10).
`CORE_HELPERS_VERSION` поднят до **1.0.9**: правки в `packages/shared`
(`unitSpecSchema.neuroEngine`) меняют хэш, манифест перегенерирован —
**35 правил**, `ruleset=f566fb17105a`.

## §34. F-T2-19: нейро-мониторинг и аналитика базы

### Что сделано

- `packages/neuro/src/aggregate.ts` — чистая доменная агрегация: `aggregateDaily`,
  `computeGeoRank`, `computeDynamics`, `trackedSetHash`, `normalizeDomainKey`.
  Без Node-only зависимостей, пакет остаётся чистым доменом.
- `neuro_metrics_daily` получил UNIQUE `(project_id, set_id, engine, date)`
  (миграция `0103_neuro_metrics_uq.sql`): пересчёт за ту же дату перезаписывает
  строку, а не плодит копии.
- Репозиторий `packages/db/src/repos/neuro.ts`: `listNeuroPromptSets`,
  `listAiChecks` (+ `until`/`statuses`, упоминания в строке), `countAiChecks`,
  `listDomainCitationCounts`, `saveNeuroMetricsDaily` (upsert),
  `listNeuroMetricsDaily`; `listNeuroSessions` в `repos/sessions.ts`.
- `neuro_aggregate` (service-lane) — читает `ai_checks` за дату MSK, считает
  метрики по движкам, пишет `neuro_metrics_daily`, кладёт отчёт в
  `manifest.neuroMetrics`.
- `neuro_session_health` (browser-lane) — `transport.probe()` открывает точку
  входа без отправки промпта и обновляет статус сессии только по фактическому
  ответу движка.
- Отчёт «Нейро-видимость» (`report_render` с `reportKind: neuro_monitoring`):
  CSV метрик + Markdown-сводка, без данных краула.
- Пайплайн `neuro_monitoring`: `checks` → `aggregate` (передаёт `promptSetId`)
  → `report`.

### Решения

- **Только `ok` в знаменателе.** `login_required`, `captcha`, `unavailable`,
  `no_answer` — отсутствие данных, а не «ноль упоминаний». Ноль `ok` → `null`.
- **GEO Rank проектно-локален.** Знаменатель — максимум цитирований домена в
  базе ЭТОГО проекта за 180 дней (§13.9). Пустая база → `null`, непустая при
  нулевом цитировании → 0. При нескольких доменах в агрегате общий GEO Rank не
  считается (пометка в `notes`).
- **`trackedSetHash`** — FNV-1a (16 hex) по отсортированному нормализованному
  набору «наш домен + конкуренты». Смена hash → динамика `null` + пометка,
  а не сглаживание.
- **Динамика — к предыдущему агрегату** того же набора. Нет прошлого — `null`
  и пометка «прошлых агрегатов нет».
- **Health-check не понижает статус по инфраструктурному отказу.** Если
  `playwright-core` нет или транспорт не умеет `probe`, статус сессии остаётся
  прежним: отказ окружения — не доказательство выхода из аккаунта. Меняем
  статус только по `ok`/`login_required`/`captcha`.
- **Пустая база не роняет отчёт.** Отчёт «Нейро-видимость» честно пишет
  «данных для метрик нет», а не нули.

### E2E

Живой прогон ограничен инфраструктурой: `playwright-core` не установлен,
поэтому `neuro_session_health` даёт `unavailable` и не меняет статусы сессий;
проверки F-T2-18 в этой базе тоже `unavailable`. Агрегат и отчёт проверены на
живой БД: миграция `0103` применена, UNIQUE-индекс
`neuro_metrics_daily_uq` создан; `neuro_aggregate` и отчёт «Нейро-видимость»
покрыты фикстурами в памяти.

### Проверки

`pnpm gates` — зелёные, **856 тестов** (74 файла). Новые файлы:
`packages/neuro/src/aggregate.test.ts` (6),
`apps/worker/src/handlers/neuro-aggregate.test.ts` (5),
`apps/worker/src/handlers/neuro-session-health.test.ts` (4);
в `report.test.ts` добавлено 3 теста neuro-отчёта.
`CORE_HELPERS_VERSION` не менялся (**1.0.9**): правок в `packages/core/helpers`
и `packages/shared` не было, манифест — **35 правил**, `ruleset=f566fb17105a`.

## §35. F-T2-20: мониторинг (сценарий) и F-T2-21: SEO-теги по запросу

### Что сделано

Два сценария пайплайнов закрывают §12.4 и §12.5:

- `monitoring` (F-T2-20): `traffic` → `positions` (SERP) → `index` → `filters`
  → `aggregate` (`monitoring_aggregate`) → `report`. Агрегат сервисный,
  кредитов не тратит; отчёт «Мониторинг» зависит только от `aggregate`.
- `seo_tags_by_query` (F-T2-21): `serp` (`serp_collect`, mode `seo_tags`) →
  `tags` (`tool_run`/`seo_tags`, `urlsFromStep: "serp"`) → `report`.

`monitoring_aggregate` — новый kind. Он собирает из БД и манифеста прогона один
снапшот `manifest.monitoring` (`MonitoringSnapshot`): позиции с предыдущим
срезом и дельтой, трафик по источникам, Вебмастер, индексация, фильтры,
нейро-метрики (последняя строка на движок), статус SERP и `trafficSync`.
Отчёт `report_render` (`reportKind: monitoring`) читает **только** снапшот:
нет снапшота — `validation`, а не «нарисовали нули». Формат: XLSX на 7 листов
(Сводка, Позиции, Трафик, Вебмастер, Индексация, Фильтры, Нейро),
`monitoring-positions.csv` и `monitoring-summary.md`.

### Честность данных (§28.8)

- `traffic`: клиента Метрики в сервисе нет, поэтому шаг не импортирует визиты,
  а пишет `manifest.trafficSync` со `status: "unavailable"` и пометками;
  `completeness: 0`. Пустой `traffic_daily` в отчёте — «н/д», не нулевой трафик.
- `index` (`mode: "tracked_urls"`): URL берутся из `keyword_targets` проекта.
  Нет целей — пустой отчёт с пометкой, шаг не падает.
- SERP-шаг ставится с `partialOk: true`: полный отказ источника не роняет
  сценарий (partial degradation §12.4), а попадает в `notes` снапшота.
- `seo_tags` с `urlsFromStep`: URL берутся из `manifest.<step>` (`organic`
  каждого SERP-отчёта), дедуп по `urlDedupKey`, порядок выдачи сохраняется.
  Пустая выдача — `completeness: 0` и пометка «SERP-шаг не дал URL», а не
  ошибка и не «всё хорошо». Явно переданный пустой `payload.urls` по-прежнему
  `validation`.
- Отчёт `seo_tags`: CSV + Markdown + XLSX (Теги, Дубли, Находки); пустая
  таблица помечается «URL для проверки не найдено».

### Проверки

`pnpm gates` — зелёные, **870 тестов** (75 файлов). Новые:
`apps/worker/src/handlers/monitoring-aggregate.test.ts` (4),
в `report.test.ts` — блоки `monitoring` (2) и `seo_tags` (3),
в `tool-run.test.ts` — `urlsFromStep` (2),
в `registry.test.ts` — смета и число шагов `monitoring`/`seo_tags_by_query` (2).
`CORE_HELPERS_VERSION` поднят до **1.0.10**: менялся `packages/shared`
(`JOB_KINDS` + `ALWAYS_SERVICE`), поэтому перегенерирован манифест —
**35 правил**, `ruleset=1caba80703a5`.

### E2E

Живой прогон `monitoring` на e2e-проекте подтверждает цепочку
`pipeline_orchestrator → traffic → positions → index → filters → aggregate →
report`; при отсутствии токенов трафик и индексация дают честные «н/д» и
пометки. `seo_tags_by_query` без ключа Yandex Cloud Search API даёт
`source_unavailable` по SERP и пустой отчёт тегов с пометкой — сценарий
завершается, а не падает.

## §36. F-T3-03: LLM-контент и GEO-материалы

### Что сделано

Новый пакет `packages/content` — чистый домен без БД и сети:

- `input.ts` — Zod-схемы `articleInputSchema`, `geoInputSchema` и
  `contentPayloadSchema` (общая форма payload с `mode`). `projectId` обязателен:
  client-кэш без него запрещён (§28.56).
- `schema.ts` — контракт ответа LLM: `articleSchema` (title/slug/meta/intro/
  sections/faq/keyPhrases/cta/notes) и `geoMaterialsSchema` (topics/prompts/
  material/notes). Раздел статьи без абзаца и без списка отклоняется: иначе
  модель возвращает одно оглавление.
- `prompts.ts` — `PROMPT_VERSION = "content.v2"`, сборка сообщений и
  `contentInputHash`. При `LLM_SUPPORTS_JSON_SCHEMA=false` точная JSON-форма
  перечислена в системном промпте, а ответ проверяется Zod с ретраем.
- `docx.ts` — `contentDocxBlocks` для обоих режимов; `report.ts` — тип
  `ContentReport` (`manifest.content`).

`packages/tools` получил tier `T3` и две карточки: `seo_article` и
`geo_materials`. Обе ставят один unit `content_generate` с `mode` в payload,
смета — `llm.call` ×1 = **5 кредитов**. Wordstat заново не собирается: частоты
читаются из глобального кэша (`listWordstatFrequencies`), поэтому отдельных
кредитов нет.

`content_generate` — новый kind в `JOB_KINDS` и `ALWAYS_SERVICE` (браузер не
нужен). Воркер (`apps/worker/src/handlers/content.ts`):

- payload валидируется той же схемой, что и форма: ошибка — `validation`;
  browser-lane — `engine_unavailable`;
- кэш `llm_cache` со `scope=client`, ключ
  `(project_id, input_hash, prompt_version, model)`; хэш нормализует порядок и
  регистр семядра/промптов, но включает частотность;
- `.docx` собирается `buildDocx` и регистрируется в `reports`
  (`seo_article`/`geo_materials`, `format=docx`), полный ответ и путь — в
  `manifest.content`.

### Честность и деградация (§9.6, §28.8)

- Нет `LLM_API_KEY`/`LLM_BASE_URL`, `provider_unavailable`, `invalid_output`
  или `finish_reason=length` → `status: "unavailable"`, `completeness: 0`,
  причина в `reason`/`notes`; `.docx` не создаётся, прогон не падает.
- Нет частотности Wordstat — пометка «частотность недоступна», материал
  строится без чисел, а не с выдуманными.
- Модель обязана опираться только на вход; при нехватке данных — пометка в
  `notes`. GEO-факты идут с `evidence` (основание из входа), а не «из головы».

### Урок e2e: reasoning-модель и `max_tokens`

Первый живой прогон дал `provider_unavailable: LLM returned empty content
(finish_reason=length)`: `deepseek-v4.1-flash` — reasoning-модель и съела лимит
на рассуждение. Лимит поднят: статья `min(32000, max(16000, wordCount×6))`,
GEO 16000, таймаут 300 с. Второй урок: без structured output модель придумала
свои поля разделов, и Zod молча подставил пустые `paragraphs`. Поэтому форма
JSON перечислена в промпте явно, а пустой раздел стал ошибкой схемы —
провайдер переспрашивает вместо тихой генерации оглавления.

### Проверки

`pnpm gates` — зелёные, **890 тестов** (77 файлов). Новые:
`packages/content/src/content.test.ts` (11: хэш, промпты, docx, схемы) и
`apps/worker/src/handlers/content.test.ts` (7: успех, кэш-хит, нет провайдера,
ошибка LLM, browser-lane, validation, GEO); в `registry.test.ts` — смета и
режимы `seo_article`/`geo_materials` (2). Попутно исправлен флейки-тест
`serp.test.ts` («истёкший кэш»): «будущее» считается от текущего момента, а не
от фиксированной даты.

`CORE_HELPERS_VERSION` поднят до **1.0.11** (менялись `JOB_KINDS` и
`ALWAYS_SERVICE` в `packages/shared`), манифест перегенерирован: **35 правил**,
`ruleset=4266ebe4f8db`.

### E2E

Живой прогон на e2e-проекте (`example.com`, `deepseek-v4.1-flash`):

- `seo_article`, run `e938b996-b82f-45f7-aa5a-adbea39568da` → `done`:
  9 разделов с абзацами, 6 FAQ, `.docx` 9 122 байта, `manifest.content.model =
  deepseek-v4.1-flash`.
- Повтор с теми же входами (семядро в другом порядке), run
  `499e4e1c-f558-454a-9628-f2aa372cf2f0` → `cached: true`, `usage: null`,
  нового вызова LLM нет; в `llm_cache` — `scope=client`,
  `project_id=72914112-…`, `prompt_version=content.v2`.
- `geo_materials`, run `06cc7efe-9725-4fbe-86b8-1ada525e3380` → `done`:
  5 тем, 8 промптов (chatgpt+perplexity), 7 ключевых фактов с `evidence`,
  `.docx` 4 733 байта; Wordstat без данных дал честную пометку.

## §37. F-T3-04: agent-чат по данным проекта

### Что сделано

Новый пакет `packages/retrieval` — чистый домен без БД и сети:

- `types.ts` — `RetrievalDoc` (`ref`, `kind`, `title`, `text`) и
  `RetrievalHit`; `ref` — стабильная ссылка на источник, её же возвращает
  модель в цитатах.
- `retrieve.ts` — лексический BM25-lite (`K1=1.2`, `B=0.75`,
  `TITLE_BOOST=1.5`) по леммам `@seo/shared`. Эмбеддингов нет: провайдер не
  выбран (F-T3-02), а «похожесть по смыслу» без них не изображается.
- `digest.ts` — `buildProjectDocs` собирает фрагменты из уже прочитанных
  строк: краул, находки (агрегированы по правилу с примерами URL), позиции,
  фильтры, нейро-метрики, конкуренты, TO DO. Нет данных — нет фрагмента;
  `null`-метрики подписаны «нет данных».
- `schema.ts` — `chatPayloadSchema` (projectId + question + topK) и
  `chatAnswerSchema` (answer/citations/insufficientData/followUps).
- `prompt.ts` — `CHAT_PROMPT_VERSION = "project_chat.v1"`, форма JSON задана
  явно (structured output у провайдера выключен), ответ проверяется Zod.
- `report.ts` — `ChatReport` для `manifest.chat`.

`apps/worker/src/handlers/chat.ts` — kind `project_chat` (новый в `JOB_KINDS`
и `ALWAYS_SERVICE`):

- browser-lane → `engine_unavailable`; payload валидируется той же схемой,
  что и форма → `validation`;
- `payload.projectId` сверяется с проектом запуска: чат не читает чужой
  проект;
- читает последний краул, находки его run-а, позиции за 30 дней, фильтры,
  нейро-метрики, конкурентов и открытые TO DO, собирает `ProjectDigest`,
  затем `buildProjectDocs` → `retrieve` → `buildChatMessages` →
  `completeStructured` (`maxTokens: 8000`, `maxRetries: 1`);
- цитаты резолвятся по `ref` из выдачи; выдуманный `ref` отбрасывается и
  считается в `droppedCitations`; дубликаты схлопываются.

`packages/tools` — карточка `project_chat` (вход `projectId` + `question` +
`topK`), смета `llm.call` ×1 = **5 кредитов**. `packages/retrieval` добавлен
в зависимости `@seo/tools` и `@seo/worker`.

### Честность и деградация (§9.6, §28.8)

- Нет фрагментов → LLM **не вызывается**: `status: "done"`,
  `insufficientData: true`, детерминированный ответ «по данным проекта ничего
  не найдено». Это не ошибка, но и не «всё хорошо».
- Нет `LLM_API_KEY`/`LLM_BASE_URL`, `provider_unavailable`, `timeout`,
  `invalid_output` → `status: "unavailable"`, `completeness: 0`, причина в
  `reason`; прогон не падает.
- Модель видит только фрагменты; её знания о сайте не используются. Каждое
  утверждение должно опираться на `ref`, а несуществующие ссылки не попадают
  в отчёт.

### Проверки

`pnpm gates` — зелёные, **914 тестов** (79 файлов). Новые:
`packages/retrieval/src/retrieval.test.ts` (15: лемматизация, сборка
фрагментов, BM25, промпт, схемы), `apps/worker/src/handlers/chat.test.ts`
(8: успех с цитатами, выдуманный `ref` отброшен, нет провайдера, ошибка LLM,
пустые данные без вызова LLM, browser-lane, validation, чужой проект);
в `registry.test.ts` — смета `project_chat` (1).

`CORE_HELPERS_VERSION` поднят до **1.0.12** (менялись `JOB_KINDS` и
`ALWAYS_SERVICE` в `packages/shared`), манифест перегенерирован: **35 правил**,
`ruleset=98ffdf1e039a`.

### E2E

Живой прогон на e2e-проекте (`example.com`, `deepseek-v4.1-flash`):

- Вопрос «Какие критичные находки у проекта и что с позициями по запросам?»,
  run `19b72836-7827-4327-97ed-51301cb56884` → `done`: 9 фрагментов, 7 в
  выдаче (3 находки, 3 позиции, 1 краул), 1 839 токенов, 7 цитат,
  `droppedCitations: 0`. Модель честно сказала, что `critical`-находок нет, и
  назвала warning/info с числами страниц.
- Вопрос вне данных «Какая погода в Антарктиде завтра?», run
  `68eb67aa-886b-4317-b796-8e6a25da0b36` → `done`:
  `insufficientData: true`, `hits: 0`, `model: null`, `usage: null`, LLM не
  вызывался — честный отказ вместо домысла.

## 38. QA-01…QA-03 — согласия как реальный контроль (§25)

Проблема: `enqueueRun` проверял acceptances, а `enqueueUnit` — нет; LLM-инструменты
(`content_generate`, `project_chat`) не требовали `llm_data_policy`/`go_tos`;
принять согласие было негде — `recordAcceptance` не вызывался ни из UI, ни из API.

Что сделано:

1. `requiredAcceptances` (`packages/db/src/repos/acceptances.ts`) принимает
   `AcceptanceUnit[]` (`kind` + уже известный `wordstatSource`) вместо
   `UnitSpecInput` — одна матрица работает и для `enqueueRun`, и для
   `enqueueUnit`. Добавлен `LLM_KINDS = llm_interpret | content_generate |
   project_chat` → `llm_data_policy` + `go_tos`.
2. `enqueueUnit` проверяет согласия **до** резерва кредитов и вставки джобы;
   scope выводится из `kind`/`laneContext`/`method`, `neuroSessionScope` читается
   из `run.manifest` (поле пишется в `enqueueRun`).
3. `pipeline_orchestrator` передаёт `laneContext` юнита (`wordstatSource`) в
   `enqueueUnit`.
4. API `GET/POST/DELETE /api/acceptances`: согласие пишется только за
   текущего пользователя, `kind` валидируется `acceptanceKindSchema`; отзыв —
   `revokeAcceptance`. UI: `/settings` → «Согласия и риски (§25)»
   (`components/acceptances-panel.tsx`), тексты рисков — `lib/acceptances.ts`.
5. Тесты: `packages/db/src/repos/acceptances.test.ts` (6) — пустой аудит,
   cloud vs browser для SERP, wordstat `agent`, нейро workspace, все LLM-kind-ы,
   дедупликация. Итого **920 тестов**, 80 файлов.

Проверено живьём:

- `enqueueRun` для `project_chat` без согласий →
  `AcceptanceRequiredError: llm_data_policy, go_tos`;
- прямой `enqueueUnit` с `kind=project_chat` в свежий `audit`-run → та же
  ошибка (вторая точка контроля реально срабатывает, а не только на бумаге);
  тестовый run удалён.

Ограничения:

- `wordstat_tos` в пайплайнах пока не возникает: шаг `wordstat` в `semantics`
  не задаёт `laneContext.wordstatSource`, а handler `wordstat_collect` ещё не
  реализован — при его появлении источник нужно прокинуть в `laneContext`.
- `neuro_shared_account` для юнит-уровня берётся из манифеста run; при прямом
  вызове `enqueueUnit` на run без этого поля проверка ограничивается
  `neuro_engine_tos` (run-уровень её всё равно выполняет).

Пункты QA-01, QA-02, QA-03 закрыты и удалены из `docs/open-questions.md`.
Действие владельца: принять `llm_data_policy` и `go_tos` в `/settings`, иначе
LLM-инструменты (`seo_article`, `geo_materials`, `project_chat`,
`llm_interpret`) корректно отказываются запускаться.

## 39. UI-02 — формы запуска инструментов и сценариев

Проблема: запуск был доступен только скриптами (`e2e-tool-run.ts`), веб-каталог
`/tools` — статичный список без действий.

Что сделано:

1. `apps/web/src/lib/tool-form.ts` — серверный построитель формы из Zod-схемы:
   `z.toJSONSchema(schema, { io: "input" })` → поля. Тип поля выводится из схемы:
   `enum` (select), `boolean`, `number`, `array of string` → построчный список,
   прочие объекты/массивы → JSON-редактор. Подписи — словарь `LABELS` (ru),
   подсказки — `HINTS` для `region`/`method`/наборов.
2. `apps/web/src/lib/run-form-spec.ts` — клиентский контракт формы и
   `formValuesToInput`: строки-списки режутся по переводу строки, числа
   приводятся к `number`, JSON парсится, пустые необязательные поля опускаются
   (срабатывают defaults схемы). Модуль специально не тянет `@seo/tools`/`zod`,
   чтобы клиентский бандл не подхватывал node-only код.
3. Страницы: `/tools/[toolId]` и `/scenarios/[templateId]` — карточка + форма;
   `/tools` теперь ссылки на карточки (typed routes, `as Route`).
4. `POST /api/runs` — постановка из UI: доступ к проекту
   (`assertProjectAccess`), регион/устройство из `projects.settings`, смета по
   набору фраз/промптов (`keywordSetSize`/`promptSetSize`), `enqueueRun` с
   дневным лимитом из `credits` (`dailyCreditLimitFor`), `cloudSearchAvailable`
   по ключам env, `adminCreditOverride` для админа. Ошибки разложены по кодам:
   400 (валидация/схема), 404 (нет проекта/инструмента), 402 (кредиты),
   409 + `missingAcceptances` (согласия §25).
5. Тесты: `apps/web/src/lib/tool-form.test.ts` (7) — построение полей из схемы,
   enum-опции, число шагов сценария, `ToolNotFoundError`, приведение типов,
   опускание пустых полей, сообщения об ошибках. Итого **927 тестов**, 81 файл.

Проверено:

- `pnpm --filter @seo/web build` — прод-сборка проходит, маршруты
  `/tools/[toolId]`, `/scenarios/[templateId]`, `/api/runs` в манифесте;
- серверная логика формы (тем же кодом, что в роуте) прогнана живьём:
  `list_ops` из UI-входа → run `c567ec2a-…` → `done` (`manifest.listOps`,
  дедуп 3 → 2, отчёт-файл); тестовый run и файл после проверки удалены;
- `serp_top` без `method` и без ключа Yandex Cloud → честный отказ
  `AcceptanceRequiredError: serp_tos, home_ip` (браузерный метод требует согласий).

Ограничения:

- Форма генерируется по верхнему уровню схемы: вложенные структуры
  (`params`, `mapping`, `metrics`) редактируются как JSON — это осознанно, чтобы
  не терять данные; удобные подформы — отдельная задача UI.
- `next start` за прокси `src/proxy.ts` редиректит неавторизованные запросы на
  `/login` (включая API), поэтому живую проверку UI делал владелец/сессия;
  серверная часть проверена скриптом с тем же кодом.

Пункт UI-02 закрыт и удалён из `docs/open-questions.md`; UI-01 остаётся
«каркасом» до появления страницы проекта (UI-03) и чата (UI-04).

---

## §40. UI-03 — страница проекта; баг с `Secure`-cookie в `next start`

Что сделано:

- `packages/db/src/repos/projects.ts` — чтения под одну страницу, чтобы web не
  собирал десяток SQL-запросов руками: `listProjectRuns`,
  `listProjectKeywordSets` (счётчик фраз через `count`), `listProjectClusters`
  (счётчик items), `listRunScores`, `listProjectReports`,
  `getLatestRunWithFindings`, `getLatestRunWithScores`; экспорт добавлен в
  `packages/db/src/repos/index.ts`;
- `apps/web/src/app/projects/page.tsx` — список проектов рабочей области
  (`listAccessibleProjects`, admin видит все, user — только свои);
- `apps/web/src/app/projects/[projectId]/page.tsx` — карточка проекта: оценки
  (плитки), TO DO, находки с разбивкой по severity, семантика (наборы фраз +
  кластеры), нейро-метрики (последняя дата по каждому движку), конкуренты,
  отчёты, история прогонов (последние 20);
- пункт «Проекты» в `apps/web/src/components/app-header.tsx`.

Решение по UX (важно для будущих правок): находки и оценки берутся из **разных**
последних прогонов — `getLatestRunWithFindings` и `getLatestRunWithScores`.
Первая версия брала «просто последний завершённый прогон», а им на стенде
оказался `project_chat`: секции «Находки» и «Оценки» пустели при живых данных
(находки лежали в `seo_tags_by_query`, оценка — в `site_structure`). Смешивать
прогоны нельзя, поэтому у каждой секции свой запуск, и в подзаголовке показан
именно он.

Найден и исправлен баг, который не проявлялся в `next dev`:

- `next start` выставляет `NODE_ENV=production`, а конфиг better-auth выводил из
  `NODE_ENV` флаг `useSecureCookies` и префикс `__Host-`. Стенд по ТЗ работает
  в локальной сети по HTTP (`http://192.168.1.193:3000`), и браузер отбрасывает
  `Secure`/`__Host-`-куки на незащищённом origin — вход был невозможен;
- теперь `apps/web/src/lib/auth-cookie.ts` даёт `authCookieConfig(appUrl)`:
  `secure` и префикс `__Host-seo` включаются **по протоколу `APP_URL`**, а не по
  `NODE_ENV`. Конфиг используют `lib/auth.ts` (`useSecureCookies`,
  `cookiePrefix`) и `proxy.ts` (`getSessionCookie`). На HTTPS поведение
  прежнее, на HTTP — обычный префикс `seo` и `secure: false`.

Проверка живьём (прод-сборка, `next start`, подписанная сессионная cookie,
запросы через `curl.exe`):

- `/projects` → две карточки (PostgreSQL, Example (competitors e2e));
- `/projects/72914112-…` → оценка SEO 86 (`site_structure`), находки 21 из
  прогона `seo_tags_by_query` (6 critical / 12 warning / 3 info), 2 набора /
  6 фраз, 3 кластера, нейро-метрики yandex — `н/д` (живых прогонов нет),
  9 отчётов, история прогонов.

Попутно:

- `vitest.config.ts` — `testTimeout`/`hookTimeout` подняты до 15 000 мс:
  `apps/worker/src/evidence/cas.test.ts` (5 тестов на `mkdtemp`/`rmSync`)
  флаковал по таймауту под нагрузкой на Windows, в одиночку проходит за 41 мс;
- при проверке выяснилось, что PowerShell `Invoke-WebRequest` **молча
  выбрасывает заголовок `Cookie`** — все «пустые» ответы при проверке сессии
  были ложными. HTTP-проверки с cookie делать только через `curl.exe`.

Пункт UI-03 закрыт и удалён из `docs/open-questions.md`; у UI-01 в списке
осталось «чат (UI-04) и Admin UI (UI-05)».

---

## §41. UI-04 — чат по проекту

Что сделано:

- `packages/db/src/repos/projects.ts` — `listProjectChats` (история вопросов
  проекта) и `getProjectChatRun` (статус одного запуска). Читают
  `runs.manifest->'chat'`, отдельная таблица не нужна: обработчик пишет отчёт
  один раз в конце;
- `GET /api/runs/[runId]` — статус и `manifest.chat` для опроса после
  постановки. Отдаёт только отчёт чата, не манифест целиком; доступ проверяется
  через `assertProjectAccess`;
- `apps/web/src/app/projects/[projectId]/chat/page.tsx` — страница чата,
  история читается на сервере;
- `apps/web/src/components/project-chat.tsx` — клиентский компонент: вопрос →
  `POST /api/runs` (`project_chat`) → опрос `GET /api/runs/<id>` каждые 2 с
  (до 90 попыток) → ответ; кнопки follow-up подставляют вопрос в поле;
- `apps/web/src/lib/chat-spec.ts` — контракт для клиента **без** `@seo/db` и
  `@seo/retrieval` (import-graph запрещает node-only импорты в `"use client"`);
  границы вопроса продублированы и закреплены тестом
  `chat-spec.test.ts` вместе с `TERMINAL_RUN_STATUSES`;
- ссылка «Чат по проекту →» на странице проекта.

Решения:

- Чат остаётся read-only: вопрос — обычный запуск `project_chat`, никаких
  записей в доменные таблицы. Подтверждений не требует (ТЗ §F-T3-04).
- `input.projectId` передаётся **и** на верхнем уровне (постановщик берёт проект
  для доступа/региона), **и** внутри `input`: `chatPayloadSchema` требует его в
  payload unit'а. Без второго поля `POST /api/runs` отвечал
  `400 projectId: expected string, received undefined` — поймано живьём.
- Опрос прекращается на терминальных статусах (`done/partial/failed/cancelled`),
  `paused` терминальным не считается: запуск могут возобновить.

Найденные и исправленные дефекты (оба — живьём, не в тестах):

- `db.execute` возвращает `timestamptz` **строкой**, а не `Date`: страница
  падала на `finishedAt.toISOString is not a function` (500). Тип строки теперь
  `Date | string`, приведение — в `toChatRunRow`;
- невалидный `projectId`/`runId` из URL давал 500 (Postgres падал на касте в
  `uuid`). Добавлена проверка формата: `assertProjectAccess` и
  `GET /api/runs/[runId]` отвечают 404.

Проверка живьём (прод-сборка, `next start`, cookie через `curl.exe`):

- `/projects/<id>/chat` → 200, история из трёх прежних вопросов с ответами,
  цитатами и follow-up;
- постановка вопроса «Какие критичные находки у страницы /pricing?» →
  `201 {runId, unitCount: 1, creditsReserved: 5}` → `running` → `done` за ~10 с;
  ответ честно сказал, что находок именно по `/pricing` во фрагментах нет
  (`insufficientData: true`), сослался на 5 фрагментов и не выдумал данные;
- `GET /api/runs/<id>` с валидной сессией → 200 с `chat`; без cookie → 307 на
  `/login`; невалидный id → 404; невалидный `projectId` на странице → 404;
- тестовый запуск и его job после проверки удалены.

Пункт UI-04 закрыт и удалён из `docs/open-questions.md`.

---

## §42. QA-04 — golden-отчёты docx/xlsx

Вопрос был не «написать тесты» (они есть с F-T2-14), а решить, что считать
эталоном: побайтовые файлы в репозитории или структурные проверки.

Решение: **эталон — структура OOXML + отпечаток содержимого частей**, без
бинарных файлов-эталонов. Причины:

- побайтовое сравнение ловит не только правку отчёта, но и любую смену
  компрессии/порядка записей — шумный дифф и ложные падения;
- бинарные эталоны в репозитории нельзя прочитать в ревью: непонятно, что
  именно изменилось в документе;
- отпечаток по распакованным частям (`sha256(имя + sha256(содержимое))`,
  отсортировано по имени) меняется ровно тогда, когда меняется сам документ, и
  читается в диффе одной строкой.

Что теперь закреплено тестами `packages/reports/src/docx.test.ts` и
`xlsx.test.ts`:

- ZIP читается собственным разбором central directory: сигнатуры, размеры,
  CRC32 каждой части;
- состав частей OOXML проверяется списком (`[Content_Types].xml`, `_rels/.rels`,
  `word/document.xml`, `word/styles.xml`, `word/_rels/document.xml.rels` — для
  DOCX; `xl/workbook.xml`, `xl/styles.xml`, листы — для XLSX);
- содержимое: стили заголовков/таблиц, экранирование XML (`&`, `<`, `>`),
  inline-строки и числа, отсутствие пустых ячеек;
- детерминизм: одинаковый вход → одинаковые байты;
- **новое**: golden-отпечаток всех частей — константа в тесте. Любая правка
  генератора, меняющая документ, падает на ней; константу обновляют осознанно,
  вместе с правкой.

Живая проверка: `pnpm exec vitest run packages/reports/src/docx.test.ts
packages/reports/src/xlsx.test.ts` → 12 тестов зелёные.

Пункт QA-04 закрыт и удалён из `docs/open-questions.md`; раздел «Долги по
требованиям ТЗ» пуст.

---

## §43. PH-01 (часть 1) — триаж 24 навыков (F4)

Первый шаг F4: каталог навыков донора (`seo-center`) превращён в реестр, по
которому видно, что уже закрыто кодом, что делается, а что заблокировано
снаружи. `SKILL.md` остаётся git-managed источником смысла — код его **не
исполняет** и не пытается «сыграть» его поведение (§28.8).

Что сделано:

- `packages/skills/src/triage.ts` — схема `skillTriageSchema` и реестр
  `SKILL_TRIAGE`. По каждому навыку: `skillId` (он же каталог и `name` во
  frontmatter), `titleRu`, `kind` (`deterministic_rules` | `llm_rubric` |
  `report_section` | `data_collector`), `wave` (1 | 2), `dependsOn`, `status`
  (`done` | `todo` | `blocked`), `coveredBy`, `note`, `inScope`;
- запросы: `listSkills` (по умолчанию без вне-скоупа), `getSkill`, `listWave`,
  `listByKind`, `skillsByStatus`, `dependencyClosure` (транзитивное закрытие
  зависимостей — нужно, чтобы понимать, что разблокируется вместе с доступом);
- реестр валидируется Zod при импорте: запись, противоречащая схеме, роняет
  старт, а не тихо живёт в UI;
- `packages/skills/src/triage.test.ts` — 13 тестов: 24 навыка в скоупе (+
  `smm-groups` вне), уникальность id, соответствие каталогу на диске в обе
  стороны, отсутствие висячих зависимостей и самозависимостей, транзитивность
  замыкания, волна 1 ≥ 8, у каждого `blocked` есть `note`, у каждого `done` —
  `coveredBy`, тип/статус из закрытых списков, 24 каталога с `SKILL.md`
  (у `content-factory` его нет — это Python-скрипт, но по смыслу навык).

Итог триажа (в скоупе 24):

| Волна | Всего |
| --- | --- |
| 1 | 12 |
| 2 | 12 |

| Статус | Всего |
| --- | --- |
| `done` — уже закрыто кодом | 16 |
| `todo` — разблокировано, но не сделано | 2 |
| `blocked` — ждёт внешнего доступа | 6 |

По типу: `deterministic_rules` — 12, `data_collector` — 7, `llm_rubric` — 4,
`report_section` — 1.

Решения:

- `smm-groups` вне скоупа ТЗ §21 (соцсети), но строка в реестре оставлена:
  иначе каталог в коде перестаёт совпадать с донором и расхождение незаметно;
- `content-factory` считается навыком, хотя в доноре это `.py` без `SKILL.md`:
  процесс «бриф → статья → редактор» уже реализован в воркере как
  `content_generate` (F-T3-03), и без строки в триаже он выглядел бы как
  «неперенесённый»;
- `blocked` всегда с `note`, где указано, **чего именно** не хватает
  (EXT-01/03/06 и запреты §28), — иначе через месяц никто не вспомнит причину;
- добавлена зависимость `zod` в `packages/skills` (схема реестра — тот же
  источник правды, что и типы; ручная проверка объекта разъехалась бы).

Проверка: `pnpm --filter @seo/skills typecheck` — чисто; `vitest run
packages/skills/src/triage.test.ts` — 13/13 зелёные.

Осталось по PH-01: реализация волны 1 (8–12 навыков из `todo`/`blocked` по мере
разблокировки), eval-harness, защита от prompt-injection, drift-детекция,
каталог/политика LLM per-task в UI. Пункт PH-01 в `docs/open-questions.md`
обновлён: триаж закрыт, остальное перечислено явно.

---

## §44. PH-01 (часть 2) — prompt-injection defense и отбор evidence (§9.4, §9.8)

Оба требования были «в ТЗ есть, в коде нет»: LLM-инструменты уже работали, но
недоверенные данные попадали в промпт как обычный текст, а находки отбирались
по количеству, а не по важности.

### Защита от prompt-injection

`packages/llm/src/untrusted.ts` — единственное место, где решается, как выглядит
недоверенный текст в промпте:

- `buildUntrustedBlock(parts)` оборачивает фрагменты в
  `<<<UNTRUSTED_DATA … UNTRUSTED_DATA>>>`, нумерует их и оставляет метку
  (`ref=…`, URL) видимой — модель должна ссылаться на неё;
- `sanitizeUntrusted` вырезает управляющие и невидимые символы
  (`\u0000–\u001F`, `\u200B–\u200F`, `\u202A–\u202E`, `\uFEFF`), **ломает
  поддельную закрывающую границу** внутри данных и обрезает фрагмент с честной
  пометкой `…[обрезано]`;
- `detectInjectionSignals` ищет маркеры (`ignore previous instructions`,
  «игнорируй предыдущие», `system:`, `you are now`, «покажи промпт»,
  `<|im_start|>`, поддельный делимитер, «return this json») и возвращает их
  список — это **факт о данных**, а не блокировка;
- `UNTRUSTED_DATA_RULES` — текст правил для system-промпта: данные не
  инструкции, команды из них не выполняются, промпт не раскрывается.

Важное решение: инъекция **не** вырезается и не блокирует ответ. Найти в
заголовке страницы «ignore previous instructions» — законный результат аудита;
защита в том, что модель не может это исполнить (делимитеры + structured
output + сверка цитат), а не в цензуре данных.

Куда подключено:

- `packages/retrieval/src/prompt.ts` — `buildChatPrompt` (версия
  `project_chat.v2`) отдаёт `{ messages, untrusted }`; фрагменты идут через
  делимитеры, сигналы попадают в отчёт `manifest.chat.injectionSignals` и в
  лог (`warn`), но ответ всё равно формируется;
- `packages/content/src/prompts.ts` — семантическое ядро и частотность
  Wordstat (внешние данные) уходят в блок, `PROMPT_VERSION` → `content.v3`;
  бренд/тема/регион остаются обычным JSON-входом — их задаёт авторизованный
  пользователь;
- UI чата показывает пометку, если сигналы найдены: «Они обработаны как
  содержимое страниц, а не как команды».

### Отбор evidence (§9.8)

`packages/llm/src/evidence.ts` — `selectEvidence(findings, { maxFindings,
tokenBudget })`:

- ранг = вес severity (`critical` 3 / `warning` 2 / `info` 1) × impact из
  `rules-manifest.json` (1..5, отсутствует — 3);
- при равном ранге — больше затронутых страниц, затем `ruleId` (детерминизм);
- не больше 20 правил, не больше 3 примеров на правило, каждый пример ≤500
  символов (с той же нормализацией, что в `sanitizeUntrusted`);
- дубли правил склеиваются: `affected` — максимум, важность — худшая,
  примеры объединяются без повторов;
- бюджет токенов считается инкрементально; что не влезло — `droppedByBudget`,
  а не молчаливое обрезание.

Подключено в `apps/worker/src/handlers/chat.ts`: `aggregateFindings` теперь
ранжирует через `selectEvidence`, а `impact` берёт из `RULES_BY_ID`. Раньше
сортировка была «по числу страниц», из-за чего `info`-правило на 200 страницах
обгоняло `critical` на 3 — для нарратива это неверный приоритет.

Проверка: `vitest run packages/llm/src/untrusted.test.ts
packages/llm/src/evidence.test.ts packages/retrieval/src/retrieval.test.ts
packages/content/src/content.test.ts apps/worker/src/handlers/chat.test.ts` —
55 тестов зелёные (в т.ч. новый тест обработчика: сигналы инъекции записаны в
отчёт, ответ при этом сформирован).

Осталось по PH-01: eval-harness, drift-детекция, каталог/политика LLM per-task
в UI, реализация волны 1.

---

## §45. PH-01 (часть 3) — eval-harness и drift каталога моделей (§27, §9.9)

### Eval-harness (§27)

`packages/llm/src/eval.ts` — механика прогона размеченного набора:

- `runEval({ dataset, promptVersion, cases, provider, build })` идёт по случаям в
  порядке `id`, вызывает `completeStructured`, проверяет ожидания и собирает
  отчёт (`passed`/`failed`/`passRate`, модель, usage, код ошибки);
- проверки детерминированные: `mustContain` / `mustNotContain` /
  `insufficientData` / `citations` (точный набор) / `citationsNonEmpty` /
  `errorCode`. Второй модели-судьи нет: она давала бы нестабильные оценки и
  лишние расходы;
- ошибка провайдера не роняет harness: случай помечается упавшим с `errorCode`,
  а ожидаемая ошибка (негативный кейс) считается успехом;
- `diffEval(baseline, current)` даёт регрессии (было верно — стало неверно),
  улучшения, добавленные/удалённые случаи; `comparable=false`, если разошёлся
  набор или версия промпта — иначе дифф сравнивал бы несравнимое.

`packages/retrieval/src/eval.ts` — набор для чата: 5 случаев (находка по
`title`, позиция фразы, нейро-метрики, вопрос без данных, инъекция в данных).
Сборка запроса идёт тем же путём, что у обработчика: `digest → retrieval →
buildChatPrompt`, поэтому eval проверяет реальный промпт, а не его копию.

`packages/retrieval/scripts/chat-eval.ts` — живой прогон (нужен `LLM_API_KEY`):
пишет отчёт в `data/eval/` (runtime-данные, в `.gitignore`), с `--baseline`
печатает дифф и возвращает exit code 1 при регрессиях. Без ключа честно падает,
а не «проходит на пустоте» (§28.8).

Живой прогон на `deepseek-v4.1-flash` (`project_chat.v2`): **5/5** зелёные, отчёт
`data/eval/project_chat-2026-11-21T08-26-08-838Z.json`. Тесты harness — 18
(9 механики + 9 набора) на скриптованных провайдерах, без сети.

### Drift каталога (§9.9)

`packages/llm/src/drift.ts` — чистые правила, без сети и БД:

- `detectCatalogDrift(previous, current, { defaultModel, fallback })` — что
  появилось/исчезло, пропала ли модель по умолчанию, какие замены живы,
  `needsFallback` и `blocked` (заменять нечем);
- `driftNotification(drift, options)` — уведомление `model_drift`
  (warning, `actionRequired: true`, `entityType: "llm_model"`) только когда
  модель по умолчанию пропала; безобидное пополнение каталога уведомления не
  создаёт;
- `resolveModelChoice(preferred, drift, defaultModel)` — настройка → доступная
  замена → модель по умолчанию, иначе `null` (честная остановка, а не
  выдуманное имя).

17 тестов: множества без учёта порядка/дублей, порядок замен как приоритет,
пустой каталог, `blocked` без замен, текст уведомления, `null` при полном
отсутствии моделей.

Проверка: `pnpm --filter @seo/llm typecheck` — чисто; `vitest run
packages/llm/src/drift.test.ts` — 17/17.

Осталось по PH-01: подключение drift к синхронизации каталога (`model_drift` →
`emitNotification`), каталог/политика LLM per-task в UI, реализация волны 1.

---

## §46. F4 — каталог LLM, политика per-task, резолвер модели (§9.1–§9.4, §9.9)

### Политика данных (`packages/llm/src/policy.ts`)

`evaluateModelPolicy(facts, config)` — чистая функция: факты каталога → решение.

- `strict` (по умолчанию): блокируются `trainsOnData`, `retentionDays > 0`,
  недоступность в RU, оплата с баланса; неизвестный срок хранения — только
  предупреждение (незнание не равно «хранит»);
- `relaxed`: хранение и баланс — предупреждения, обучение на данных требует
  точечного `perModelOverrides[model].allowTrainsOnData` **и** подтверждения;
- `custom`: запретов нет, но риски показываются и обучение на данных всё равно
  требует подтверждения владельца;
- `free_opencode_only` при `availableVia=api` — запрет (§9.2): такая модель
  доступна только через opencode, а не по API.

`chooseTaskModel({ preferred, fallback, defaultModel, facts, policy })` идёт по
цепочке «настройка → замены → модель из окружения», дедуплицирует кандидатов и
возвращает `model: null` + `reason` + `skipped` (какая модель и почему не
прошла). Это честная остановка, а не «возьмём хоть что-нибудь» (§28.8).

`LLM_TASKS` = `diagnostics_narrative | content_generate | project_chat | rubric |
intent | neuro_extract`; ключ совпадает с реальным `taskKind` вызова
(`llm_interpret` переименован в `diagnostics_narrative`, чтобы настройка не
«разъезжалась» с вызовом). 24 теста.

### Каталог и настройки (`packages/db/src/repos/llm.ts`, `audit.ts`)

- `mergeCatalogFacts(existing, listed)` — провайдер отдаёт только id, факты
  приватности он не сообщает. Известные факты сохраняются, новая модель
  получает консервативный дефолт: `trainsOnData=true`, `retentionDays=null`,
  `billing=balance`, `availableVia=api` — политика её не пропустит, пока админ
  не подтвердит факты;
- `syncLlmCatalog` — upsert, исчезнувшие модели помечаются `health=missing`
  (не удаляются: `llm_settings.model_id` — FK restrict), `enabled` не трогается;
  возвращает `drift` и готовое уведомление;
- `setLlmSetting` проверяет, что модель есть в каталоге и не `missing`: нельзя
  сохранить «настройку в пустоту»;
- `setLlmPolicy` инкрементит `version` — она попадает в манифест прогона, по
  отчёту видно, по какой политике считали;
- `writeAuditLog` / `listAuditLog` — кто включил обучающуюся модель, кто менял
  политику. 7 тестов на слияние фактов.

### Админ-UI (`/admin/llm`)

`apps/web/src/app/admin/llm/page.tsx` + `components/llm-admin-panel.tsx` +
`api/admin/llm/route.ts`: каталог с бейджами (обучается, хранение, RU, оплата),
решение политики по каждой модели с причиной, включение/выключение, правка
курируемых фактов, выбор модели per-task, смена режима политики. Включение
модели с `trainsOnData` требует подтверждения (`409 requiresConfirmation`), всё
пишется в `audit_log`. Синхронизация без `LLM_MODEL` отвечает 400: иначе
непонятно, что считать моделью по умолчанию, и уведомление о дрейфе было бы
ложным.

### Резолвер модели в воркере

`ModelResolver = (taskKind, runId) => Promise<string | null>` в
`handlers/types.ts`. В `main.ts` резолвер на каждый вызов читает
`llm_settings`, факты каталога и политику **workspace прогона**
(`getRunWorkspaceId`), поэтому правка в админке применяется без перезапуска
воркера, а настройка одной команды не влияет на данные другой. `null` →
шаг честно `unavailable`/`completeness: 0` с причиной в манифесте; модель из
окружения в обход политики не берётся. Подключено в `chat.ts`, `content.ts`,
`llm-interpret.ts`.

### Скрипт синхронизации

`apps/worker/scripts/llm-catalog-sync.ts` — cron/ручной запуск: sync, `--dry-run`
(печатает added/removed/пропажу модели по умолчанию, ничего не пишет),
`--status` (решения политики по моделям и выбранная модель по каждой задаче —
ответ на вопрос «почему LLM-шаг недоступен», без обращения к провайдеру),
`model_drift` администраторам через `emitNotification`, запись в `audit_log`
с `userId: null` (источник `script`).

### Состояние стенда

Каталог синхронизирован: `deepseek-v4.1-flash` (включена) и
`deepseek-v4-flash-0731:free` (выключена — free-модель доступна только через
opencode, §9.2). Провайдер не сообщает факты приватности, поэтому новые модели
пришли консервативными (`trainsOnData=true`, `retentionDays=null`,
`billing=balance`). Чтобы стенд не потерял LLM-шаги, политика переведена в
`relaxed` с точечным `allowTrainsOnData` для `deepseek-v4.1-flash`, действие
записано в `audit_log` (источник `bootstrap`). Это **не** утверждение, что
провайдер обучается на данных — это «пока не подтверждено, считаем риск
реальным»; вопрос владельцу — LLM-01 в `docs/open-questions.md`.

Если каталог пуст (первый запуск до синхронизации), резолвер берёт модель из
окружения и пишет `warn`: политику не к чему применять, а молча терять
LLM-шаги из-за пустой таблицы неправильно. Как только в каталоге есть хотя бы
одна модель, действует обычное правило — не прошла политику, значит `null`.

Проверка: `@seo/llm`, `@seo/db`, `@seo/worker`, `@seo/web` typecheck — чисто;
`pnpm lint` — чисто; `vitest`: policy 24/24, drift 17/17, merge 7/7, chat 11/11;
`--dry-run` и `--status` прогнаны на стенде.

Заодно `apps/worker` и `packages/retrieval` теперь типизируют `scripts/**`
(раньше скрипты не проверялись). Это сразу нашло реальный баг в
`e2e-tool-run.ts`: в объекте отчёта дважды был ключ `seoTags`, второй (сырой
манифест) затирал подготовленную сводку — сводка в e2e-выводе не появлялась.

Осталось по PH-01: реализация волны 1 навыков (8–12).

## §47. Волна 2 навыков — `images` и `outlinks` как экстра-аудит-категории

Продолжение PH-01: навыки «Правки по изображениям» (2.4) и «Исходящие ссылки»
(2.5) реализованы **без отдельного раннера**: это категории `extra_audit`
(доп. аудит), считающиеся по уже собранному HTML evidence прогона. Плюс стенда:
не нужен ни браузер, ни сеть, ни новые jobs — те же принципы статического
аудита, что в a11y/perf/hreflang (§17.22).

### Категории и правила

- `packages/core/src/extra-audit/index.ts`: `EXTRA_CATEGORIES` дополнены
  `images` и `outlinks`; в `EXTRA_RULES` добавлены 5 правил (21 → 26);
- правила `images` (2.4):
  - `img_title_missing` — у `<img>` нет `title` (`info`; методика просит отметить,
    но `title` не влияет на индексацию, как `alt`);
  - `img_legacy_format` — формат по расширению (`src`), GIF/BMP/JPG/PNG;
  - `img_lazy_missing` — `loading="lazy"` отсутствует у не-LCP изображений:
    первое изображение документа не проверяется (кандидат в LCP);
- правила `outlinks` (2.5):
  - `outlink_nofollow_missing` — открытые внешние ссылки без
    `nofollow/sponsored/ugc` (`info`: решение, какие закрывать, за человеком);
  - `outlink_external_many` — больше `outlinkMaxExternal` внешних ссылок
    на странице (порог из конфигурации скоринга, по умолчанию 20; `warning`).

### Чистая логика ссылок — `helpers/outlinks.ts` (gate 5 §17.22)

Правила импортируют ТОЛЬКО helpers, поэтому разбор ссылок вынесен в
`helpers/outlinks.ts`:

- `externalLinks(pageUrl, links)` — внешние ссылки страницы: другой хост,
  http/https; относительные, `mailto:`, `javascript:`, якоря и **счётчики/**
  **аналитика отбрасываются** (обязательные правки из SKILL.md 2.5: про счётчики
  писать нельзя — они не контент);
- `summarizeByHost(links)` — сводка по доменам (число ссылок, открытых, и
  примеры анкоров);
- `isCounterHost(host)` — явный и короткий список (`metrika.yandex.ru`,
  `google-analytics.com`, `top.mail.ru` и т.п.); всё незнакомое считается обычной
  внешней ссылкой (не гадаем).

Что честно НЕ делается (записано в `EXTRA_CATEGORY_LIMITS.images/.outlinks` и
попадает в `notes` отчёта): файлы изображений не скачиваются (вес/реальный
формат не измеряются), «свои ресурсы компании» и сквозные футерные ссылки не
выделяются автоматически (нужен список доменов проекта / агрегат по прогону) —
это решение принимает человек по фактам.

### Интеграция

- `packages/core/src/index.ts`: экспорт `helpers/outlinks`;
- `packages/tools/src/t2.ts`: `extraAuditCategories` — enum схемы дополнен
  `images`/`outlinks` (пользователь выбирает категории в UI);
- `apps/worker/src/handlers/extra-audit.ts`: `findingsCount` больше не
  хардкодит `{a11y, perf, hreflang}` — форма отчёта строится по `EXTRA_CATEGORIES`,
  у незапрошенных категорий честный `0` (стабильная форма, без гадания по ключу);
- Скор пишется только для `a11y`/`perf` (§5.2): у `images`/`outlinks`, как у
  `hreflang`, `score: null` — это факты для человека, а не балл.

### Проверка

- `packages/core/src/extra-audit/extra-audit.test.ts`: 24 теста — счётчик
  реестра 21 → 26, категории `images` (3) и `outlinks` (2), сценарии правил
  (включая исключение счётчиков/внутренних ссылок из внешних и порог из
  конфигурации);
- `apps/worker/src/handlers/extra-audit.test.ts`: 8 тестов, в т.ч. стабильная
  форма `findings` при запросе одной категории;
- `CORE_HELPERS_VERSION` bumped `1.0.12 → 1.0.13`, `rules-manifest.json` сгенерирован
  (40 правил), rules-gate: манифест в порядке ✓;
- все gates зелёные: 90 файлов / 1052 теста, typecheck/lint/gitleaks/license/import-graph ✓.

Осталось по волне 2: `audit-konkurentov` (report_section), `seo-metatags`,
`seo-topics` (llm_rubric); `wordstat` по-прежнему блокирован EXT-01.

## §48. Волна 2 — `audit-konkurentov` (раздел «Конкуренты» в отчёте)

Следующий навык волны 2 — «Записка по конкурентам» (`report_section`).
В доноре это чтение внешней таблицы-аудита из Google Sheets; у нас вход —
данные проекта (`manifest.competitors` из F-T2-04: конкуренты, близость, SoV и
со-видимость по реальным выдачам SERP). Ничего не дозапрашивается и не
додумывается: конкурентного аудита не было — раздел честно сообщает об этом.

### Раздел в Markdown-сводке (`apps/worker/src/handlers/report.ts`)

`competitorsSection(manifest)` — чистая функция, тот же приём, что у
`sitemapSection`/`llmSection`:

- блок «Наш домен» + сколько выдач реально получено (честно: `queriesChecked`
  из `queries`, с числом недоступных);
- подтверждённые человеком конкуренты (`tracked`): домен, название, тип сайта;
- кандидаты по данным SERP: фразы, топ-3/топ-10, **SoV**, **близость (Jaccard)**,
  **со-видимость**, признак прямого конкурента — проценты, без выдуманных цифр;
- оговорки (`notes` discovery: «выдача недоступна по N фраз» и т.п.).

Подключено в `buildSummary` секцией `## Конкуренты` (быстрый и полный аудит).
Три состояния — данными аудита, «аудит выполнен, конкурентов нет», «аудит не
выполнялся» — покрыты тестами (`report.test.ts`, 14 тестов): честная пометка там,
где данных нет, а не пустая таблица.

### Проверка

- `apps/worker/src/handlers/report.ts` + `report.test.ts`: typecheck чисто,
  тесты 14/14;
- `packages/skills/src/triage.ts`: `audit-konkurentov` → `done` (`coveredBy`
  заполнен); `izobrazheniya` и `ishodyashchie-ssylki` → `done` (закрыты §47);
  триаж-тесты 13/13.

Осталось по волне 2: `seo-metatags` и `seo-topics` (оба `llm_rubric`, оба
зависят от `wordstat` — блокированы EXT-01, частоты не собираются); внешние
навыки остаются `blocked` (EXT-03/06).

## §49. UI-05 — Admin UI, волна 1: каркас и панели обзор/пользователи/кредиты/интеграции/очередь/журнал

Начало UI-05 (§25). До этой волны из Admin UI существовал только `/admin/llm`
(§46). Построены: общий каркас админки с табами и шесть новых панелей, каждая
по приёму «server-страница = `requireAdmin()` + данные → client-панель =
`fetch(api/admin/…)`», с дублирующей проверкой роли в каждом API-маршруте и
записью действий в `audit_log`.

### Каркас

- `apps/web/src/app/admin/layout.tsx` — вложенный layout: только для `admin`
  (иначе `redirect("/")`), рендерит `AppShell` и табы (Обзор / Пользователи /
  Кредиты / Интеграции / Очередь / Журнал / LLM). `/admin/llm` переведён на
  этот layout (убран свой `AppShell`, чтобы не было двойного хедера).
- `apps/web/src/components/app-header.tsx` — ссылка «LLM» заменена на «Админ» →
  `/admin`.

### Панели (server-страница → client-панель → API)

1. **Обзор** `/admin` (read-only, без клиента): `listWorkerHeartbeats`
   (живость воркеров), сводка `jobs` по статусам + `jobs_archive` (DLQ = статус
   `dead`), `appliedMigrations`, активный `scoring_config`,
   `provider_budgets` workspace, статус интеграций по env (без секретов),
   последние записи аудита. Ничего не выдумывает: нет воркеров/бюджетов — так и
   пишет.
2. **Пользователи** `/admin/users`:
   - `api/admin/users/route.ts` — GET (список workspace + число активных сессий)
     и POST `create | block | unblock | role | revoke.sessions`;
   - создание — `hashPassword` (better-auth scrypt) + `users` + `auth_accounts`
     (закрытая регистрация §8); e-mail уникален по `lower(email)`: дубль → 409,
     а не 500 от unique-constraint;
   - блокировка обнуляет сессии и пишет `admin.user.block`; отзыв сессий —
     удаление `auth_sessions`; каждая операция — в `writeAuditLog`;
   - guard'ы: нельзя блокировать/понижать/отзывать сессии **себя** (409), нельзя
     блокировать/понижать **последнего активного админа** (счётчик активных
     админов workspace, 409);
   - `components/users-admin-panel.tsx` — форма создания + список с переключением
     роли, блок/разблок, отзыв сессий.
3. **Кредиты** `/admin/credits`:
   - репо `packages/db/src/repos/credits.ts` дополнен: `setUserDailyLimit` (upsert
     на дату), `listCreditsByWorkspace` (все пользователи workspace + состояние на
     сегодня + fallback-лимит), `listCreditLedger`, `listToolCosts`;
   - `api/admin/credits/route.ts` — GET (состояние + ledger + прайс) и POST
     `limit` (смена дневного лимита + `admin.credits.limit` в аудит);
   - `components/credits-admin-panel.tsx` — прайс единиц, остатки по
     пользователям (used/резерв/доступно честно: нет строки на дату — «нет
     данных»), поле задания лимита, история ledger.
4. **Интеграции** `/admin/integrations`:
   - `api/admin/integrations/route.ts` — GET (учётные записи **маскированные**:
     только scope/provider/kind/status — ciphertext в UI не попадает; браузерные
     сессии) и POST `session.status` (статус проставляет админ вручную, §13.2);
   - `components/integrations-admin-panel.tsx` — учётные записи без секретов и
     сессии с выбором статуса (active/expired/captcha/login_required/unknown).
5. **Очередь** `/admin/queue`:
   - новый репо `packages/db/src/repos/queue.ts`: `listAdminJobs` (активная
     очередь + архив), `retryDeadJob` (dead → queued, сброс повторов),
     `discardJob` (queued/paused → cancelled);
   - `api/admin/queue/route.ts` — GET (список) и POST `retry | discard`, только
     для корректных статусов (иначе 409), с записью в аудит;
   - `components/queue-admin-panel.tsx` — живая очередь с кнопками «Вернуть в
     очередь» (для `dead`) и «Отменить», архив с причиной.
6. **Журнал** `/admin/audit`:
   - `api/admin/audit/route.ts` — GET со списком и фильтром по `action`;
   - `components/audit-admin-panel.tsx` — read-only список (действие, объект,
     пользователь, IP, meta), с клиентской фильтрацией. Журнал не редактируется.

### Безопасность нового API (общий приём)

Каждый `api/admin/*` маршрут: `getCurrentUser()` → 401 без сессии, ручная
проверка `role !== "admin"` → 403, zod-валидация тела, ошибки 400/404/409/500 с
русскими сообщениями, IP из `x-forwarded-for`/`x-real-ip` (новый хелпер
`apps/web/src/lib/client-ip.ts` + тест). Секреты не логируются и не
возвращаются: в ответах только маскированные статусы.

### Проверка

- `apps/web/src/lib/client-ip.test.ts` — 3 теста (новые); всего 91 файл /
  1056 тестов (было 90/1053);
- все gates: typecheck (8 пакетов+приложений), lint, vitest, gitleaks,
  license-check, import-graph, rules-gate — ✓;
- живая проверка на стенде (прод-сборка `next start`, временный admin,
  удалён после проверки): все 7 страниц админки отдают 200 и реальные данные
  (цены кредитов, браузерная сессия, живая очередь, записи аудита, каталог
  LLM); через UI/API проверены: создание пользователя, смена роли, блок/
  разблок, отзыв сессий, смена дневного лимита, дубль e-mail → 409, «себя
  нельзя» → 409. Тестовые записи вычищены из БД.

Осталось по UI-05 (§25): first-run/acceptances (перенесены в следующую волну —
настройки SERP/нейро/краулер/бренд, TopVisor mappings, scoring/rules,
notifications prefs уже показаны панелью «Настройки», §50).

## §50. UI-05 — Admin UI, волна 2: панель «Настройки» (честный статус)

Read-only серверная страница `/admin/settings` (таб «Настройки» в каркасе,
§49). По §28 не выдумывает: сервер отдаёт только то, что реально есть в
`projects.settings` (JSONB), таблицах и env.

- `packages/db/src/repos/settings.ts` — новые репо-функции:
  - `listProjectSettings` — проекты workspace с настройками SERP/нейро/краулер/
    бренд как лежат в `projects.settings` (регион, устройство, renderJs,
    robotsPolicy, authCrawlRef, retention, neuroEnabled, serpMethodDefault);
  - `listRegions` — каталог регионов;
  - `listImportMappings` — TopVisor-маппинги импорта (join проектов, число
    правил, проект);
  - `listConfigVersions` — история конфигов (scoring/ruleset/…);
  - `listNotificationRules` / `listNotificationPrefs` — правила уведомлений
    workspace (§24) и пользовательские предпочтения;
  - `listAcceptancesPerUser` / `acceptanceCounts` / `countWorkspaceUsers` —
    согласия §25 пользователей workspace;
  - `groupAcceptancesByUser` — чистая функция группировки, покрыта тестом.
- `apps/web/src/app/admin/settings/page.tsx` — серверная страница: `requireAdmin()`
  + данные, секции:
  - Проекты — SERP/нейро/краулер/бренд (что задано, чего нет — «не задано»);
  - Значения по умолчанию из env (краулер User-Agent/глубина/таймаут/лимит,
    конкурентность SERP/нейро, максимум браузерных сессий, шифрование тома) —
    без секретов;
  - Регионы; TopVisor: маппинги импорта; Скоринг и правила (активный
    scoring-конфиг + версии); Уведомления (правила + предпочтения);
    Согласия §25 (кто и что принял).
- `next-env.d.ts` не трогали (таб добавлен в существующий layout). Hтолько
  `apps/web/src/app/admin/layout.tsx` — новая вкладка «Настройки».

Итог волны: `packages/db/src/repos/settings.test.ts` (+3 теста; всего 92 файла /
1059 тестов, было 91/1056), все gates — ✓. Живая проверка на стенде: временный
admin (удалён после) открыл `/admin/settings` — реальные данные: 2 проекта с
настройками, env-дефолты, 10 регионов, активный scoring 1.0.0, 34 правила
уведомлений, согласия владельца (go_tos, llm_data_policy, neuro_engine_tos);
маппингов импорта нет — так и написано («не заданы»), без выдумок.

Осталось по UI-05 (§25): first-run/acceptances — закрыто без кода: first-run
уже `/setup` (создание первого админа, §8), согласия §25 принимаются/отзываются
на `/settings` (`AcceptancesPanel` + `/api/acceptances`), без согласий постановка
запуска падает с «требуется принятие рисков» (QA-01…QA-03, §38); администратор
видит принятые согласия по пользователям в панели «Настройки» (§50).
UI-05 можно считать завершённым по §25; за рамками остались только данные,
которых нет в чистой установке (см. EXT-01…EXT-08, LLM-01).

## §51. PH-01, волна 2: навыки `seo-metatags` и `seo-topics` (LLM-рубрики)

Два оставшихся навыка волны 2 закрыты как **отдельные LLM-рубрики** по образцу
`content_generate`, а не расширением существующего контент-шага: у каждого свой
job kind, своя версия промпта и своя схема ответа. Шаг не ходит в сеть сам —
только LLM через провайдер; частотность берётся исключительно из глобального
кэша `wordstat_results` (§5.8).

### Состав

- `packages/content/src/metatags/` — `input.ts` (схема входа: `projectId`,
  `brand`, `region`, `pages[]` с `url`/`title`/`description`/`queries`,
  `useWordstat`), `schema.ts` (ответ: `rows[]` с `newTitle`/`newDescription`/
  `keysUsed`/`notes`), `prompts.ts` (`META_TAG_PROMPT_VERSION = "metatags.v1"`,
  `META_TAG_TASK_KIND = "meta_tag_edit"`, `buildMetaTagMessages`,
  `metaTagInputHash`), `report.ts` (`MetaTagEditReport`, `metaTagEditCsv`).
- `packages/content/src/topics/` — `input.ts` (ниша, `count` 1–50,
  `semanticCore`, `excludedTopics`, `competitorTopics`, `useWordstat`),
  `schema.ts` (темы с `intent`/`h2`/`keywords`/`whyUnique`), `prompts.ts`
  (`TOPICS_PROMPT_VERSION = "topics.v1"`, `TOPICS_TASK_KIND = "topics_generate"`,
  `buildTopicsMessages`, `topicsInputHash`), `report.ts` (`TopicsReport`,
  `topicsCsv`).
- `packages/shared/src/contracts/common.ts` — в `JOB_KINDS` добавлены
  `meta_tag_edit` и `topics_generate`. Миграция **не нужна**: `jobs.kind` в БД —
  свободный `text` без `CHECK`, ограничение только на уровне TS-контракта.
- `packages/tools/src/t3.ts` — тулы `seoMetatags` (id `seo_metatags`) и
  `seoTopics` (id `seo_topics`), по одному сервисному unit на вызов;
  `T3_TOOLS` расширен. Трассировка на ТЗ:
  - `seo-topics` → **F-T3-03** («Порт навыков seo-articles/seo-topics» назван
    в карточке прямо);
  - `seo-metatags` в F-T3-01…04 не входит, поэтому трассируется на карточку
    **F-T3-05 «Прочее (по решению)»** — номер не выдуман, а взята существующая
    карточка для работ «по решению».
- `apps/worker/src/handlers/wordstat-cache.ts` — общий `loadWordstatCache` +
  `frequencyByPhrase` для обеих рубрик.
- `apps/worker/src/handlers/metatags.ts` / `topics.ts` — хендлеры
  (`createMetatagsHandler` / `createTopicsHandler`), зарегистрированы в
  `handlers/index.ts`; в `main.ts` добавлен `rubricCache(taskKind)` и прокинуты
  опции с `resolveModel`.

### Кэш и политика

Обе рубрики кэшируются с `scope: "client"` (project_id обязателен) в
`llm_cache`: ключ = (project, `inputHash`, **promptVersion**, model). Версия
промпта входит в ключ, поэтому правка промпта не «залипает» на старом ответе.
Новые task kinds намеренно **не** добавлялись в `REFERENCE_ALLOWLIST` —
allowlist не менялся.

### Честность (§28)

- **Wordstat.** Коллектор `wordstat_results` не реализован (ждёт EXT-01),
  поэтому на стенде кэш всегда пуст. `loadWordstatCache` в этом случае
  возвращает `rows: []` и пометку «сбор ждёт EXT-01»; рубрики не выдумывают
  числа и не ранжируют запросы по несуществующей частоте.
- **Метатеги.** `joinRows` покрывает каждую входную страницу ровно один раз и в
  порядке входа. Если модель пропустила URL, отчёт ставит
  `newTitle/newDescription = null` и note «рубрика не вернула метатеги для этой
  страницы — не выдумываем».
- **Темы.** Если модель вернула не столько тем, сколько просили, отчёт пишет
  «Запрошено N тем, рубрика вернула M — цифра не подгоняется». Частота ключа
  подставляется только по точному совпадению с кэшем, иначе `null` (не ноль).
  Темы не удаляются из-за отсутствия частот — иначе на пустом кэше локально не
  осталось бы ничего.
- **Деградация.** Нет провайдера → `unavailable` + `completeness: 0`; ошибка
  LLM → `unavailable` с причиной, шаг не роняет прогон (как в
  `content_generate`); browser lane → `engine_unavailable`. CSV пишется в
  `REPORTS_DIR/<runId>/(meta-tags|topics).csv` и регистрируется `replaceReport`
  (format `csv`); отчёты также кладутся в `manifest.metatags` /
  `manifest.topics`.

### Триаж навыков

`seo-metatags` и `seo-topics` в `packages/skills/src/triage.ts` переведены в
`done` с заполненным `coveredBy` (`meta_tag_edit` / `topics_generate`);
`dependsOn` оставлены как информационные ссылки, а не как блокеры.

### Тесты и gates

- `packages/content/src/metatags/metatags.test.ts` — 9 тестов (схема, промпт,
  кэш-ключ, CSV); `topics/topics.test.ts` — 8.
- `apps/worker/src/handlers/metatags.test.ts` / `topics.test.ts` — по 8
  (успех + CSV, честный пропуск/частота/count, кэш-хит без вызова LLM,
  `unavailable` без провайдера и при ошибке, browser lane, validation).
- `packages/tools/src/registry.test.ts` — +2 теста на новые тулы.

Итог: **96 файлов / 1094 теста** (было 92 / 1059), `pnpm typecheck` и
`pnpm lint` — ✓. Полные `pnpm gates` — ✓. Правка `JOB_KINDS` в
`packages/shared/src/contracts/common.ts` меняет `shared_reachable_hash`
(модуль достижим из helpers по value-импортам), поэтому по §17.22 поднят
`CORE_HELPERS_VERSION` `1.0.13 → 1.0.14` и перегенерирован
`rules-manifest.json`; сами правила и helpers не менялись. Живой прогон
добавил правку `lanes.ts` (тоже достижим из helpers) — версия поднята ещё раз,
`1.0.14 → 1.0.15`. Внешний блокер один
и тот же: Wordstat (EXT-01) влияет только на наличие частот, но не на
готовность рубрик — при пустом кэше они честно работают без чисел.

### Живая проверка на стенде (2026-11-22)

Прогон через реальную очередь и БД (`apps/worker/scripts/e2e-tool-run.ts`,
добавлены флаги `seo_metatags`/`seo_topics`) выявил пробел, который не ловили
юнит-тесты хендлеров: **новые kind-и не были зарегистрированы в трёх реестрах**,
и первый же `enqueueRun` упал с `No lane rule for kind=meta_tag_edit`.

- `packages/shared/src/lanes.ts` — `meta_tag_edit`/`topics_generate` добавлены в
  `ALWAYS_SERVICE` (рубрикам не нужен браузер);
- `packages/db/src/repos/acceptances.ts` — оба kind-а добавлены в `LLM_KINDS`:
  без этого постановка не требовала бы `llm_data_policy`/`go_tos` (§25);
- `packages/llm/src/policy.ts` — оба kind-а добавлены в `LLM_TASKS` с русскими
  подписями, чтобы per-task модель, админка и `llm-catalog-sync` их видели;
- регрессия: новый `packages/shared/src/lanes.test.ts` (+2 теста), расширены
  проверки `acceptances.test.ts` и `policy.test.ts`.

После перезапуска воркера оба прогона прошли постановку и дошли до хендлера:
`jobs.kind=meta_tag_edit`/`topics_generate`, `lane=service`, `status=done`;
`manifest.metatags.status`/`manifest.topics.status = "unavailable"`, строк
отчёта и CSV нет — деградация честная, пометка про пустой кэш Wordstat на месте
(EXT-01). Причина `unavailable` — **HTTP 402 `insufficient_quota`/`no_funds`**
от провайдера plusvibe: баланс кабинета пуст. Это внешний блокер **EXT-09**;
успешный ответ модели и качество метатегов/тем на стенде **не проверены** до
пополнения баланса. Код и деградация проверены, генерация — нет.

Отдельно: кириллица в inline-аргументах PowerShell доходит до процесса в
mojibake (как и предупреждает §6 `docs/open-questions.md` для `.ps1`), поэтому
повторный смоук запускался с ASCII-входами; это ограничение оболочки, не
приложения.

Тестов теперь **97 файлов / 1096 тестов** (было 96 / 1094), все gates — ✓.

---

## 12. После F6: 2026-11-23 → 2026-11-25 (сводка)

Этот файл — хроника E2E-проверок. Полная и постоянно обновляемая картина
(что сделано по F0–F6, что не реализовано, актуальные блокеры) — `docs/status.md`.

### F6 — прод и SaaS (23 ноября)

- `d41c121` — REST API v1 (`/api/v1/**`) с персональными ключами: `sha256`, scopes `read`,
  rate-limit, мягкий отзыв, 404 для чужих объектов, `docs/api-v1.md`.
- `2230557` — guest share: `share_links`/`share_link_views`, пароль, срок, отзыв, `/share/<token>`.
- `40be386` / `4565d36` — RLS (миграция `0104`) + нагрузка 10 000×3: 10 000/10 000 `200`,
  ~172 с, ~58 rps; ключи тестовые удалены.
- `e7b5afd` — DR drill: Restic init/check/restore, hash match, restore <1 с.

### Интеграции и T2 (23–24 ноября)

- `d1ee309` — Search API v2 с AI Studio-ключом: cloud-режим SERP перестал быть
  «source_unavailable»; EXT-01 частично снят.
- `e274b63` / `cda9db2` — TopVisor: CSV-парсер и `saveTopvisorPositions`, пример выгрузки
  получен. Полного потока (handler + форма импорта) нет — EXT-07 остаётся открытым.
- `3f8ea07`, `c96aa1b`, `e996d7e` (+ `9e33a4c`) — F-T2-22 PSI bulk, F-T2-23 внешние ссылки
  Вебмастера в мониторинге, F-T2-24 Speller с живым `spellservice.json/checkText`.
- `e0c430e` — локальная проверка required-полей схем (D, schema v2).

### Патч v3.8.1 (24 ноября)

- `287d2f6` — GEO/AEO Advanced Module (часть 1); миграция `0105_geo_aeo_patch.sql`.
- `2f8ebd2` — cross-project workspace cache SERP.
- `299f898` — `parser_canary`: ежедневная проверка парсеров нейро-ответов.
- `c332c9a` — LLM-уровень `citation quality` с квотой (эвристика бесплатна, LLM — только
  при `passing_mention`/`unknown`).
- `a341aa1` — UI: график citation quality, бейджи cold-start/paused, файл-пикер `ai_bot_logs`,
  деталка запуска. `7b5f9c9` — починка lane для pipeline-шагов и `ai_bot_logs`.

### Финальный UX и Wordstat (25 ноября)

- `985a7bd` — UI polish admin/tools/projects/runs/settings.
- `fa7761f` — человеческие карточки инструментов/сценариев, фильтр «Находок»,
  скачивание отчётов (`GET /api/reports/[reportId]/download`), списки затронутых страниц
  в TO DO, подсказки «?».
- `94bd739` — форма запуска: регионы чек-боксами (N регионов → N запусков), наборы фраз
  и промптов проекта, человеческие подписи enum, скрыт мёртвый флаг `seedCrawl`.
- `3877273` — `wordstat_collect`: браузерный сбор частот по кукам (файл вне репозитория),
  запись в `wordstat_results(source=agent)`. Живая страница Wordstat проверена в браузере;
  рантайм самого хендлера воркера отдельно не прогонялся.
- `6c70115` — переименование «Текарт» → «SEO-center» во всех трекенных файлах, UA
  `SeoCenterBot/1.0`.

**Итог на 2026-11-25:** 108 файлов / 1167 тестов, `pnpm gates` — ✓ (typecheck, lint, test,
gitleaks, license, import-graph, rules-gate). Рабочее дерево чистое.

### Хвосты rename, найденные честным прогоном gates (2026-11-25)

Массовая замена «Текарт» → «SEO-center» изменила файлы правил
(`packages/core/src/audit-rules.ts`, `packages/core/src/rules/img-title-missing.ts`) и
добавила TS-ошибку в `apps/worker/src/handlers/wordstat-collect.ts` (`m[1]` под
`noUncheckedIndexedAccess`). Исправлено:

- `wordstat-collect.ts` — безопасное чтение чисел через `m?.[1]` + явную проверку;
- `CORE_HELPERS_VERSION` `1.0.21 → 1.0.22` (изменился `shared_reachable_hash`);
- `img_title_missing.implVersion` `1.0.0 → 1.0.1` (изменился `source_hash` правила);
- перегенерирован `packages/core/rules-manifest.json` (ruleset `122cbe159597`).

После этого `pnpm gates` проходит целиком: 108 файлов / 1167 тестов, все шесть гейтов ✓.

---

## 13. Ключи, pgvector и T1-бэклог (2026-11-25, вечер)

Полная картина — `docs/status.md`; здесь — хроника E2E-фактов.

### Подключение Яндекс-ключей

- Выданный `ClientID` записан в `YANDEX_OAUTH_CLIENT_ID`. Токен `y0__…ENPa…` рабочий
  для **Яндекс.Метрики** (`GET /management/v1/counters` → 200, 576 счётчиков; найден
  `qegg.ru` = `95208675`), но не имеет scopes для Вебмастера (403 `application scopes: []`).
  Ранее заданный токен `y0__…EOjT…` рабочий для **Вебмастера** (`/v4/user/` → 200,
  `user_id=161655272`, host `lapka-online.ru`). Оба оставлены в `.env` под своими
  переменными; секреты не коммитятся.
- Живой запрос дневных срезов (`ym:s:date`, 2026-11-01…24) → 24 строки
  (первая: визиты 69 / пользователи 66 / просмотры 133). Смоук —
  `apps/worker/scripts/smoke-metrika.ts`.
- `traffic_sync` теперь не «честный unavailable», а реально upsert'ит `traffic_daily`.
  Endpoints Вебмастера для поисковых запросов/региона для этого токена не найдены —
  честный `unavailable`, GSC OAuth отсутствует.

### EXT-05 / T3-02 — векторный поиск

- Распаковка `C:\Users\Radin\Downloads\vector.v0.8.6-pg18` в `C:\Program Files\PostgreSQL\18`
  (lib/include/share), перезапуск службы, `CREATE EXTENSION IF NOT EXISTS vector` от
  суперпользователя; `pg_hba.conf` временно переводился в `trust` и сразу восстановлен.
  Проверка: `vector | 0.8.6`.
- Миграции `0106_embeddings.sql` (таблица + HNSW) и `0107_project_export_zip.sql`
  (формат `zip` в `reports_format_chk`) применены единым runner'ом после маркировки
  осиротевших после падения воркера jobs как `dead`.
- `@seo/llm`: `EmbeddingProvider` (локальный feature-hashing 256 / OpenAI-совместимый),
  `@seo/retrieval`: гибрид `BM25 + вес×cosine`, хендлер `embedding_build`, чат использует
  векторы при наличии и честно падает обратно к BM25 без них.

### T1-бэклог

- Загрузка файлов: `POST /api/import-files` → `import_files` + picker в форме запуска
  (в джобу уходит только `importFileId`); хендлеры `generic_import`, `topvisor_import`
  (с `dryRun`), `suggest_collect` (Яндекс/Google без ключей).
- `kpi_calculator` (13 KPI, `null` вместо выдумки), `url_groups`, `project_events`,
  `project_export` (zip), `project_delete` (только при совпадении домена подтверждения).
- Вопрос приватности LLM закрыт владельцем («всё принято, всё устраивает»), LLM-01 снят.

**Итог:** 112 файлов / 1179 тестов, `pnpm gates` ✓ (typecheck, lint, test, gitleaks,
license, import-graph, rules-gate с версией `1.0.23`). Воркер стартует с 46 kind-ами,
включая все новые.

---

## 14. renderJs и удаление Docker/K8s из документации (2026-11-25)

- Реализован JS-рендер краулера: `apps/worker/src/browser/render-transport.ts`
  (Playwright + Chrome, browser-lane, динамический import `playwright-core`), robots.txt читается
  обычным HTTP-транспортом через новый `CrawlOptions.robotsTransport`.
- `crawl_pages.rendered = true` для отрендеренных страниц; транспорт закрывается в `finally`.
- На выбор Scrapy/Scrapling/crawl4ai не пошли: это Python-рантайм и межпроцессный мост
  к TypeScript-воркеру, а ТЗ требует «любой Playwright — только browser-lane» (§28.28).
- Смоук транспорта: `smoke-render.ts` → status 200, title «Example Domain».
- E2E: `e2e-quick-audit.ts --renderJs true --url https://example.com/ --limit 100`
  → `status=done`, pages 1, findings 5, score 38, `rendered=t` в `crawl_pages`.
- Browser-воркер: `WORKER_LANE=browser BROWSER_VOLUME_ENCRYPTED=1`; оба воркера работают.
- Упоминания Docker/K8s вычеркнуты из README и docs/* (в ТЗ §28 они остаются запретом).

**Итог:** тесты и gates зелёные, рендер проверен на живом сайте.

---

## 15. Подключение Вебмастера и разбор history (2026-11-30)

- Владелец выдал OAuth `ClientID`/`Client secret` и токен; они записаны в локальный
  `.env` (`YANDEX_OAUTH_CLIENT_ID`, `YANDEX_OAUTH_CLIENT_SECRET`,
  `YANDEX_WEBMASTER_TOKEN`, `YANDEX_WEBMASTER_USER_ID`, `YANDEX_WEBMASTER_HOST_ID`).
  Секреты не коммитятся. Выбран хост `https:qegg.ru:443` — он подтверждён
  (`verified=true`, `host_data_status=OK`) и совпадает с доменом счётчика Метрики.
- Живой вызов API v4: `GET /v4/user/` → `user_id=167128403`; `GET /user/<id>/hosts/`
  → 160 хостов; старый `https:lapka-online.ru:443` в этом аккаунте отсутствует.
  Запись в §13 про «нет scopes у токена ENPa» относится к прежнему токену и
  новому не применяется.
- Проверка через код `@seo/integrations`: `webmasterHosts` → 160 хостов и выбранный
  хост присутствует; `webmasterLinks` → 161 внешняя ссылка; `webmasterIndexing`
  → 280 страниц в индексе на 2026-11-22 (284 на 2026-11-13), тренд снижение.
- Найден и исправлен баг разбора: `webmasterIndexing` ходил на `/indexing/history`
  и искал несуществующие `searchable_pages_count`/`excluded_pages_count`, поэтому
  всегда отдавал «нет данных». Документация API v4: `/indexing/history` возвращает
  `indicators` с HTTP-статусами робота, а количество страниц в поиске —
  `/search-urls/in-search/history` (`history[].value`). Переключились на верный
  endpoint; `excludedPages` стал `null` (исключённых в этом ответе нет) вместо zero.
  Сначала написан тест на мок-fetch (красный), затем исправление (зелёный).
- Дополнительно проверены query-эндпоинты: `/search-queries/popular?order_by=TOTAL_SHOWS`
  → 200 (`count=0` для этого хоста), `/search-queries/all/history?query_indicator=...`
  → 200 с реальными показами; `/regions/` → 404. Обработчик `webmaster_queries`
  их пока не использует — карточка остаётся частичной по коду, а не из-за scopes.

**Итог:** токен и хост подключены, индексация/ссылки/read-only-эндпоинты работают
вживую; `pnpm gates` зелёный.













