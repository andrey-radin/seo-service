import { describe, expect, it } from "vitest";
import {
  createCloudSerpProvider,
  createFixtureSerpProvider,
  parseGoogleSerpHtml,
  parseSerpFixtures,
  parseYandexSerp,
  selectSerpProvider,
  serpFixtureKey,
  type SerpFixtureMap,
} from "./serp";
import type { FetchLike, FetchResponse } from "@seo/integrations";

/** SERP-парсеры и провайдеры: без сети, на фикстурах. */

function jsonResponse(body: unknown, status = 200): FetchResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(body);
    },
    async json() {
      return body;
    },
  };
}

const yandexPayload = {
  documents: [
    {
      url: "https://example.com/a",
      title: "Первый результат",
      passages: ["Сниппет", "из двух частей"],
      highlights: ["пример"],
    },
    { url: "https://www.example.com/b", title: "Второй результат", snippet: "Короткий сниппет" },
    { url: "ftp://example.com/file", title: "Не http" },
  ],
  features: { ads: 2, maps: true, video: 1, quickAnswer: true, other: ["Колдунщик"] },
};

describe("parseYandexSerp", () => {
  it("отделяет organic от serp_features и считает позиции 1-based", () => {
    const parsed = parseYandexSerp(yandexPayload);
    expect(parsed).not.toBeNull();
    if (!parsed) throw new Error("unreachable");

    expect(parsed.organic).toHaveLength(2);
    expect(parsed.organic.map((row) => row.position)).toEqual([1, 2]);
    expect(parsed.organic[0]).toMatchObject({
      url: "https://example.com/a",
      host: "example.com",
      domain: "example.com",
      title: "Первый результат",
      snippet: "Сниппет … из двух частей",
    });
    expect(parsed.organic[0]?.highlights).toEqual(["пример"]);

    expect(parsed.features).toMatchObject({
      ads: 2,
      maps: true,
      video: 1,
      quickAnswer: true,
      other: ["Колдунщик"],
    });
    // Реклама не попала в organic.
    expect(parsed.organic.some((row) => row.url.includes("ftp://"))).toBe(false);
  });

  it("возвращает null, если ответ не похож на выдачу", () => {
    expect(parseYandexSerp({ unexpected: true })).toBeNull();
    expect(parseYandexSerp(null)).toBeNull();
  });
});

describe("parseGoogleSerpHtml", () => {
  it("отделяет рекламу (/aclk) от organic и разворачивает /url?q=", () => {
    const html = `
      <div class="g"><a href="/aclk?sa=L&adurl=https://ads.example.com/">Реклама</a></div>
      <div class="g">
        <a href="/url?q=https://example.org/page&amp;sa=U"><h3>Заголовок</h3></a>
        <div>Описание результата</div>
      </div>
      <div class="g">
        <a href="https://example.net/other"><h3>Второй</h3></a>
      </div>
      <span>AI Overview</span>
    `;
    const parsed = parseGoogleSerpHtml(html);

    expect(parsed.organic).toHaveLength(2);
    expect(parsed.organic[0]).toMatchObject({
      position: 1,
      url: "https://example.org/page",
      host: "example.org",
      title: "Заголовок",
      snippet: "Описание результата",
    });
    expect(parsed.features.ads).toBe(1);
    expect(parsed.features.aiOverview).toBe(true);
  });
});

describe("createCloudSerpProvider", () => {
  it("без ключа — source_unavailable (без имитации выдачи)", async () => {
    const provider = createCloudSerpProvider();
    const outcome = await provider.fetch({
      engine: "yandex",
      query: "seo",
      region: "213",
      device: "desktop",
      depth: 10,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("unreachable");
    expect(outcome.reason).toBe("source_unavailable");
  });

  it("с ключом разбирает ответ Search API v2", async () => {
    const fetchImpl: FetchLike = async () => jsonResponse(yandexPayload);
    const provider = createCloudSerpProvider({
      apiKey: "k",
      folderId: "f",
      fetchImpl,
      endpoint: "https://search.test/v2/web/search",
    });
    const outcome = await provider.fetch({
      engine: "yandex",
      query: "seo",
      region: "213",
      device: "desktop",
      depth: 10,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error("unreachable");
    expect(outcome.method).toBe("cloud");
    expect(outcome.organic).toHaveLength(2);
    expect(outcome.features.ads).toBe(2);
  });

  it("429 — rate_limited", async () => {
    const fetchImpl: FetchLike = async () => jsonResponse({}, 429);
    const provider = createCloudSerpProvider({
      apiKey: "k",
      folderId: "f",
      fetchImpl,
      endpoint: "https://search.test/v2/web/search",
    });
    const outcome = await provider.fetch({
      engine: "yandex",
      query: "seo",
      region: "213",
      device: "desktop",
      depth: 10,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("unreachable");
    expect(outcome.reason).toBe("rate_limited");
  });

  it("Google в cloud — честный отказ", async () => {
    const provider = createCloudSerpProvider({ apiKey: "k", folderId: "f" });
    const outcome = await provider.fetch({
      engine: "google",
      query: "seo",
      region: "213",
      device: "desktop",
      depth: 10,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("unreachable");
    expect(outcome.reason).toBe("source_unavailable");
  });
});

describe("createFixtureSerpProvider", () => {
  const fixtures: SerpFixtureMap = {
    "yandex|213|desktop|seo аудит": {
      organic: [
        { url: "https://example.com/", title: "Наш сайт" },
        { url: "https://competitor.test/", title: "Конкурент" },
      ],
      features: { ads: 1 },
    },
    "yandex|позиция": {
      failure: { reason: "source_unavailable", error: "квота" },
    },
    "*": {
      organic: [{ url: "https://fallback.test/", title: "Fallback" }],
    },
  };

  it("находит фикстуру по точному ключу и помечает provider как fixture:*", async () => {
    const provider = createFixtureSerpProvider(fixtures);
    const outcome = await provider.fetch({
      engine: "yandex",
      query: "seo аудит",
      region: "213",
      device: "desktop",
      depth: 10,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error("unreachable");
    expect(outcome.provider.startsWith("fixture:")).toBe(true);
    expect(outcome.organic.map((row) => row.position)).toEqual([1, 2]);
    expect(outcome.features.ads).toBe(1);
  });

  it("падает по failure и умеет fallback на '*'", async () => {
    const provider = createFixtureSerpProvider(fixtures);
    const failed = await provider.fetch({
      engine: "yandex",
      query: "позиция",
      region: "213",
      device: "desktop",
      depth: 10,
    });
    expect(failed.ok).toBe(false);
    if (failed.ok) throw new Error("unreachable");
    expect(failed.reason).toBe("source_unavailable");

    const fallback = await provider.fetch({
      engine: "google",
      query: "нет ключа",
      region: "213",
      device: "mobile",
      depth: 10,
    });
    expect(fallback.ok).toBe(true);
    if (!fallback.ok) throw new Error("unreachable");
    expect(fallback.organic[0]?.url).toBe("https://fallback.test/");
  });

  it("без фикстуры — source_unavailable", async () => {
    const provider = createFixtureSerpProvider({});
    const outcome = await provider.fetch({
      engine: "yandex",
      query: "x",
      region: "213",
      device: "desktop",
      depth: 10,
    });
    expect(outcome.ok).toBe(false);
  });

  it("ключ фикстуры стабилен", () => {
    expect(
      serpFixtureKey({ engine: "yandex", region: "213", device: "desktop", query: "seo" }),
    ).toBe("yandex|213|desktop|seo");
  });

  it("parseSerpFixtures отвергает не-объект", () => {
    expect(() => parseSerpFixtures([])).toThrow();
    expect(parseSerpFixtures({ "*": { organic: [] } })["*"]).toBeDefined();
  });
});

describe("selectSerpProvider", () => {
  const request = {
    engine: "yandex" as const,
    query: "seo",
    region: "213",
    device: "desktop" as const,
    depth: 10,
  };

  it("фикстуры приоритетнее метода", () => {
    const selection = selectSerpProvider({
      request,
      method: "browser",
      fixtures: { "*": { organic: [] } },
    });
    expect(selection.fixture).toBe(true);
    expect(selection.provider.id).toBe("fixture:serp");
  });

  it("browser без фикстур — browser-провайдер с честным отказом", async () => {
    const selection = selectSerpProvider({ request, method: "browser" });
    expect(selection.fixture).toBe(false);
    const outcome = await selection.provider.fetch(request);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("unreachable");
    expect(outcome.reason).toBe("engine_unavailable");
  });

  it("cloud без фикстур — cloud-провайдер", () => {
    const selection = selectSerpProvider({ request, method: "cloud" });
    expect(selection.provider.id).toBe("yandex_search_api_v2");
  });
});
