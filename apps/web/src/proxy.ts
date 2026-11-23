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
  // Guest-share: публичная страница и проверка по токену (пароль — POST).
  "/share",
  "/api/shares/token",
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

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (isPublic(pathname)) return NextResponse.next();

  const sessionCookie = getSessionCookie(request, {
    cookiePrefix: authCookiePrefix(process.env.APP_URL),
  });
  if (!sessionCookie) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("from", pathname);
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
