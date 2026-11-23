import { describe, expect, it } from "vitest";
import { parsePagination } from "./api-query";

/** §26 (F6): пагинация REST v1 с жёстким потолком. */

describe("parsePagination", () => {
  it("по умолчанию limit=20, offset=0", () => {
    expect(parsePagination(new URL("https://example.test/api/v1/projects"))).toEqual({
      limit: 20,
      offset: 0,
    });
  });

  it("принимает query-параметры", () => {
    const url = new URL("https://example.test/api/v1/projects?limit=100&offset=40");
    expect(parsePagination(url)).toEqual({ limit: 100, offset: 40 });
  });

  it("отклоняет limit вне 1..100 и отрицательный offset", () => {
    for (const query of ["limit=0", "limit=101", "limit=abc", "offset=-1"]) {
      const url = new URL(`https://example.test/api/v1/projects?${query}`);
      expect(parsePagination(url)).toBeNull();
    }
  });
});
