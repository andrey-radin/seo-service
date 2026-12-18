import { describe, expect, it } from "vitest";
import { buildMirrorVariants, lookupSubdomains, parseCrtShNames } from "./ct-logs";
import type { FetchLike } from "./http";

/** F-T2-15 §17.6: разбор CT-логов и варианты зеркал. */

function jsonResponse(value: unknown, status = 200): Awaited<ReturnType<FetchLike>> {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(value),
    json: async () => value,
  };
}

describe("parseCrtShNames", () => {
  it("оставляет только поддомены apex и убирает wildcard", () => {
    const names = parseCrtShNames(
      [
        { name_value: "www.example.ru\n*.example.ru" },
        { name_value: "api.example.ru, mail.example.ru" },
        { common_name: "example.ru" },
        { name_value: "example.ru.evil.test" },
        { name_value: "cdn.other.ru" },
      ],
      "example.ru",
    );
    expect(names).toEqual(["api.example.ru", "mail.example.ru", "www.example.ru"]);
  });

  it("терпит мусор и чужие форматы", () => {
    expect(parseCrtShNames(null, "example.ru")).toEqual([]);
    expect(parseCrtShNames([{ name_value: 42 }, "строка"], "example.ru")).toEqual([]);
  });

  it("понимает IDN (punycode) и отбрасывает неразбираемые имена", () => {
    const names = parseCrtShNames(
      [{ name_value: "xn--80ak6aa92e.xn--p1ai\nnot a host" }],
      "xn--80ak6aa92e.xn--p1ai",
    );
    expect(names).toEqual([]);
  });
});

describe("lookupSubdomains", () => {
  it("запрашивает crt.sh с apex-маской и отдаёт имена", async () => {
    const requested: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      requested.push(url);
      return jsonResponse([{ name_value: "www.example.ru" }]);
    };

    const result = await lookupSubdomains("example.ru", { fetchImpl });

    expect(result).toEqual({
      ok: true,
      subdomains: ["www.example.ru"],
      truncated: false,
    });
    expect(requested[0]).toContain("crt.sh");
    expect(decodeURIComponent(requested[0]!)).toContain("%.example.ru");
    expect(requested[0]).toContain("output=json");
  });

  it("недоступность источника — честный отказ, а не пустой список", async () => {
    const fetchImpl: FetchLike = async () =>
      jsonResponse({ detail: "bad gateway" }, 502);

    const result = await lookupSubdomains("example.ru", { fetchImpl });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("502");
  });

  it("некорректный домен отсекается до запроса", async () => {
    let called = false;
    const fetchImpl: FetchLike = async () => {
      called = true;
      return jsonResponse([]);
    };
    const result = await lookupSubdomains("не домен", { fetchImpl });
    expect(result.ok).toBe(false);
    expect(called).toBe(false);
  });
});

describe("buildMirrorVariants", () => {
  it("строит четыре варианта и не удваивает www", () => {
    expect(buildMirrorVariants("example.ru")).toEqual([
      "http://example.ru",
      "https://example.ru",
      "http://www.example.ru",
      "https://www.example.ru",
    ]);
    expect(buildMirrorVariants("www.example.ru")).toEqual([
      "http://example.ru",
      "https://example.ru",
      "http://www.example.ru",
      "https://www.example.ru",
    ]);
  });

  it("нормализует IDN в punycode", () => {
    const variants = buildMirrorVariants("пример.рф");
    expect(variants[0]).toBe("http://xn--e1afmkfd.xn--p1ai");
  });
});
