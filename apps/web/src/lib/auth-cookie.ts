/**
 * Имя cookie-префикса better-auth, общее для серверного конфига (lib/auth.ts)
 * и proxy.ts. В production — `__Host-` (требует Secure + Path=/, §4).
 */
export function authCookiePrefix(nodeEnv: string | undefined): string {
  return nodeEnv === "production" ? "__Host-seo" : "seo";
}
