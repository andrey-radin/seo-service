import { parseEnv, type Env } from "@seo/shared";

/**
 * Серверное окружение web. Импортируется только из server-модулей:
 * клиентские компоненты не должны тянуть @seo/shared (node-only код).
 */

let cached: Env | null = null;

export function serverEnv(): Env {
  if (!cached) cached = parseEnv(process.env);
  return cached;
}
