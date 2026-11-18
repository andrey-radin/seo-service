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
| [andreyradin2017-beep/seo-center](https://github.com/andreyradin2017-beep/seo-center) | proprietary (внутренний донор) | не скопировано | — | доменные модули, навыки, генераторы «Текарт» |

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
