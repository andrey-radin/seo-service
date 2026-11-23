import { describe, expect, it } from "vitest";
import { parseBearerToken } from "./api-token";

/** §26 (F6): секрет принимаем только из Authorization: Bearer. */

describe("parseBearerToken", () => {
  it("достаёт токен из Bearer-заголовка", () => {
    expect(parseBearerToken("Bearer seo_abcdef12_secret")).toBe("seo_abcdef12_secret");
    expect(parseBearerToken("bearer seo_abcdef12_secret")).toBe("seo_abcdef12_secret");
    expect(parseBearerToken("  Bearer   seo_abcdef12_secret  ")).toBe(
      "seo_abcdef12_secret",
    );
  });

  it("не принимает другие схемы и пустой заголовок", () => {
    expect(parseBearerToken(null)).toBeNull();
    expect(parseBearerToken("")).toBeNull();
    expect(parseBearerToken("Basic dXNlcjpwYXNz")).toBeNull();
    expect(parseBearerToken("Bearer")).toBeNull();
    expect(parseBearerToken("Bearer ")).toBeNull();
  });

  it("не разбирает токен с лишними словами (неоднозначный заголовок)", () => {
    expect(parseBearerToken("Bearer token extra")).toBeNull();
  });
});
