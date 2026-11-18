/**
 * Доступ и нормализация имён. Порт донорского lib/security.ts (seo-center,
 * SHA 459da797..), части hasGlobalAccess/sanitizeOwnerName. См. THIRD_PARTY_NOTICES.md.
 *
 * Роли монорепо: admin/user (см. packages/db schema users.role). Роль "it"
 * донора в монорепо не используется; hasGlobalAccess принимает admin как глобальный.
 */

export type AuthRole = "admin" | "user" | "it";

export interface AuthInfo {
  role: AuthRole;
  uid: string;
  sessionVersion?: string;
}

/** Global access: отсутствие учётки или admin/it. user — нет. */
export function hasGlobalAccess(auth: AuthInfo | null | undefined): boolean {
  return !auth || auth.role === "admin" || auth.role === "it";
}

/** Нормализация имени владельца/директории: lowercase, пробелы→_, только буквы/цифры/._-, ≤40. */
export function sanitizeOwnerName(raw: string): string {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "_")
    .replace(/[^\p{L}\p{N}_.\-]+/gu, "")
    .slice(0, 40);
}
