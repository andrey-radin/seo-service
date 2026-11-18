import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import {
  authAccounts,
  authSessions,
  authVerifications,
  users,
} from "@seo/db";
import { getDb } from "./db";
import { serverEnv } from "./server-env";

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

export function getAuth(): ReturnType<typeof betterAuth> {
  if (instance) return instance;
  const env = serverEnv();

  if (!env.BETTER_AUTH_SECRET) {
    throw new AuthConfigError(
      "BETTER_AUTH_SECRET не задан: сгенерируйте 32+ байта base64 и добавьте в .env",
    );
  }

  const auth = betterAuth({
    appName: "SEO-центр «Текарт»",
    baseURL: env.APP_URL,
    secret: env.BETTER_AUTH_SECRET,
    database: drizzleAdapter(getDb(), {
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
    session: {
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
    },
    trustedOrigins: [env.APP_URL],
    advanced: {
      useSecureCookies: env.NODE_ENV === "production",
      cookiePrefix: env.NODE_ENV === "production" ? "__Host-seo" : "seo",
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

