import { createHmac } from "node:crypto";

/**
 * HMAC-SHA256 подпись значения «credential:<value>» для версионирования/инвалидации
 * секретов (отзыв доступа при ротации). Порт донорского lib/security.ts
 * (seo-center, SHA 459da797..), часть credentialVersion. См. THIRD_PARTY_NOTICES.md.
 */

export function credentialVersion(secret: string, credential: string): string {
  return createHmac("sha256", secret)
    .update(`credential:${credential}`)
    .digest("base64url");
}
