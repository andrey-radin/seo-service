import { describe, expect, it } from "vitest";
import { generateShareToken, hashShareToken, isShareToken } from "./share-links";

describe("share-links token helpers", () => {
  it("генерирует узнаваемый токен и хранит только sha256", () => {
    const { token, tokenHash } = generateShareToken();
    expect(isShareToken(token)).toBe(true);
    expect(token).toMatch(/^shr_[A-Za-z0-9_-]{43}$/);
    expect(tokenHash).toBe(hashShareToken(token));
    expect(tokenHash).toHaveLength(64);
    expect(tokenHash).not.toContain(token);
  });

  it("отклоняет чужие форматы токена", () => {
    expect(isShareToken("shr_short")).toBe(false);
    expect(isShareToken("seo_12345678_abcdefghijklmnopqrstuvwxyzABCDEF")).toBe(false);
    expect(isShareToken("")).toBe(false);
  });

  it("два токена различаются", () => {
    expect(generateShareToken().token).not.toBe(generateShareToken().token);
  });
});
