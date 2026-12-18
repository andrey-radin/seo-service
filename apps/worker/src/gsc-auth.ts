import {
  createGoogleAccessTokenProvider,
  type FetchLike,
  type GoogleAccessTokenProvider,
} from "@seo/integrations";
import type { Env } from "@seo/shared";

/**
 * GSC-провайдер токена для воркера: один экземпляр на процесс, кэш в памяти.
 * Без GSC_REFRESH_TOKEN работает как раньше — со статическим GSC_ACCESS_TOKEN.
 */
export type GscTokenProvider = GoogleAccessTokenProvider;

export type GscEnv = Pick<
  Env,
  "GSC_ACCESS_TOKEN" | "GSC_REFRESH_TOKEN" | "GOOGLE_OAUTH_CLIENT_ID" | "GOOGLE_OAUTH_CLIENT_SECRET"
>;

export function createGscTokenProvider(
  env: GscEnv,
  options: { fetchImpl?: FetchLike; now?: () => number } = {},
): GscTokenProvider {
  return createGoogleAccessTokenProvider({
    ...(env.GSC_ACCESS_TOKEN ? { accessToken: env.GSC_ACCESS_TOKEN } : {}),
    ...(env.GSC_REFRESH_TOKEN ? { refreshToken: env.GSC_REFRESH_TOKEN } : {}),
    ...(env.GOOGLE_OAUTH_CLIENT_ID ? { clientId: env.GOOGLE_OAUTH_CLIENT_ID } : {}),
    ...(env.GOOGLE_OAUTH_CLIENT_SECRET ? { clientSecret: env.GOOGLE_OAUTH_CLIENT_SECRET } : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.now ? { now: options.now } : {}),
  });
}
