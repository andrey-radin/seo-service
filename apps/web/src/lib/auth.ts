import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import {
  authAccounts,
  authSessions,
  authVerifications,
  users,
} from "@seo/db";
import { getDatabase } from "./db";
import { serverEnv } from "./server-env";
import { authCookieConfig } from "./auth-cookie";

/**
 * better-auth (§4, §8): credentials, закрытая регистрация, роли user/admin.
 * Пароли хеширует better-auth (scrypt); plaintext не хранится.
 */

export class AuthConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthConfigError";
  }
}

let instance: ReturnType<typeof betterAuth> | null = null;

/**
 * trustedOrigins: APP_URL + localhost/127.0.0.1-эквивалент + явный список
 * AUTH_TRUSTED_ORIGINS (LAN-адрес вроде http://192.168.1.193:3000, домен).
 */
function resolveTrustedOrigins(appUrl: string, extra: string | undefined): string[] {
  const origins = new Set<string>([appUrl.replace(/\/+$/, "")]);
  try {
    const parsed = new URL(appUrl);
    if (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") {
      for (const host of ["localhost", "127.0.0.1"]) {
        origins.add(`${parsed.protocol}//${host}${parsed.port ? `:${parsed.port}` : ""}`);
      }
    }
  } catch {
    // APP_URL уже провалидирован zod; сюда попадаем только при ручном вызове.
  }
  for (const item of (extra ?? "").split(",")) {
    const origin = item.trim().replace(/\/+$/, "");
    if (origin) origins.add(origin);
  }
  return [...origins];
}

export function getAuth(): ReturnType<typeof betterAuth> {
  if (instance) return instance;
  const env = serverEnv();

  if (!env.BETTER_AUTH_SECRET) {
    throw new AuthConfigError(
      "BETTER_AUTH_SECRET не задан: сгенерируйте 32+ байта base64 и добавьте в .env",
    );
  }

  const cookies = authCookieConfig(env.APP_URL);
  const auth = betterAuth({
    appName: "SEO-центр «SEO-center»",
    baseURL: env.APP_URL,
    secret: env.BETTER_AUTH_SECRET,
    database: drizzleAdapter(getDatabase().identityDb, {
      provider: "pg",
      schema: {
        user: users,
        session: authSessions,
        account: authAccounts,
        verification: authVerifications,
      },
    }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 12,
      autoSignIn: false,
    },
    /**
     * §8: rate limiting на credential-эндпоинты. Дефолт better-auth —
     * 3 запроса / 10 с на sign-in/sign-up; для self-hosted single-instance
     * ставим жёстче: 5 попыток за 5 минут, дальше 429 до конца окна
     * (rolling window ≈ блокировка на 5 минут). Хранилище — память процесса:
     * web — единственный экземпляр auth, рестарт сбрасывает счётчики.
     */
    rateLimit: {
      enabled: true,
      window: 60,
      max: 120,
      customRules: {
        "/sign-in/*": { window: 300, max: 5 },
        "/sign-up/*": { window: 300, max: 5 },
        "/forget-password*": { window: 300, max: 5 },
        "/request-password-reset": { window: 300, max: 5 },
        "/reset-password*": { window: 300, max: 5 },
        "/change-password*": { window: 300, max: 5 },
        "/change-email*": { window: 300, max: 5 },
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
    },
    trustedOrigins: resolveTrustedOrigins(env.APP_URL, env.AUTH_TRUSTED_ORIGINS),
    advanced: {
      // Secure/__Host- только на HTTPS: по HTTP в локальной сети браузер
      // такие куки не сохранит и вход сломается (см. lib/auth-cookie.ts).
      useSecureCookies: cookies.secure,
      cookiePrefix: cookies.prefix,
      /**
       * better-auth 1.7 проверяет Drizzle-схему при старте и ругается на
       * `user.workspaceId` (NOT NULL, который сам auth не пишет). У нас это
       * намеренно: пользователей создаёт bootstrapAdmin вместе с workspace,
       * а sign-up закрыт в /api/auth/[...all] (§25). Проверку отключаем,
       * чтобы не ослаблять схему мультитенантности.
       */
      database: { validateSchema: false },
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
      },
    },
  });

  // betterAuth выводит более узкий generic, чем ReturnType — сужаем явно.
  instance = auth as unknown as ReturnType<typeof betterAuth>;
  return instance;
}

