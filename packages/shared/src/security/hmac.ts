import { createHmac } from "node:crypto";

/**
 * HMAC-SHA256 подпись значения «credential:<value>» для версионирования/инвалидации
 * секретов (отзыв доступа при ротации). Часть credentialVersion.
 */

export function credentialVersion(secret: string, credential: string): string {
  return createHmac("sha256", secret)
    .update(`credential:${credential}`)
    .digest("base64url");
}
