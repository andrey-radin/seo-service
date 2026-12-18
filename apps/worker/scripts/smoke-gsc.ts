/**
 * Живая проверка GSC (EXT-02): список property + запросы за 7 дней для GSC_SITE_URL.
 *
 *   pnpm --filter @seo/worker exec tsx scripts/smoke-gsc.ts
 *
 * Читает GSC_ACCESS_TOKEN/GSC_SITE_URL из корневого .env. Без токена — честный
 * отказ, а не пустой список (§28).
 */

import {
  createGoogleAccessTokenProvider,
  gscQueries,
  gscSites,
  isGoogleHttpUnauthorized,
} from "@seo/integrations";
import { defaultDotEnvPaths, loadRuntimeDotEnv } from "@seo/shared";

loadRuntimeDotEnv(defaultDotEnvPaths());

// Тот же провайдер, что в воркере: статический access-токен и/или refresh.
const provider = createGoogleAccessTokenProvider({
  ...(process.env.GSC_ACCESS_TOKEN ? { accessToken: process.env.GSC_ACCESS_TOKEN } : {}),
  ...(process.env.GSC_REFRESH_TOKEN ? { refreshToken: process.env.GSC_REFRESH_TOKEN } : {}),
  ...(process.env.GOOGLE_OAUTH_CLIENT_ID ? { clientId: process.env.GOOGLE_OAUTH_CLIENT_ID } : {}),
  ...(process.env.GOOGLE_OAUTH_CLIENT_SECRET ? { clientSecret: process.env.GOOGLE_OAUTH_CLIENT_SECRET } : {}),
});
const resolved = await provider.getToken();
if (!resolved.ok) {
  console.error(`Токен GSC недоступен: ${resolved.error}`);
  process.exit(1);
}
console.log(
  `токен получен (${resolved.refreshed ? "обновлён по refresh_token" : "статический GSC_ACCESS_TOKEN"}), refresh настроен: ${provider.canRefresh}`,
);
const token = resolved.token;

// Как в воркере: при HTTP 401 токен обновляется и запрос повторяется один раз.
const sitesOutcome = await provider.run(
  (accessToken) => gscSites({ token: accessToken }),
  (result) => !result.ok && isGoogleHttpUnauthorized(result.error),
);
if (!sitesOutcome.ok) {
  console.error(`GSC недоступен: ${sitesOutcome.error}`);
  process.exit(1);
}
const sites = sitesOutcome.result;
type SiteRow = { siteUrl: string; permissionLevel: string };
const siteList = ((sites.data as { sites?: SiteRow[] } | undefined)?.sites ?? []) as SiteRow[];
console.log(JSON.stringify({
  sites: { ok: sites.ok, summary: sites.summary, ...(sites.error ? { error: sites.error } : {}) },
  properties: siteList.map((site) => `${site.siteUrl} (${site.permissionLevel})`),
}, null, 2));

if (!sites.ok) process.exit(1);

const siteUrl = process.env.GSC_SITE_URL ?? "";
if (!siteUrl) {
  console.log("GSC_SITE_URL не задан — запросы не проверялись");
  process.exit(0);
}
if (!siteList.some((site) => site.siteUrl === siteUrl)) {
  console.error(
    `GSC_SITE_URL="${siteUrl}" нет среди доступных property — подставьте точное значение из списка выше`,
  );
  process.exit(1);
}

const end = new Date();
const start = new Date(end.getTime() - 6 * 86_400_000);
const iso = (date: Date) => date.toISOString().slice(0, 10);
const queries = await gscQueries({
  token,
  siteUrl,
  startDate: iso(start),
  endDate: iso(end),
  limit: 25,
});
type QueryRow = { query: string; clicks: number; impressions: number; position: number };
const rows = ((queries.data as { queries?: QueryRow[] } | undefined)?.queries ?? []) as QueryRow[];
console.log(JSON.stringify({
  queries: { ok: queries.ok, summary: queries.summary, ...(queries.error ? { error: queries.error } : {}) },
  top: rows.slice(0, 10),
}, null, 2));
if (!queries.ok) process.exit(1);
