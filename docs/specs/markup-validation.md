# Статус: ЧАСТИЧНО РЕАЛИЗОВАНО

Social-часть (og:*/twitter:*) реализована в extra-audit категории `social`: `social_og_missing`, `social_og_url_mismatch`, `social_twitter_card_missing` (helpers 1.0.35). JSON-LD/hreflang-валидация — в работе, правила `markup.*` ещё не добавлены.

# Спека: валидатор микроразметки и SEO-тегов (markup-validation)

## Цель

Детерминированная проверка корректности микроразметки, SEO-тегов и social-тегов
на каждой обойдённой странице. Маркетолог без доступа к коду получает ответ
«разметка есть и валидна / есть, но сломана / её нет» с конкретными ошибками.

## Вход / ожидаемый результат

- Вход: страницы из `crawl_pages` (HTML уже в evidence), правила в `packages/core`.
- Результат: `findings` с `ruleId` вида `markup.*`, severity, `evidence_refs`,
  структурированный `data` (тип схемы, список ошибок). Отчёт по страницам —
  в manifest/scoring как у прочих правил.

## Границы

- Без LLM и без внешних API (validator.schema.org не дёргаем — офлайн-правила).
- Не меняем SEO-скор исторически: новые правила версионируются через
  rules-manifest, как существующие.
- Не дублируем то, что уже покрыто: title/meta/canonical/noindex — не трогаем.

## Состав проверок (детерминированные)

### JSON-LD / Microdata / RDFa — `markup.jsonld.*`

1. `markup.jsonld.parse` — JSON-LD не парсится как JSON.
2. `markup.jsonld.graph` — нет `@context`/`@type` верхнего уровня.
3. `markup.jsonld.required` — обязательные поля по типу Schema.org:
   - `Article`/`BlogPosting`/`NewsArticle`: `headline`, `author`, `datePublished`;
   - `Product`: `name`, `offers`; `offers`: `price`/`priceCurrency` или `AggregateOffer`;
   - `Organization`/`LocalBusiness`: `name`; `LocalBusiness`: `address`;
   - `FAQPage`: `mainEntity` с `Question`+`acceptedAnswer`;
   - `BreadcrumbList`: `itemListElement` ≥ 2;
   - `WebSite`: `potentialAction`/`url`.
4. `markup.jsonld.values` — поля-пустышки (`""`, `"N/A"`, `"-"`), `price` не число,
   `datePublished` не ISO-дата.
5. `markup.jsonld.duplicates` — два и более блока с одинаковым `@type`+`@id`/url.
6. `markup.jsonld.context-page` — тип не соответствует странице: `Product` на URL
   без признаков товара (эвристика по шаблону/контенту — только warning).
7. Microdata: `itemscope` без `itemtype`, `itemprop` без `itemscope` (warning).

### Open Graph / Twitter — `markup.social.*`

8. `markup.social.og` — нет `og:title`/`og:description`/`og:image` (warning).
9. `markup.social.og-url` — `og:url` ≠ canonical/final URL (warning).
10. `markup.social.twitter` — нет `twitter:card` при наличии og (info).

### hreflang — `markup.hreflang.*`

11. `markup.hreflang.self` — страница заявляет hreflang на себя, но не имеет
    `hreflang` на язык по умолчанию / нет `x-default` (warning).
12. `markup.hreflang.reciprocal` — A ссылается на B, но B не ссылается на A
    (проверяется post-crawl по всем страницам одного host).
13. `markup.hreflang.code` — невалидный код языка/региона.

### Canonical/robots для разметки — `markup.canonical.*`

14. `markup.canonical.chain` — canonical → redirect → canonical (info, по redirect-цепочке crawl).
15. `markup.canonical.duplicate` — несколько разных canonical на дублированном контенте
    (near-dup уже есть — связать, не дублировать).

## Технический дизайн

- Парсер JSON-LD: извлечение `<script type="application/ld+json">` + `application/ld+json; charset`.
  Уже есть sanitize/extract слой в crawler — расширяем.
- Таблица правил типов: `packages/core/src/markup/schema-requirements.ts`
  (тип → обязательные поля → тип значения). Данные, не код — легко расширять.
- hreflang reciprocal — отдельный post-pass после краула (нужен полный граф страниц),
  как orphan/duplicate rollup в finalize.
- Каждое срабатывание — `findings` + evidence; `data` содержит `{type, errors[], fields}`.

## Приёмка

- `pnpm test` — юнит-тесты на каждое правило (валидный/невалидный/граница).
- e2e: `quick_audit` на фикстурном сайте с подсадной разметкой → findings содержат
  ожидаемые `markup.*` ruleId.
- `pnpm gates` зелёный; манифест правил пересобран (`build:manifest`).

## Оценка

~1.5–2 дня: парсер + таблица требований + 15 правил + finalize-pass + тесты.
