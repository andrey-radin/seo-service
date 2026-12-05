# yandex-direct

**Source verified:** `Context7 /websites/yandex_ru_dev_direct_doc_en`; `https://yandex.ru/dev/direct/doc/ru/concepts/format`; `https://provod.ai/ru/integrations/yandex-direct`. Not using provod. No paid calls. No campaign writes.

## Source URLs from user

- `https://provod.ai/ru/integrations/yandex-direct`
- `https://yandex.ru/dev/direct/doc/ru/concepts/format`

## Verified API

- Campaigns `POST https://api.direct.yandex.com/json/v501/campaigns`.
- `Authorization: Bearer <OAuth>`, `Accept-Language`, `Client-Login`, `Content-Type: application/json; charset=utf-8`.
- Body `{"method":"get","params":{"SelectionCriteria":{},"FieldNames":["Id","Name"]}}`.
- `result.Campaigns`, `result.LimitedBy`, API `error`.
- OAuth `https://oauth.yandex.com/authorize`, `response_type=code`, `client_id`, `redirect_uri`.
- Token `POST https://oauth.yandex.com/token`, `application/x-www-form-urlencoded`, `grant_type=authorization_code`, `code`, `client_id`, `client_secret`, `access_token`.
- User app fields: `ClientID`, `OAuth-token`, `Client secret`, `Redirect URI` `https://oauth.yandex.ru/verification_code`. **Secrets not printed/not stored in repo.**

## Implementation

- `packages/integrations/src/yandex-direct.ts`.
- `yandexDirectCampaigns` read-only `Campaigns.get`.
- `exchangeYandexDirectCode`.
- `buildYandexDirectAuthorizationUrl`.
- `readYandexDirectConfigFromEnv`.
- `packages/integrations/src/index.ts` export `./yandex-direct`.
- `packages/integrations/src/yandex-direct.test.ts`.
- No `@seo/shared` `INTEGRATION_KINDS` `yandex_direct`, no `CREDENTIAL_PROVIDERS`, no UI, no worker handler, no Reports API, no campaign mutation, no new dep.

## Env-only names

`YANDEX_DIRECT_CLIENT_ID`, `YANDEX_DIRECT_OAUTH_TOKEN`, `YANDEX_DIRECT_CLIENT_SECRET`, `YANDEX_DIRECT_REDIRECT_URI`, `YANDEX_DIRECT_CLIENT_LOGIN`, `YANDEX_DIRECT_API_BASE_URL`, `YANDEX_DIRECT_OAUTH_BASE_URL`, `YANDEX_DIRECT_ACCEPT_LANGUAGE`.

No `.env*` read/write; no `.mcp.json`; no `.git`; no secrets in code/logs; no commit/push. `.opencode` hard-deny `.env*`. Existing `opencode.json` secret not touched.

## Tests

- `pnpm.cmd exec vitest run packages/integrations/src/yandex-direct.test.ts`.
- `pnpm.cmd typecheck`.
- `pnpm.cmd gates`.
- Cases: `Campaigns.get`, defaults, no token, HTTP error, Yandex `error`, OAuth exchange, required fields, authorize URL, env.
- No secret output; test uses `test-token`, `test-secret`, not real credentials.
- **tests not run in design; then run.** `test-critic` / `@reviewer` not independent.

## checked / not-done

**checked:** `pnpm.cmd exec vitest run packages/integrations/src/yandex-direct.test.ts`; `pnpm.cmd typecheck`; `pnpm.cmd gates`; `git` no secret print.

**not-done:** `.env` not written; no real `YANDEX_DIRECT_*`; no live `Yandex Direct`; no `OAuth` token exchange live; no `Reports API`; no `RequestId` header (`FetchLike` no headers); no `redirect_uri` in token POST unless docs; no `provod`; no `INTEGRATION_KINDS`; no `@seo/shared`; no UI; no worker; no campaign mutation; no `@reviewer`; no `SkillSpector`; no commit/push.

**risks:** rotate pasted `OAuth-token`, `Client secret`, `ClientID`; `opencode.json` `apiKey`; no `.env`; `oauth.yandex.com` vs `oauth.yandex.ru`; `v501`; `Client-Login`.
