# P0: renderJs в browser-lane

## Проблема

Часть инструментов заявляет параметр `renderJs`, но обработчики отвечают
`engine_unavailable` «рендер JS ещё не реализован». Для `tool_run` (seo_tags) и
`checks` (tech_checks) `renderJs` вообще не попадал в маршрутизацию lane, а у
ряда browser-сценариев (SERP через браузер) обработчики также отказывали.

## Решение

- Общий хелпер `apps/worker/src/browser/render-loader.ts`:
  - `renderPageLoader(transport, resolveHost?)` — `fetchPage` с рендер-транспортом
    (SSRF-проверка и декодирование остаются в `@seo/crawler`);
  - `openPageLoader(...)` — валидирует пару `lane=browser` + `renderJs=true`,
    создаёт транспорт (или использует инъекцию тестов) и возвращает загрузчик с
    `close()`.
- Маршрутизация `packages/shared/src/lanes.ts`: `tool_run` и `checks` идут в
  browser-lane при `renderJs=true`.
- Обработчики, где заявлен `renderJs`:
  - `text_analysis` (`text_analyzer`, `zone_relevance`) — страницы читаются через
    рендер-транспорт;
  - `tool_run` (`seo_tags`) — payload получает `renderJs`, страницы читаются
    через рендер-транспорт;
  - `checks` (`tech_checks`) — HTTP-цепочка/TLS/заголовки остаются из HTTP-ответа,
    а в браузерной дорожке дополнительно выполняется рендер финальной страницы;
    результат пишется в `row.rendered` (`status`, `ttfbMs`, `bytes`,
    `contentType`, `error`);
  - `optimization_score` — страница и страницы медианы ТОП читаются через
    рендер-транспорт; для `engine=google` SERP собирается через браузер при
    `SERP_BROWSER_ENABLED=true`;
  - `crawl` (`site_structure`, `quick_audit`, `full_diagnostics`) — уже работал,
    покрыт тестами.
- Общий SERP-browser хелпер (`apps/worker/src/handlers/serp-browser.ts`) для
  `tz_copywriting`, `optimization_score`, `competitor_discovery`,
  `cluster_by_top` и `index_check` (`source=serp_site`, `method=browser`):
  поднимает `createSerpTransport` с pacing при `SERP_BROWSER_ENABLED=true`, честно
  отказывает `engine_unavailable` без capability-флага, закрывает транспорт в
  `finally`. Без флага/Chrome поведение остаётся честным отказом.
- `main.ts` прокидывает cloud-опции SERP в `copywriting`/`optimization_score`.

## Критерии приёмки

- `resolveLane("tool_run", { renderJs: true })` и `resolveLane("checks", { renderJs: true })`
  возвращают `browser`, без флага — `service`.
- `text_analyzer`, `zone_relevance`, `seo_tags`, `tech_checks`,
  `optimization_score` в browser-lane используют рендер-транспорт и закрывают его
  после джобы; без `renderJs=true` browser-lane даёт `engine_unavailable`, а
  `renderJs=true` в service-lane — `validation`.
- `tech_checks` в режиме `renderJs` сохраняет HTTP-поля (статус, TLS, цепочка) и
  добавляет `rendered` без подмены данных.
- `copywriting_brief`, `optimization_score`, `competitor_discovery`,
  `cluster_by_top`, `index_check` в browser-lane используют SERP-транспорт;
  без `SERP_BROWSER_ENABLED`/транспорта — `engine_unavailable`.
- Тесты не поднимают реальный Chrome (инъекция фейковых транспортов).
- `pnpm gates` и `pnpm --filter @seo/web build` проходят.

## Вне рамок

- Профили браузера `purpose=render` и общий DNS-pinning внутри Playwright.
- Рендер JS для `competitor_semantics` (kind всегда service-lane, флага renderJs нет).
