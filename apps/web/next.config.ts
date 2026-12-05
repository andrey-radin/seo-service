import type { NextConfig } from "next";
import { resolve } from "node:path";
import { loadRuntimeDotEnv } from "@seo/shared";

// Next грузит .env только из каталога приложения; в монорепо он лежит в корне.
// Runtime-loader исключает migration/admin URL из общего root .env.
const rootEnv = resolve(process.cwd(), "../../.env");
loadRuntimeDotEnv([rootEnv]);

/**
 * Next.js-оболочка (§23): web не выполняет тяжёлых задач, только UI + API.
 * Workspace-пакеты собираются из TS-исходников (монорепо без шага сборки).
 */

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  // HSTS только на HTTPS-развёртывании: на http:// в локальной сети заголовок
  // бесполезен, а preload-эффект на http-origin может навредить.
  ...(process.env.APP_URL?.startsWith("https")
    ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]
    : []),
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ["@seo/shared", "@seo/db", "@seo/core", "@seo/tools"],
  serverExternalPackages: ["pg", "better-auth", "drizzle-orm"],
  typedRoutes: true,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
