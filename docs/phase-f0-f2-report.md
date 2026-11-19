# Отчёт фаз F0/F1/F2 — монорепозиторий `seo-service`

Дата: 2026-11-19. Ветка `main`, origin: `github.com/andreyradin2017-beep/seo-service` (private).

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

## 3. Отклонения без БД (зафиксированные ожидания к F3+)

- **PostgreSQL/psql/Docker на машине отсутствуют** ⇒ НЕ проверены: сгенерённые миграции, единый runner с advisor-lock/авто-бэкапом, better-auth runtime, contracts drizzle-zod.
- Имплементация помечена как перенесённый код поверх контрактов; валидация БД-части — на этапе F3 после доступа к PG.
- SSO-обвязка (better-auth) — только по контрактам; runtime-access не тестировался.

## 4. Go/No-Go — спики Appendix C

| Спайк | Статус | Решение на фазу F3+ |
|---|---|---|
| OpenCode Go — модели/API/квоты (§9.5) | **No-Go до доступа** | Адаптер `LLMProvider` с честным статусом `provider_unavailable` (§28: не симулировать нейро-данные). «Go» после выдачи владельцем доступа/тест-ключа и проверки `/inference/v1/models`. |
| Yandex Cloud триал — Wordstat/Search API v2 (§11.2/§11.10) | **No-Go до аккаунта** | Сервисные адаптеры уже перенесены (SearchProvider/WordstatProvider + Zod-контракты). «Go» после создания каталога/ключей и подтверждения квот. Ключи — через ротацию, redact в логах. |
| Канал доступа коллег (§23.2) | **No-Go до подтверждения владельца** | Рекомендация: **белый IP + Caddy + Let's Encrypt** (`infra/Caddyfile` готов); fallback Cloudflare Tunnel; опция Tailscale Funnel. «Go» после подтверждения white-IP+домена. |

## 5. Что дальше

1. F3+ сервис-слой: база и миграции, better-auth, croner/worker, crawler, serp, neuro, llm.
2. Проверка миграций/runtime после доступа к PostgreSQL/Yandex-спайкам.
3. Канал доступа — по подтверждению владельца (white-IP/домен).
