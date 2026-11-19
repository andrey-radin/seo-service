import type { NextConfig } from "next";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

// Next грузит .env только из каталога приложения; в монорепо он лежит в корне.
const rootEnv = resolve(process.cwd(), "../../.env");
if (existsSync(rootEnv) && !process.env.DATABASE_URL) {
  process.loadEnvFile(rootEnv);
}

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
