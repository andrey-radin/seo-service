import { describe, expect, it } from "vitest";
import { aggregateNeuroSources, classifySourceType, type NeuroSourceCheck } from "./sources";

function check(overrides: Partial<NeuroSourceCheck> = {}): NeuroSourceCheck {
  return {
    engine: "yandex",
    promptText: "лучшие seo-агентства",
    checkedAt: new Date("2026-03-31T10:00:00Z"),
    siteCited: false,
    siteSourcePosition: null,
    sources: [],
    ...overrides,
  };
}

function src(url: string, domain: string, position = 1) {
  return { url, domain, position };
}

describe("classifySourceType", () => {
  it("различает площадки по домену, неизвестное — other", () => {
    expect(classifySourceType("habr.com")).toBe("ugc");
    expect(classifySourceType("forum.example.ru")).toBe("forum");
    expect(classifySourceType("ria.ru")).toBe("media");
    expect(classifySourceType("avito.ru")).toBe("marketplace");
    expect(classifySourceType("unknown.example")).toBe("other");
    expect(classifySourceType("")).toBe("other");
  });
});

describe("aggregateNeuroSources (спека neuro-sources-screen)", () => {
  it("нормализует домены (www, регистр, путь) и считает топ", () => {
    const result = aggregateNeuroSources(
      [
        check({
          sources: [
            src("https://www.Habr.com/post/1", "www.Habr.com", 1),
            src("https://vc.ru/x", "vc.ru", 2),
          ],
        }),
        check({
          engine: "perplexity",
          sources: [src("https://habr.com/post/2", "habr.com", 1)],
        }),
      ],
      "seo-center.ru",
    );

    const habr = result.domains.find((d) => d.domain === "habr.com");
    expect(habr?.citations).toBe(2);
    expect(habr?.checks).toBe(2);
    expect(habr?.type).toBe("ugc");
    expect(habr?.engines).toEqual(["perplexity", "yandex"]);
    expect(result.domains[0]?.domain).toBe("habr.com");
  });

  it("ourCitations собирает URL нашего домена и поддомена", () => {
    const result = aggregateNeuroSources(
      [
        check({
          siteCited: true,
          siteSourcePosition: 2,
          sources: [
            src("https://habr.com/a", "habr.com", 1),
            src("https://seo-center.ru/page", "seo-center.ru", 2),
            src("https://blog.seo-center.ru/post", "blog.seo-center.ru", 3),
          ],
        }),
      ],
      "seo-center.ru",
    );

    expect(result.ourCitations).toHaveLength(2);
    expect(result.ourCitations[0]?.position).toBe(2);
    expect(result.ourChecks).toBe(1);
    expect(result.checksTotal).toBe(1);
  });

  it("gapDomains: домены из проверок без нашей цитаты", () => {
    const result = aggregateNeuroSources(
      [
        check({
          siteCited: false,
          sources: [src("https://a.com/1", "a.com"), src("https://b.com/1", "b.com")],
        }),
        check({
          siteCited: false,
          promptText: "другой промпт",
          sources: [src("https://a.com/2", "a.com")],
        }),
        check({
          siteCited: true,
          sources: [src("https://c.com/1", "c.com"), src("https://seo-center.ru", "seo-center.ru")],
        }),
      ],
      "seo-center.ru",
    );

    const a = result.gapDomains.find((d) => d.domain === "a.com");
    expect(a?.gapCitations).toBe(2);
    expect(a?.totalCitations).toBe(2);
    // c.com цитировался только в проверке с нашей цитатой — не gap.
    expect(result.gapDomains.find((d) => d.domain === "c.com")).toBeUndefined();
    expect(result.gapDomains.find((d) => d.domain === "b.com")?.gapCitations).toBe(1);
  });

  it("пустая выборка → честные нули", () => {
    const result = aggregateNeuroSources([], "seo-center.ru");
    expect(result.checksTotal).toBe(0);
    expect(result.domains).toEqual([]);
    expect(result.ourCitations).toEqual([]);
    expect(result.gapDomains).toEqual([]);
  });
});
