# Third-party notices

Проект использует код и идеи открытых проектов. Каждый фрагмент донорского кода копируется
с атрибуционным заголовком в файле и записью в этой таблице: донор → пин commit SHA → путь в HEAD →
путь в нашем репозитории → лицензия. Сверка пути с HEAD выполняется перед копированием (§0 ТЗ).

## Доноры (пин SHA фиксируется в момент первого копирования)

| Донор | Лицензия | Статус | Пин SHA | Что берём |
|---|---|---|---|---|
| [codextde/autoseo](https://github.com/codextde/autoseo) | MIT + NOTICE | не скопировано | — | UI-паттерны, safe-fetch, url-policy, throttle, crypto, access, queue-паттерны |
| [kamenarov/krawlify-app](https://github.com/kamenarov/krawlify-app) | MIT | не скопировано | — | парсинг/robots/sitemap/audit-правила, jsonld, finalize |
| [danishashko/serpent](https://github.com/danishashko/serpent) | MIT | не скопировано | — | simhash, crawl-filters, llms-txt, ngrams, xlsx-writer, link equity, WCAG |
| [AgricIDaniel/claude-seo](https://github.com/AgricIDaniel/claude-seo) | MIT | не скопировано | — | url_safety, page_checks, schema_ecommerce_validate (порт в TS) |
| [andreyradin2017-beep/seo-center](https://github.com/andreyradin2017-beep/seo-center) | внутренний донор (proprietary) | integrat.+generators+security+audit-rules/json-store+audit-store+skills перенесено | `459da797708478de471bed0727c92f5618e45cbb` | `.opencode/lib/{integrations(→@seo/integrations),generators(→@seo/reports),security(→@seo/shared/security),json-store(→@seo/shared/fs),audit-store(→@seo/core),pages}.ts`, `.opencode/skills/` (24 навыка → `packages/skills/skills/`; seo-center-backup исключён, wordstat→skills/wordstat+integrations), `.opencode/skills/wordstat/wordstat-api.js`, `.opencode/rules/audit-rules.*` (→@seo/core config + @seo/shared audit contract + @seo/skills method) |

## Библиотеки

Прямые зависимости перечислены в `package.json` каждого пакета. Лицензии проверяются
`pnpm gate:license` (allowlist: MIT, ISC, Apache-2.0, BSD-2-Clause, BSD-3-Clause, 0BSD, MPL-2.0,
Unlicense, CC0-1.0, BlueOak-1.0.0, Python-2.0, Artistic-2.0). Запрещены GPL/AGPL/SSPL и
нелицензированные пакеты.

## Правила копирования

1. Клонировать донора, запинить commit SHA, сверить путь с HEAD (пути в ТЗ — ориентир, не гарантия).
2. Скопированный файл начинается с заголовка: донор, SHA, исходный путь, лицензия, «modified».
3. Строка в таблице выше обязательна в том же PR.
4. Не копировать: платные data-API, симуляторы, in-process worker, BullMQ/Redis, fail-open robots.

## Сверка seo-center с HEAD (2026-11-18)

Клон: `C:\Temp\opencode\seo-center-donor` (локально; не является source of truth), пин `459da797…`.
Пути «что берём» сверены с HEAD `main` на дату выше.

Не копировать из seo-center (по §0/§28 и решению):
- `.opencode/lib/pages.ts` (серверный рендер HTML-панели донора; в монорепо заменяется `apps/web`);
- `.opencode/plugin/seo-ui.ts` (UI-монолит);
- `.opencode/skills/seo-center-backup/` (весь навык бэкапа донора — заменяется нами на `infra/restic`/`backup.sh` + `docs/deployment.md`; auth-ключи, OmniRoute и systemd-сервисы донора в монорепо не используются);
- `.opencode/tools/seo_collect/site_collect.py` (полный коллектор под конкретный стек; берутся только
  паттерны queue_lease/circuit_breaker/http_cache/usage_ledger как референс, не код);
- любые секреты/ключи из `.opencode` и `opencode.json` донора.

Из навыков переносятся SKILL.md (методики) + скрипты-утилиты как git-managed контент:
Python/JS/PS1/LICENSE-составные файлы не линтуются и не в typecheck (см. eslint ignore
`packages/skills/skills/**`), их исполняемость — ответственность оператора, не монорепо.
