/**
 * Яндекс.Директ API v5.
 *
 * Source verified via Context7 `/websites/yandex_ru_dev_direct_doc_en` and `https://yandex.ru/dev/direct/doc/ru/concepts/format`:
 * HTTPS POST, `Authorization: Bearer <OAuth>`, `Accept-Language`, `Client-Login`, `Content-Type: application/json; charset=utf-8`.
 * Campaigns endpoint `https://api.direct.yandex.com/json/v501/campaigns`, body `{"method":"get","params":{"SelectionCriteria":{},"FieldNames":["Id","Name"]}}`,
 * response `result.Campaigns`, optional `result.LimitedBy`, API `error`.
 * OAuth `https://oauth.yandex.com/authorize` + `https://oauth.yandex.com/token`; `grant_type=authorization_code`, `client_id`, `client_secret`, `code`; `access_token`.
 *
 * Secrets are read from env by caller; never logged/returned. No writes to advertising campaigns. No new dependency.
 */

import { apiJson, type FetchLike } from "./http";

export const YANDEX_DIRECT_CAMPAIGNS_URL = "https://api.direct.yandex.com/json/v501/campaigns";
export const YANDEX_OAUTH_AUTHORIZE_URL = "https://oauth.yandex.com/authorize";
export const YANDEX_OAUTH_TOKEN_URL = "https://oauth.yandex.com/token";

export interface YandexDirectCampaign {
  id: string | number;
  name?: string;
  state?: string;
  status?: string;
  type?: string;
}

export interface YandexDirectApiError {
  code?: string | number;
  message?: string;
  detail?: string;
  requestId?: string;
}

export type YandexDirectCampaignsResult =
  | { ok: true; campaigns: YandexDirectCampaign[]; limitedBy?: number }
  | { ok: false; error: YandexDirectApiError };

export type YandexDirectTokenResult =
  | { ok: true; token: YandexDirectToken }
  | { ok: false; error: YandexDirectApiError };

export interface YandexDirectToken {
  accessToken: string;
  tokenType?: string;
  expiresIn?: number;
  refreshToken?: string;
  scope?: string;
}

export interface YandexDirectCampaignsInput {
  oauthToken: string;
  clientLogin?: string;
  selectionCriteria?: Record<string, unknown>;
  fieldNames?: string[];
  apiBaseUrl?: string;
  language?: string;
  fetchImpl?: FetchLike;
}

export interface ExchangeYandexDirectCodeInput {
  code: string;
  clientId: string;
  clientSecret: string;
  oauthBaseUrl?: string;
  fetchImpl?: FetchLike;
}

export interface BuildYandexDirectAuthorizationUrlInput {
  clientId: string;
  redirectUri?: string;
  oauthBaseUrl?: string;
}

export interface YandexDirectConfig {
  clientId?: string;
  oauthToken?: string;
  clientSecret?: string;
  redirectUri?: string;
  clientLogin?: string;
  apiBaseUrl?: string;
  oauthBaseUrl?: string;
  acceptLanguage?: string;
}

export async function yandexDirectCampaigns(input: YandexDirectCampaignsInput): Promise<YandexDirectCampaignsResult> {
  const oauthToken = input.oauthToken.trim();
  if (!oauthToken) return { ok: false, error: { message: "OAuth token required" } };

  const apiBaseUrl = (input.apiBaseUrl ?? "https://api.direct.yandex.com").replace(/\/+$/, "");
  const fieldNames = input.fieldNames ?? ["Id", "Name"];
  const body = JSON.stringify({
    method: "get",
    params: { SelectionCriteria: input.selectionCriteria ?? {}, FieldNames: fieldNames },
  });
  const headers: Record<string, string> = {
    Authorization: `Bearer ${oauthToken}`,
    "Accept-Language": input.language ?? "ru",
    "Content-Type": "application/json; charset=utf-8",
  };
  if (input.clientLogin?.trim()) headers["Client-Login"] = input.clientLogin.trim();

  const response = await apiJson<unknown>(input.fetchImpl, `${apiBaseUrl}/json/v501/campaigns`, {
    method: "POST",
    headers,
    body,
  });
  if (!response.ok) return { ok: false, error: { message: response.error } };

  const json = response.json;
  if (isRecord(json) && isRecord(json.error)) return { ok: false, error: normalizeYandexDirectError(json.error) };
  const result = isRecord(json) && isRecord(json.result) ? json.result : {};
  const campaignsRaw = Array.isArray(result.Campaigns) ? result.Campaigns : [];
  const campaigns = campaignsRaw.map(normalizeCampaign);
  const limitedBy = typeof result.LimitedBy === "number" && Number.isFinite(result.LimitedBy) ? result.LimitedBy : undefined;
  return { ok: true, campaigns, limitedBy };
}

export async function exchangeYandexDirectCode(input: ExchangeYandexDirectCodeInput): Promise<YandexDirectTokenResult> {
  const code = input.code.trim();
  const clientId = input.clientId.trim();
  const clientSecret = input.clientSecret;
  if (!code || !clientId || !clientSecret) return { ok: false, error: { message: "code, clientId, clientSecret required" } };

  const form = new URLSearchParams();
  form.set("grant_type", "authorization_code");
  form.set("code", code);
  form.set("client_id", clientId);
  form.set("client_secret", clientSecret);

  const oauthBaseUrl = (input.oauthBaseUrl ?? "https://oauth.yandex.com").replace(/\/+$/, "");
  const response = await apiJson<unknown>(input.fetchImpl, `${oauthBaseUrl}/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  if (!response.ok) return { ok: false, error: { message: response.error } };

  const json = response.json;
  if (isRecord(json) && typeof json.error === "string") return { ok: false, error: { message: json.error, detail: stringValue(json.error_description) } };
  if (!isRecord(json) || typeof json.access_token !== "string" || !json.access_token) return { ok: false, error: { message: "access_token missing" } };

  return {
    ok: true,
    token: {
      accessToken: json.access_token,
      tokenType: stringValue(json.token_type),
      expiresIn: numberValue(json.expires_in),
      refreshToken: stringValue(json.refresh_token),
      scope: stringValue(json.scope),
    },
  };
}

export function buildYandexDirectAuthorizationUrl(input: BuildYandexDirectAuthorizationUrlInput): string {
  const base = (input.oauthBaseUrl ?? "https://oauth.yandex.com").replace(/\/+$/, "");
  const url = new URL(`${base}/authorize`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", input.clientId);
  if (input.redirectUri) url.searchParams.set("redirect_uri", input.redirectUri);
  return url.toString();
}

export function readYandexDirectConfigFromEnv(env: Record<string, string | undefined> = process.env): YandexDirectConfig {
  return {
    clientId: env.YANDEX_DIRECT_CLIENT_ID,
    oauthToken: env.YANDEX_DIRECT_OAUTH_TOKEN,
    clientSecret: env.YANDEX_DIRECT_CLIENT_SECRET,
    redirectUri: env.YANDEX_DIRECT_REDIRECT_URI,
    clientLogin: env.YANDEX_DIRECT_CLIENT_LOGIN,
    apiBaseUrl: env.YANDEX_DIRECT_API_BASE_URL,
    oauthBaseUrl: env.YANDEX_DIRECT_OAUTH_BASE_URL,
    acceptLanguage: env.YANDEX_DIRECT_ACCEPT_LANGUAGE,
  };
}

function normalizeCampaign(value: unknown): YandexDirectCampaign {
  if (!isRecord(value)) return { id: String(value) };
  const id = value.Id ?? value.id ?? "";
  return {
    id: typeof id === "number" || typeof id === "string" ? id : String(id),
    name: stringValue(value.Name ?? value.name),
    state: stringValue(value.State ?? value.state),
    status: stringValue(value.Status ?? value.status),
    type: stringValue(value.Type ?? value.type),
  };
}

function normalizeYandexDirectError(value: Record<string, unknown>): YandexDirectApiError {
  return {
    code: typeof value.error_code === "number" || typeof value.error_code === "string" ? value.error_code : undefined,
    message: stringValue(value.error_string ?? value.message),
    detail: stringValue(value.error_detail ?? value.detail),
    requestId: stringValue(value.request_id ?? value.requestId),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
