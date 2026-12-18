import { NextResponse, type NextRequest } from "next/server";
import { getSessionCookie } from "better-auth/cookies";
import { authCookiePrefix } from "./lib/auth-cookie";

/**
 * Защита маршрутов (§4). Публичные пути не требуют сессии; остальные
 * перенаправляются на /login. Регистрация дополнительно закрыта в API-роутах.
 */

const PUBLIC_PATHS = new Set([
  "/login",
  "/setup",
  "/api/setup",
  "/api/auth",
  // REST v1 аутентифицируется Bearer-ключом внутри route-handler'ов, а не
  // cookie-сессией; прокси не должен уводить такие запросы на /login.
  "/api/v1",
  // MCP-аутентификация — Bearer api-ключ внутри route-handler'а; cookie-сессии
  // у MCP-клиентов нет, прокси не должен уводить их на /login.
  "/api/mcp",
  // Публичные share-ссылки на готовые отчёты: доступ по токену, не по сессии.
  "/api/share",
  "/api/healthz",
  "/api/readyz",
  "/_next",
  "/favicon.ico",
]);

function isPublic(pathname: string): boolean {
  for (const prefix of PUBLIC_PATHS) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) return true;
  }
  return false;
}

/**
 * CSP с nonce (гайд Next.js content-security-policy): nonce генерируется
 * на каждый документ-запрос, Next.js сам подставляет его в framework-скрипты
 * по CSP-заголовку запроса. Страницы обязаны быть dynamic — статические
 * страницы получают force-dynamic в page.tsx.
 */
function contentSecurityPolicy(nonce: string): string {
  const isDev = process.env.NODE_ENV === "development";
  const isHttps = (process.env.APP_URL ?? "").startsWith("https");
  return [
    "default-src 'self'",
    // 'strict-dynamic' отключает host-allowlist для скриптов, загруженных
    // доверенными скриптами; 'unsafe-eval' нужен только dev (React debug).
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    // style-атрибуты (React style={{}}, recharts) nonce не покрывает —
    // 'unsafe-inline' для style безопасен практически всегда.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(isHttps ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}

function nextWith(request: NextRequest, isDocument: boolean): NextResponse {
  const requestHeaders = new Headers(request.headers);
  // Сквозной request-id для structured-логов route handler'ов.
  requestHeaders.set("x-request-id", crypto.randomUUID());

  if (!isDocument) {
    return NextResponse.next({ request: { headers: requestHeaders } });
  }

  const nonce = btoa(crypto.randomUUID());
  const csp = contentSecurityPolicy(nonce);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  // CSP только для HTML-навигации: API и prefetch-заголовки не несут
  // исполняемого контента, nonce им не нужен.
  const isDocument = (request.headers.get("accept") ?? "").includes("text/html");

  if (isPublic(pathname)) {
    // Публичные страницы (/login, /setup) тоже dynamic — nonce доезжает.
    return nextWith(request, isDocument);
  }

  const sessionCookie = getSessionCookie(request, {
    cookiePrefix: authCookiePrefix(process.env.APP_URL),
  });
  if (!sessionCookie) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("from", pathname);
    return NextResponse.redirect(url);
  }

  return nextWith(request, isDocument);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
