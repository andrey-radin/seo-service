/**
 * Google OAuth: обмен refresh_token на короткий access_token для GSC.
 *
 * Чистый транспорт + провайдер с кэшем в памяти. Секреты не логируются и не
 * попадают в текст ошибок: возвращаются только код/описание ошибки Google.
 */

import { defaultFetch, type FetchLike } from "./http";

export const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
export const GSC_OAUTH_SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";

export interface GoogleRefreshTokenInput {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  fetchImpl?: FetchLike;
  endpoint?: string;
  timeoutMs?: number;
}

export type GoogleRefreshTokenOutcome =
  | { ok: true; accessToken: string; refreshToken?: string; expiresIn: number }
  | { ok: false; error: string; invalidGrant: boolean };

interface TokenJson {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
  error?: unknown;
  error_description?: unknown;
}

function tokenError(json: TokenJson, status: number): string {
  const error = typeof json.error === "string" && json.error ? json.error : `HTTP ${status}`;
  const description = typeof json.error_description === "string" && json.error_description
    ? ` ${json.error_description}`
    : "";
  return `Google OAuth refresh: ${error}${description}`.slice(0, 300);
}

/** Обмен refresh_token на access_token (grant_type=refresh_token). */
export async function exchangeGoogleRefreshToken(
  input: GoogleRefreshTokenInput,
): Promise<GoogleRefreshTokenOutcome> {
  if (!input.clientId || !input.clientSecret || !input.refreshToken) {
    return {
      ok: false,
      error: "Google OAuth refresh: нужны GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET и GSC_REFRESH_TOKEN",
      invalidGrant: false,
    };
  }
  const timeoutMs = input.timeoutMs ?? 15_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const doFetch = input.fetchImpl ?? defaultFetch();
    const response = await doFetch(input.endpoint ?? GOOGLE_TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: input.clientId,
        client_secret: input.clientSecret,
        refresh_token: input.refreshToken,
        grant_type: "refresh_token",
      }).toString(),
      signal: controller.signal,
    });
    let json: TokenJson = {};
    try {
      json = (await response.json()) as TokenJson;
    } catch {
      json = {};
    }
    if (!response.ok || typeof json.access_token !== "string" || !json.access_token) {
      return {
        ok: false,
        error: tokenError(json, response.status),
        invalidGrant: json.error === "invalid_grant",
      };
    }
    const expiresIn = typeof json.expires_in === "number" && Number.isFinite(json.expires_in) && json.expires_in > 0
      ? json.expires_in
      : 3600;
    return {
      ok: true,
      accessToken: json.access_token,
      ...(typeof json.refresh_token === "string" && json.refresh_token ? { refreshToken: json.refresh_token } : {}),
      expiresIn,
    };
  } catch (error) {
    const aborted = (error as { name?: string })?.name === "AbortError";
    return {
      ok: false,
      error: aborted
        ? `Google OAuth refresh: превышен таймаут ${Math.round(timeoutMs / 1000)} с`
        : error instanceof Error
          ? `Google OAuth refresh: сетевая ошибка ${error.message}`.slice(0, 300)
          : "Google OAuth refresh: сетевая ошибка",
      invalidGrant: false,
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface GoogleAccessTokenProviderOptions {
  accessToken?: string;
  refreshToken?: string;
  clientId?: string;
  clientSecret?: string;
  fetchImpl?: FetchLike;
  endpoint?: string;
  now?: () => number;
  refreshSkewMs?: number;
  timeoutMs?: number;
}

export type GoogleTokenResult =
  | { ok: true; token: string; refreshed: boolean }
  | { ok: false; error: string };

export type GoogleTokenRunOutcome<T> =
  | { ok: true; result: T }
  | { ok: false; error: string };

export interface GoogleAccessTokenProvider {
  /** Есть статический токен или полный набор для refresh. */
  readonly configured: boolean;
  /** Настроены refresh_token + client id/secret. */
  readonly canRefresh: boolean;
  getToken(): Promise<GoogleTokenResult>;
  invalidate(token?: string): void;
  /** Получить токен, выполнить вызов и один раз повторить его при HTTP 401. */
  run<T>(
    call: (token: string) => Promise<T>,
    isUnauthorized: (result: T) => boolean,
  ): Promise<GoogleTokenRunOutcome<T>>;
}

function cleaned(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/** Похоже ли сообщение об ошибке на отказ авторизации Google (HTTP 401). */
export function isGoogleHttpUnauthorized(error: string | null | undefined): boolean {
  return typeof error === "string" && /\bHTTP 401\b/.test(error);
}

interface CachedToken {
  token: string;
  expiresAt: number;
  fromRefresh: boolean;
}

export function createGoogleAccessTokenProvider(
  options: GoogleAccessTokenProviderOptions,
): GoogleAccessTokenProvider {
  const staticAccess = cleaned(options.accessToken);
  let refreshToken = cleaned(options.refreshToken);
  const clientId = cleaned(options.clientId);
  const clientSecret = cleaned(options.clientSecret);
  const fetchImpl = options.fetchImpl;
  const endpoint = options.endpoint;
  const timeoutMs = options.timeoutMs;
  const now = options.now ?? Date.now;
  const skewMs = options.refreshSkewMs ?? 60_000;
  const canRefresh = Boolean(refreshToken && clientId && clientSecret);
  const configured = staticAccess !== null || canRefresh;

  let staticInvalidated = false;
  let cached: CachedToken | null = staticAccess
    ? { token: staticAccess, expiresAt: Number.POSITIVE_INFINITY, fromRefresh: false }
    : null;
  let inflight: Promise<GoogleTokenResult> | null = null;

  const refresh = (): Promise<GoogleTokenResult> => {
    if (inflight) return inflight;
    if (!canRefresh || !refreshToken || !clientId || !clientSecret) {
      return Promise.resolve({
        ok: false,
        error: "Google OAuth refresh не настроен: нужны GSC_REFRESH_TOKEN, GOOGLE_OAUTH_CLIENT_ID и GOOGLE_OAUTH_CLIENT_SECRET",
      });
    }
    inflight = (async (): Promise<GoogleTokenResult> => {
      const outcome = await exchangeGoogleRefreshToken({
        clientId,
        clientSecret,
        refreshToken,
        ...(fetchImpl ? { fetchImpl } : {}),
        ...(endpoint ? { endpoint } : {}),
        ...(timeoutMs ? { timeoutMs } : {}),
      });
      if (!outcome.ok) return { ok: false, error: outcome.error };
      if (outcome.refreshToken) refreshToken = outcome.refreshToken;
      cached = {
        token: outcome.accessToken,
        expiresAt: now() + outcome.expiresIn * 1000,
        fromRefresh: true,
      };
      return { ok: true, token: outcome.accessToken, refreshed: true };
    })().finally(() => {
      inflight = null;
    });
    return inflight;
  };

  const getToken = async (): Promise<GoogleTokenResult> => {
    const current = cached;
    if (current && current.expiresAt - skewMs > now()) {
      return { ok: true, token: current.token, refreshed: false };
    }
    if (canRefresh) {
      const refreshed = await refresh();
      if (refreshed.ok) return refreshed;
      // Токен ещё не истёк по часам — даём ему шанс, ошибку приложим при 401.
      if (current && now() < current.expiresAt) {
        return { ok: true, token: current.token, refreshed: false };
      }
      return refreshed;
    }
    if (staticAccess && !staticInvalidated) {
      return { ok: true, token: staticAccess, refreshed: false };
    }
    return {
      ok: false,
      error: "Нет действующего токена GSC: задайте GSC_REFRESH_TOKEN и GOOGLE_OAUTH_CLIENT_ID/SECRET или обновите GSC_ACCESS_TOKEN",
    };
  };

  return {
    configured,
    canRefresh,
    getToken,
    invalidate(token?: string): void {
      if (token && cached && cached.token !== token) return;
      if (!token && !cached && !staticInvalidated) return;
      if (staticAccess && (!token || token === staticAccess) && !canRefresh) {
        staticInvalidated = true;
      }
      cached = null;
    },
    async run<T>(
      call: (token: string) => Promise<T>,
      isUnauthorized: (result: T) => boolean,
    ): Promise<GoogleTokenRunOutcome<T>> {
      const first = await getToken();
      if (!first.ok) return { ok: false, error: first.error };
      const initial = await call(first.token);
      if (!isUnauthorized(initial) || !canRefresh) return { ok: true, result: initial };

      const tokenUsed = first.token;
      if (cached && cached.token === tokenUsed) cached = null;
      const second = await getToken();
      if (!second.ok) return { ok: false, error: second.error };
      if (second.token === tokenUsed) return { ok: true, result: initial };
      return { ok: true, result: await call(second.token) };
    },
  };
}
