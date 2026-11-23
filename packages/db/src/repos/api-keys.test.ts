import { describe, expect, it } from "vitest";
import {
  API_KEY_SCOPES,
  apiKeyHasScope,
  generateApiKey,
  hashApiKey,
  isApiKeyToken,
  normalizeApiKeyScopes,
} from "./api-keys";

/**
 * §26 (F6): ключи API. Чистые функции проверяем без БД: формат секрета,
 * sha256, нормализацию scopes. Секрет в тестах — сгенерированный, не реальный.
 */

describe("generateApiKey", () => {
  it("даёт узнаваемый prefix и секрет формата seo_<id>_<secret>", () => {
    const generated = generateApiKey();
    expect(generated.token).toMatch(/^seo_[0-9a-f]{8}_[A-Za-z0-9_-]{32}$/);
    expect(generated.prefix).toMatch(/^seo_[0-9a-f]{8}$/);
    expect(generated.token.startsWith(`${generated.prefix}_`)).toBe(true);
    expect(isApiKeyToken(generated.token)).toBe(true);
  });

  it("хранит только sha256, а не сам секрет", () => {
    const generated = generateApiKey();
    expect(generated.hashed).toMatch(/^[0-9a-f]{64}$/);
    expect(generated.hashed).toBe(hashApiKey(generated.token));
    expect(generated.hashed).not.toContain(generated.token);
  });

  it("два вызова дают разные ключи", () => {
    const first = generateApiKey();
    const second = generateApiKey();
    expect(first.token).not.toBe(second.token);
    expect(first.hashed).not.toBe(second.hashed);
  });
});

describe("isApiKeyToken", () => {
  it("отклоняет мусор и почти-ключи", () => {
    for (const token of [
      "",
      "seo_",
      "seo_abcdefgh_" + "a".repeat(32),
      "seo_abcdef12_short",
      "Bearer seo_abcdef12_" + "a".repeat(32),
      "seo_abcdef12_" + "a".repeat(31),
    ]) {
      expect(isApiKeyToken(token)).toBe(false);
    }
  });
});

describe("normalizeApiKeyScopes", () => {
  it("по умолчанию выдаёт read (единственный известный scope)", () => {
    expect(normalizeApiKeyScopes(undefined)).toEqual(["read"]);
    expect(normalizeApiKeyScopes(null)).toEqual(["read"]);
  });

  it("отбрасывает неизвестные scopes и дубли", () => {
    expect(normalizeApiKeyScopes(["read", "write", "read", "admin"])).toEqual(["read"]);
  });

  it("пустой явный список не разворачивается в read", () => {
    expect(normalizeApiKeyScopes([])).toEqual([]);
  });

  it("список известных scopes стабилен", () => {
    expect(API_KEY_SCOPES).toEqual(["read"]);
    expect(apiKeyHasScope(["read"], "read")).toBe(true);
    expect(apiKeyHasScope([], "read")).toBe(false);
  });
});
