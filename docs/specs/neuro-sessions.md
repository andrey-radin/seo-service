# Нейро-сессии: логин, прогрев, прокси, решение капчи

Запрос пользователя (после e2e-прогона): реализовать все 4 пункта —
ручной вход, прогрев профилей, резидентские прокси, fallback-солвер капчи
(2captcha). Пункты 1–2 — операторские скрипты; 3–4 — код.

## Решения

### 1. Ручной вход (`apps/worker/scripts/neuro-session.ts login`)

Скрипт запускает headed persistent context по `profilePath` сессии и
открывает точку входа движка. Пользователь логинится вручную, закрывает
окно или жмёт Ctrl+C — профиль сохраняет cookies/localStorage.

- `--engine <name>` — движок из `NEURO_ENGINES`; `--profile <path>` —
  переопределение пути; без них читается `browser_sessions` из БД
  (purpose=neuro, projectId опционально).
- `--wordstat` — отдельный режим: headed Chrome с `WORDSTAT_STORAGE_STATE_PATH`
  (или cookies-файлом), после закрытия сохраняет `storageState` обратно —
  это и есть «вход в Wordstat».

### 2. Прогрев (`neuro-session.ts warmup` + авто в транспорте)

- В `NeuroEngineProfile` добавлено `homeUrl` — «домашняя» страница движка.
- Транспорт (`warmup: true`, default) перед первым `ask`/`probe` по
  `profilePath` за процесс делает один лёгкий заход на `homeUrl` и ждёт
  3–8 с (set `warmedProfiles` в памяти — не на каждый промпт).
- Скрипт `warmup` делает более глубокий прогрев: homeUrl → entry без
  запроса → homeUrl, паузы 5–15 с, опционально `--headed`.

### 3. Прокси (`NEURO_BROWSER_PROXY`)

- env: `NEURO_BROWSER_PROXY` — URL вида `http://user:pass@host:port` или
  `socks5://host:port` (без схемы тоже принимается, подставляется http).
- `parseProxyUrl()` в `@seo/neuro` → playwright `proxy` option
  (`server/username/password`). Битый URL → честный `unavailable`, не падение.
- Применяется только к neuro-транспорту (browser-lane). SERP/render не
  трогаем — у них свои транспортные файлы и свои риски.

### 4. Капча-солвер (`TWOCAPTCHA_API_KEY`)

- `packages/neuro/src/captcha.ts`: `CaptchaSolver` порт +
  `createTwoCaptchaSolver(apiKey)` — 2captcha API v1 (`in.php`/`res.php`,
  `json=1`): submit `method=yandex&sitekey&pageurl` → poll `action=get` →
  token. Таймауты/ретраи ограничены, ошибки → `{ok:false}`.
- Детект SmartCaptcha в странице: `[data-sitekey]` или
  `iframe[src*="smartcaptcha"]` (sitekey из `src`/`data-sitekey`).
- Инжекция: `input[name="smart-token"]`/`textarea[name="smart-token"]` =
  token + `dispatchEvent(input/change)`; затем `page.reload()` и одна
  повторная попытка `waitForSelector`. Не вышло → честный `captcha`.
- Вызов — только при обнаруженной капче и только один раз на `ask`/`probe`.
  Без ключа поведение прежнее (статус `captcha`).

### Проводка

- `apps/worker/src/browser/neuro-transport.ts`:
  `createNeuroTransportFromEnv(env)` собирает
  `createPlaywrightTransport({proxy, captchaSolver, warmup})`.
  Используется в `neuro-check.ts` и `neuro-session-health.ts`
  (вместо голого `createPlaywrightTransport()`).

### env (.env.example + .env)

Новые переменные (см. `.env.example`): `NEURO_BROWSER_PROXY` (http(s)/socks5),
`TWOCAPTCHA_API_KEY`, `NEURO_WARMUP` (default `true`).

## Изменение спеки §28

Комментарий в `serp-transport.ts` фиксировал запрет solve-сервисов
(§28). Владелец явно запросил fallback-солвер — фиксируем здесь:
**solve-сервисы разрешены только как fallback при уже показанной капче**,
не как способ массового обхода; провайдер — опциональный ключ 2captcha.

## Тесты

- `captcha.test.ts`: submit/poll happy path, `CAPCHA_NOT_READY` → retry,
  ошибка API → `ok:false`, отсутствие ключа → solver `null` в helper.
- `transport` unit: `parseProxyUrl` (валидный/невалидный), sitekey-детект
  на mock-page (только чистые функции, без playwright).
- env: новые ключи парсятся, дефолты корректны.

## Не делаем

- Прокси для SERP/render-транспортов и wordstat — отдельная задача.
- Решение не-Яндекс капч (Turnstile и т.п.) — только SmartCaptcha.
- Автоматический ретрай логина — логин только ручной (скрипт).
