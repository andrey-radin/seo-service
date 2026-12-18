import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword, constantTimeEqual } from "./passwords";
import { credentialVersion } from "./hmac";
import { safePath } from "./path";
import { sanitizeOwnerName } from "./access";

describe("passwords", () => {
  it("hash/verify round-trip", () => {
    const hash = hashPassword("correct horse battery staple");
    expect(hash.startsWith("scrypt$")).toBe(true);
    expect(verifyPassword("correct horse battery staple", hash)).toBe(true);
    expect(verifyPassword("wrong", hash)).toBe(false);
  });

  it("legacy plaintext fallback (constant time)", () => {
    expect(verifyPassword("token123", "token123")).toBe(true);
    expect(verifyPassword("token123", "token124")).toBe(false);
  });

  it("повреждённый формат → false, не throw", () => {
    expect(verifyPassword("x", "scrypt$only_salt")).toBe(false);
    expect(verifyPassword("x", "not-a-hash$")).toBe(false);
  });

  it("constantTimeEqual", () => {
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abd")).toBe(false);
    expect(constantTimeEqual("a", "aa")).toBe(false);
  });
});

describe("credentialVersion", () => {
  it("детерминированный HMAC и чувствительность к соли", () => {
    expect(credentialVersion("secret", "cred")).toBe(credentialVersion("secret", "cred"));
    expect(credentialVersion("secret", "cred")).not.toBe(credentialVersion("other", "cred"));
  });
});

describe("safePath", () => {
  it("обычный путь внутри root допустим", async () => {
    const root = process.cwd();
    const p = safePath(root, "package.json");
    expect(p).not.toBeNull();
  });

  it("../-эскапейд запрещён", () => {
    const root = process.cwd();
    expect(safePath(root, "../etc/passwd")).toBeNull();
  });

  it("несуществующий путь → null (realpath падает)", () => {
    const root = process.cwd();
    expect(safePath(root, "./no-such-file-xyz")).toBeNull();
  });
});

describe("sanitizeOwnerName", () => {
  it("lowercase, пробелы→underscore, ограничение длины", () => {
    expect(sanitizeOwnerName("  Иванов Иван  ")).toBe("иванов_иван");
    expect(sanitizeOwnerName("A!@#B").length).toBeLessThanOrEqual(40);
  });
});
