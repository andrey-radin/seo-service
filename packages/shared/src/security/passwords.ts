import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

/**
 * Автономное хэширование паролей (scrypt) и константное сравнение.
 * Порт донорского lib/security.ts (seo-center, SHA 459da797..), части
 * hashPassword/verifyPassword/constantTimeEqual. См. THIRD_PARTY_NOTICES.md.
 *
 * Используется как фолбэк/утилита; основной путь аутентификации — better-auth.
 * Не логировать пароли и хэши.
 */

const PASSWORD_PREFIX = "scrypt";
const PASSWORD_KEY_LENGTH = 64;

export function constantTimeEqual(value: string, expected: string): boolean {
  const actualBuffer = Buffer.from(value);
  const expectedBuffer = Buffer.from(expected);
  if (actualBuffer.length !== expectedBuffer.length) return false;
  return timingSafeEqual(actualBuffer, expectedBuffer);
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, PASSWORD_KEY_LENGTH);
  return `${PASSWORD_PREFIX}$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

/**
 * Проверка пароля. Поддерживает формат `scrypt$salt$hash` (наш) и fallback на
 * константное сравнение для legacy-значений. При любом сбое — false (fail-closed).
 */
export function verifyPassword(password: string, stored: string): boolean {
  if (stored.startsWith(`${PASSWORD_PREFIX}$`)) {
    const parts = stored.split("$");
    const saltText = parts[1];
    const hashText = parts[2];
    if (!saltText || !hashText) return false;
    try {
      const expected = Buffer.from(hashText, "base64url");
      const actual = scryptSync(password, Buffer.from(saltText, "base64url"), expected.length);
      return expected.length === actual.length && timingSafeEqual(expected, actual);
    } catch {
      return false;
    }
  }
  return constantTimeEqual(password, stored);
}
