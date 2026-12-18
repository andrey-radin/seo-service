# P0: автоматическое обновление токена Google Search Console

## Проблема

`GSC_ACCESS_TOKEN` живёт около часа. Воркер держит снимок env при старте, а
`token_refresh` не реализован: после истечения токена `integration_sync
source=gsc/both` пишет `GSC-запросы недоступны: HTTP 401`, а `index_check
source=gsc_inspection` возвращает строки `unknown` с ошибкой 401. Обновление
выполнялось только вручную скриптом `gsc-oauth.ts refresh`.

## Решение

- `packages/shared/src/env.ts`: добавить `GSC_REFRESH_TOKEN` в схему env, иначе
  валидированный снимок воркера его отбрасывает.
- `packages/integrations/src/google-oauth.ts`: чистая функция обмена
  `refresh_token` на `access_token` и провайдер токена с кэшем в памяти,
  однократным повтором запроса при `HTTP 401` и обновлением по истечении
  `expires_in` (запас 60 с). Секреты не логируются и не возвращаются в тексте
  ошибок.
- Воркер: один провайдер на процесс создаётся в `main.ts` из валидированного
  `config.env` и передаётся в `integration_sync` и `index_check`. Без
  `refresh_token` сохраняется прежнее поведение со статическим access-токеном.
- `integration_sync target=queries`: при недоступности refresh пишет причину в
  `notes`/`unavailableSources`, не падает.
- `index_check source=gsc_inspection`: при невозможности получить токен даёт
  `no_rights` с причиной.
- Preflight: проверка `integration:gsc` для согласованности `GSC_SITE_URL`,
  `GSC_ACCESS_TOKEN` и пары `GSC_REFRESH_TOKEN` + `GOOGLE_OAUTH_CLIENT_ID/SECRET`.
- UI/админка: статус GSC учитывает refresh-креды; ключи
  `GSC_REFRESH_TOKEN`, `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`
  доступны в панели env-ключей (маскированно).
- Документация: обновить `docs/integrations.md`, `.env.example`.

## Критерии приёмки

- Провайдер обменивает refresh-токен, кэширует access-токен и не обращается к
  токен-эндпоинту повторно до истечения срока.
- При ответе GSC `HTTP 401` с истёкшим access-токеном провайдер обновляет токен
  и повторяет запрос один раз; повторный 401 возвращается как ошибка.
- `integration_sync source=gsc` с `GSC_REFRESH_TOKEN` без `GSC_ACCESS_TOKEN`
  получает запросы и сохраняет набор фраз.
- `index_check source=gsc_inspection` использует обновлённый токен.
- `GSC_REFRESH_TOKEN` без пары client id/secret или без `GSC_SITE_URL` даёт
  `fail` в `production-preflight`; полная конфигурация — `pass`.
- `pnpm gates` и `pnpm --filter @seo/web build` проходят.

## Вне рамок

- Запись обновлённых токенов в `.env` или БД (кэш живёт в памяти процесса;
  после рестарта выполняется один refresh).
- Per-project OAuth-креды Google и переписывание скрипта consent-флоу.
