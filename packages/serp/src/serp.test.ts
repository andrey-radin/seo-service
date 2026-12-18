import { describe, expect, it } from "vitest";
import {
  buildSerpUrl,
  createBrowserSerpProvider,
  createCloudSerpProvider,
  createFixtureSerpProvider,
  normalizeFeatures,
  parseGoogleSerpHtml,
  parseSerpFixtures,
  parseYandexSerp,
  parseYandexSerpHtml,
  selectSerpProvider,
  serpFixtureKey,
  type SerpFixtureMap,
  type SerpRequest,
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

// ---------------------------------------------------------------------------
// GAP-02: browser-метод (HTML-парсеры, транспорт, честные отказы)
// ---------------------------------------------------------------------------

/** Реалистичная сохранённая выдача Яндекса: органика, реклама, карты. */
const yandexHtml = `
<html><body>
<div class="serp-layout">
  <div class="ad-view">
    <a href="https://ads.example.ru/promo" data-role="ad">Рекламный объявление</a>
  </div>
  <div class="organic-serp-item" data-index="1">
    <a class="organic-serp-item__title-link organic-link" href="https://example.ru/page1">Первый органический</a>
    <div class="text-textitter">Сниппет первого результата</div>
    <div class="organic-serp-item__extra-links"><a href="https://example.ru/sub">Подстраница</a></div>
  </div>
  <div class="organic-serp-item" data-index="2">
    <a class="organic-serp-item__title-link" href="https://yandex.ru/clck/jsredir?from=yandex.ru%3Bsearch&url=https%3A%2F%2Fsecond.ru%2Fdoc&text=1&sign=ABC">Второй через редирект</a>
    <div class="text-textitter">Сниппет второго</div>
  </div>
  <div class="map-places-serp-view"><a href="https://yandex.ru/maps/org/moskva/1">Карточка карты</a></div>
  <div class="news-serp-item"><a href="https://news.yandex.ru/story">Новость</a></div>
</div>
</body></html>
`;

describe("parseYandexSerpHtml", () => {
  it("берёт органику из title-link, рекламу — в features, не в organic", () => {
    const parsed = parseYandexSerpHtml(yandexHtml);
    expect(parsed.organic).toHaveLength(2);
    expect(parsed.organic.map((row) => row.position)).toEqual([1, 2]);
    expect(parsed.organic[0]).toMatchObject({
      url: "https://example.ru/page1",
      host: "example.ru",
      domain: "example.ru",
      title: "Первый органический",
      snippet: "Сниппет первого результата",
    });
    // Реклама не попала в organic.
    expect(parsed.organic.some((row) => row.url.includes("ads.example.ru"))).toBe(false);
    expect(parsed.features.ads).toBe(1);
    expect(parsed.features.maps).toBe(true);
    expect(parsed.features.news).toBe(true);
  });

  it("разворачивает clck/jsredir-редирект в целевой URL", () => {
    const parsed = parseYandexSerpHtml(yandexHtml);
    expect(parsed.organic[1]?.url).toBe("https://second.ru/doc");
    expect(parsed.organic[1]?.host).toBe("second.ru");
  });

  it("пустая/не-выдача → пустой organic без выдумок", () => {
    expect(parseYandexSerpHtml("<html><body>нет результатов</body></html>").organic).toEqual([]);
    expect(parseYandexSerpHtml("").organic).toEqual([]);
  });

  // AI-видимость: нейро-ответ Яндекса.
  it("нейро-ответ (organicAIAnswer) → features.aiOverview=true", () => {
    const html = yandexHtml.replace(
      '<div class="map-places-serp-view">',
      `  <div class="serp-card organic-list__item" data-organic-type="organicAIAnswer">
    <div class="serp-card__ai-answer">Короткий нейро-ответ поисковика</div>
  </div>
  <div class="map-places-serp-view">`,
    );
    const parsed = parseYandexSerpHtml(html);
    expect(parsed.features.aiOverview).toBe(true);
    // Органика от наличия AI-блока не меняется.
    expect(parsed.organic).toHaveLength(2);
  });

  it("serp-card_neuro-answer — тоже AI-ответ", () => {
    const parsed = parseYandexSerpHtml(
      `${yandexHtml}<div class="serp-card_neuro-answer">нейроответ</div>`,
    );
    expect(parsed.features.aiOverview).toBe(true);
  });

  it("без AI-блока aiOverview=false (не выдумываем)", () => {
    expect(parseYandexSerpHtml(yandexHtml).features.aiOverview).toBe(false);
  });
});

describe("parseGoogleSerpHtml: AI-фичи (ai-serp-visibility)", () => {
  const googleBase = `
<html><body>
<div data-attrid="search">
  <div class="g"><a href="/url?q=https://example.com/page&amp;sa=u">Первый результат</a><div>Сниппет</div></div>
  <div class="g"><a href="/aclk?adurl=1">Реклама</a></div>
</div>
</body></html>`;

  it("AI Overview (data-attrid) → aiOverview=true", () => {
    const html = googleBase.replace(
      '<div class="g">',
      '<div data-attrid="AIOverview" class="A8SBwf">Обзор с генеративным ответом</div>\n  <div class="g">',
    );
    const parsed = parseGoogleSerpHtml(html);
    expect(parsed.features.aiOverview).toBe(true);
    expect(parsed.features.aiMode).toBe(false);
  });

  it("AI Mode → aiMode=true, aiOverview отдельно", () => {
    const html = googleBase.replace(
      '<div class="g">',
      '<div data-attrid="AIMode" class="mode-panel">AI Mode</div>\n  <div class="g">',
    );
    const parsed = parseGoogleSerpHtml(html);
    expect(parsed.features.aiMode).toBe(true);
    expect(parsed.features.aiOverview).toBe(false);
  });

  it("текстовый маркер «AI Overview» тоже считается", () => {
    const html = googleBase.replace("<div class=\"g\">", "<span>AI Overview</span><div class=\"g\">");
    expect(parseGoogleSerpHtml(html).features.aiOverview).toBe(true);
  });

  it("обычная выдача без AI → оба флага false", () => {
    const parsed = parseGoogleSerpHtml(googleBase);
    expect(parsed.features.aiOverview).toBe(false);
    expect(parsed.features.aiMode).toBe(false);
    expect(parsed.organic.length).toBeGreaterThan(0);
  });
});

describe("normalizeFeatures: aiMode", () => {
  it("пустые features содержат aiMode=false", () => {
    expect(normalizeFeatures({}).aiMode).toBe(false);
  });

  it("aiMode:true проходит нормализацию", () => {
    expect(normalizeFeatures({ aiMode: true, aiOverview: 1 }).aiMode).toBe(true);
    expect(normalizeFeatures({ aiMode: true, aiOverview: 1 }).aiOverview).toBe(true);
  });
});

describe("buildSerpUrl", () => {
  const base: Omit<SerpRequest, "engine" | "query"> = { region: "213", device: "desktop", depth: 30 };

  it("Яндекс: text + lr + неперсонализация", () => {
    const url = new URL(buildSerpUrl({ ...base, engine: "yandex", query: "seo аудит" }));
    expect(url.origin + url.pathname).toBe("https://yandex.ru/search/");
    expect(url.searchParams.get("text")).toBe("seo аудит");
    expect(url.searchParams.get("lr")).toBe("213");
    expect(url.searchParams.get("noreclid")).toBe("1");
  });

  it("lr численный из региона; нечисленный регион → lr не подставляется", () => {
    expect(new URL(buildSerpUrl({ ...base, engine: "yandex", query: "x", region: "Москва" })).searchParams.get("lr")).toBeNull();
    expect(new URL(buildSerpUrl({ ...base, engine: "yandex", query: "x", region: "1" })).searchParams.get("lr")).toBe("1");
  });

  it("Google: q + gl + hl + num", () => {
    const url = new URL(buildSerpUrl({ ...base, engine: "google", query: "seo audit" }));
    expect(url.origin + url.pathname).toBe("https://www.google.com/search");
    expect(url.searchParams.get("q")).toBe("seo audit");
    expect(url.searchParams.get("gl")).toBe("ru");
    expect(url.searchParams.get("hl")).toBe("ru");
    expect(url.searchParams.get("num")).toBe("30");
  });
});

describe("createBrowserSerpProvider", () => {
  const yandexRequest: SerpRequest = { engine: "yandex", query: "seo аудит", region: "213", device: "desktop", depth: 10 };
  const googleRequest: SerpRequest = { engine: "google", query: "seo audit", region: "213", device: "desktop", depth: 10 };

  it("без транспорта — честный engine_unavailable (без имитации)", async () => {
    const outcome = await createBrowserSerpProvider().fetch(yandexRequest);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("unreachable");
    expect(outcome.reason).toBe("engine_unavailable");
    expect(outcome.method).toBe("browser");
  });

  it("Яндекс: отдаёт разобранную HTML-выдачу и method=browser", async () => {
    const seen: string[] = [];
    const provider = createBrowserSerpProvider({
      transport: async (url) => { seen.push(url); return yandexHtml; },
    });
    const outcome = await provider.fetch(yandexRequest);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error("unreachable");
    expect(outcome.method).toBe("browser");
    expect(outcome.organic).toHaveLength(2);
    expect(outcome.features.maps).toBe(true);
    expect(seen[0]).toContain("yandex.ru/search/");
    expect(seen[0]).toContain("lr=213");
  });

  it("Google: парсит свою выдачу через parseGoogleSerpHtml", async () => {
    const html = `
      <a href="/aclk?adurl=https://ads.test/">Реклама</a>
      <a href="/url?q=https://example.org/page&amp;sa=U"><h3>Заголовок</h3></a>
    `;
    const provider = createBrowserSerpProvider({ transport: async () => html });
    const outcome = await provider.fetch(googleRequest);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error("unreachable");
    expect(outcome.organic[0]?.url).toBe("https://example.org/page");
    expect(outcome.features.ads).toBe(1);
  });

  it("капча → reason=captcha, не crash", async () => {
    const provider = createBrowserSerpProvider({
      transport: async () => '<html><body><form action="/showCaptcha">Введите символы с картинки</form></body></html>',
    });
    const outcome = await provider.fetch(yandexRequest);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("unreachable");
    expect(outcome.reason).toBe("captcha");
  });

  it("Google /sorry (unusual traffic) тоже капча", async () => {
    const provider = createBrowserSerpProvider({
      transport: async () => "<html><body>Our systems have detected unusual traffic from your computer network.</body></html>",
    });
    const outcome = await provider.fetch(googleRequest);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("unreachable");
    expect(outcome.reason).toBe("captcha");
  });

  it("login-стена → source_unavailable", async () => {
    const provider = createBrowserSerpProvider({
      transport: async () => '<html><body><a href="https://passport.yandex.ru/author?backurl=x">Войти</a></body></html>',
    });
    const outcome = await provider.fetch(yandexRequest);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("unreachable");
    expect(outcome.reason).toBe("source_unavailable");
    expect(outcome.error).toMatch(/login/i);
  });

  it("пустой/не-похожий HTML → invalid_response, а не пустой ТОП", async () => {
    const provider = createBrowserSerpProvider({ transport: async () => "<html><body> errored </body></html>" });
    const outcome = await provider.fetch(yandexRequest);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("unreachable");
    expect(outcome.reason).toBe("invalid_response");
  });

  it("ошибка транспорта провайдера не роняет fetch", async () => {
    const provider = createBrowserSerpProvider({
      transport: async () => { throw new Error("net::ERR_TIMED_OUT"); },
    });
    const outcome = await provider.fetch(yandexRequest);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("unreachable");
    expect(outcome.reason).toBe("source_unavailable");
    expect(outcome.error).toContain("ERR_TIMED_OUT");
  });
});

describe("selectSerpProvider: browser", () => {
  const request: SerpRequest = { engine: "google", query: "seo", region: "213", device: "desktop", depth: 10 };

  it("с переданным транспортом выбирает живой browser-провайдер", async () => {
    const selection = selectSerpProvider({
      request,
      method: "browser",
      browserTransport: async () => '<a href="/url?q=https://example.org/x&amp;sa=U"><h3>T</h3></a>',
    });
    expect(selection.fixture).toBe(false);
    expect(selection.provider.method).toBe("browser");
    const outcome = await selection.provider.fetch(request);
    expect(outcome.ok).toBe(true);
  });

  it("Google без транспорта — browser-провайдер с честным отказом", async () => {
    const selection = selectSerpProvider({ request, method: "browser" });
    const outcome = await selection.provider.fetch(request);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("unreachable");
    expect(outcome.reason).toBe("engine_unavailable");
  });
});
