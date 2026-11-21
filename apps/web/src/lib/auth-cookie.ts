/**
 * Cookie-конфиг better-auth, общий для `lib/auth.ts` и `proxy.ts`.
 *
 * Признак «безопасного» развёртывания — **протокол APP_URL**, а не NODE_ENV.
 * Стенд по ТЗ работает в локальной сети по HTTP (`http://192.168.x.x:3000`),
 * а браузеры отбрасывают куки с флагом `Secure` и префиксом `__Host-` на
 * незащищённом origin — вход был бы невозможен в `next start`.
 * На HTTPS включаются оба механизма (префикс `__Host-` требует Secure).
 */

export interface AuthCookieConfig {
  prefix: string;
  secure: boolean;
}

export function authCookieConfig(appUrl: string | undefined): AuthCookieConfig {
  const secure = (appUrl ?? "").startsWith("https://");
  return { prefix: secure ? "__Host-seo" : "seo", secure };
}

/** Префикс куки (для `getSessionCookie` в proxy). */
export function authCookiePrefix(appUrl: string | undefined): string {
  return authCookieConfig(appUrl).prefix;
}
