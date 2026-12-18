import { describe, expect, it } from "vitest";
import { buildToolUnits } from "@seo/tools";
import {
  DEFAULT_GENERATOR_THRESHOLDS,
  GENERATOR_LIMITS,
  buildSnippetPreview,
  buildUtmUrl,
  escapeXml,
  generateJsonLd,
  generateRobots,
  generateSitemap,
  isGeneratorKind,
  runGenerator,
} from "./generators";
import { createMemoryStore, createTestContext } from "./test-support";
import { createToolRunHandler } from "./tool-run";

/** JobError.message канонический; конкретика лежит в detail (уходит только в админ-лог). */
function validationDetail(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    expect(error).toMatchObject({ name: "JobError", code: "validation" });
    return (error as { detail?: string }).detail ?? "";
  }
  throw new Error("ожидалась JobError validation");
}

describe("generateRobots", () => {
  it("собирает группы из params.groups и проверяет пути", () => {
    const warnings: string[] = [];
    const robots = generateRobots(
      {
        groups: [
          { userAgent: "*", disallow: ["/admin/", "cart"], allow: ["/"] },
          { userAgent: "Yandex", disallow: ["/search/"], crawlDelay: 2 },
        ],
        sitemaps: ["https://site.test/sitemap.xml"],
      },
      warnings,
    );

    expect(robots).toContain("User-agent: *");
    expect(robots).toContain("Disallow: /admin/");
    expect(robots).toContain("Allow: /");
    expect(robots).toContain("Crawl-delay: 2");
    expect(robots).toContain("Sitemap: https://site.test/sitemap.xml");
    expect(warnings).toContain("robots(*).disallow: «cart» не начинается с «/» — пропущено");
    expect(robots).not.toContain("Disallow: cart");
  });

  it("без групп генерирует политику для всех агентов", () => {
    const warnings: string[] = [];
    const robots = generateRobots({ disallow: ["/private/"], allow: [] }, warnings);
    expect(robots).toContain("User-agent: *");
    expect(robots).toContain("Disallow: /private/");
    expect(warnings).toEqual([]);
  });

  it("не-абсолютный sitemap и не-http URL пропускаются с предупреждением", () => {
    const warnings: string[] = [];
    const robots = generateRobots(
      { sitemaps: ["/sitemap.xml", "ftp://site.test/sitemap.xml", "https://site.test/map.xml"] },
      warnings,
    );
    expect(robots).toContain("Sitemap: https://site.test/map.xml");
    expect(warnings).toHaveLength(2);
  });

  it("группа без userAgent пропускается", () => {
    const warnings: string[] = [];
    const robots = generateRobots({ groups: [{ disallow: ["/x/"] }] }, warnings);
    expect(warnings).toContain("robots: группа без userAgent пропущена");
    // Групп не осталось — работает дефолтная политика.
    expect(robots).toContain("User-agent: *");
  });
});

describe("generateSitemap", () => {
  it("собирает urlset с lastmod/changefreq/priority и экранирует loc", () => {
    const warnings: string[] = [];
    const xml = generateSitemap(
      {
        urls: [
          {
            loc: "https://site.test/a?x=1&y=2",
            lastmod: "2026-11-01",
            changefreq: "weekly",
            priority: 0.8,
          },
          "https://site.test/b",
        ],
      },
      "site.test",
      warnings,
    );

    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toContain("<loc>https://site.test/a?x=1&amp;y=2</loc>");
    expect(xml).toContain("<lastmod>2026-11-01</lastmod>");
    expect(xml).toContain("<changefreq>weekly</changefreq>");
    expect(xml).toContain("<priority>0.8</priority>");
    expect(xml).toContain("<loc>https://site.test/b</loc>");
    expect(warnings).toEqual([]);
  });

  it("чужие домены, невалидные changefreq и priority отбрасываются", () => {
    const warnings: string[] = [];
    const xml = generateSitemap(
      {
        urls: [
          { loc: "https://other.test/a" },
          { loc: "https://site.test/a", changefreq: "sometimes", priority: 2 },
          { loc: "not-a-url" },
        ],
      },
      "site.test",
      warnings,
    );

    expect(xml).not.toContain("other.test");
    expect(warnings.some((warning) => warning.includes("вне домена"))).toBe(true);
    expect(warnings.some((warning) => warning.includes("changefreq"))).toBe(true);
    expect(warnings.some((warning) => warning.includes("priority"))).toBe(true);
    expect(warnings.some((warning) => warning.includes("не абсолютный URL"))).toBe(true);
    expect(xml).toContain("<loc>https://site.test/a</loc>");
  });

  it("без валидных URL — validation, а не пустой sitemap", () => {
    expect(validationDetail(() => generateSitemap({ urls: [] }, "site.test", []))).toContain(
      "нет ни одного валидного URL",
    );
  });

  it("уважает лимит URL", () => {
    const warnings: string[] = [];
    const urls = Array.from({ length: GENERATOR_LIMITS.maxSitemapUrls + 1 }, (_, index) => ({
      loc: `https://site.test/${index}`,
    }));
    generateSitemap({ urls }, "site.test", warnings);
    expect(warnings.some((warning) => warning.includes("обрезан по лимиту"))).toBe(true);
  });
});

describe("generateJsonLd", () => {
  it("собирает JSON-LD и не подставляет недостающие поля", () => {
    const json = generateJsonLd(
      {
        type: "Organization",
        data: { name: "ООО Окна", url: "https://site.test/", logo: "https://site.test/logo.png" },
      },
      [],
    );

    const parsed = JSON.parse(json) as Record<string, unknown>;
    expect(parsed["@context"]).toBe("https://schema.org");
    expect(parsed["@type"]).toBe("Organization");
    expect(parsed.name).toBe("ООО Окна");
    expect(parsed.logo).toBe("https://site.test/logo.png");
  });

  it("падает validation, если обязательных полей типа нет", () => {
    expect(validationDetail(() => generateJsonLd({ type: "Organization", data: { name: "X" } }, []))).toContain(
      "не хватает обязательных полей: url",
    );
    expect(validationDetail(() => generateJsonLd({ type: "BreadcrumbList", data: {} }, []))).toContain(
      "itemListElement",
    );
  });

  it("предупреждает о перезаписи @-полей и требует type/data", () => {
    const warnings: string[] = [];
    generateJsonLd({ type: "Organization", data: { name: "X", url: "https://x.test", "@id": "1" } }, warnings);
    expect(warnings.some((warning) => warning.includes("@id"))).toBe(true);
    expect(validationDetail(() => generateJsonLd({ data: {} }, []))).toContain("params.type");
    expect(validationDetail(() => generateJsonLd({ type: "Organization" }, []))).toContain("params.data");
  });
});

describe("buildUtmUrl", () => {
  it("добавляет utm-параметры, сохраняя существующие", () => {
    const result = buildUtmUrl({
      url: "https://site.test/page?x=1",
      source: "yandex",
      medium: "cpc",
      campaign: "autumn",
      content: "banner",
    });

    const parsed = new URL(result.url);
    expect(parsed.searchParams.get("x")).toBe("1");
    expect(parsed.searchParams.get("utm_source")).toBe("yandex");
    expect(parsed.searchParams.get("utm_medium")).toBe("cpc");
    expect(parsed.searchParams.get("utm_campaign")).toBe("autumn");
    expect(parsed.searchParams.get("utm_content")).toBe("banner");
    expect(result.params.term).toBeNull();
  });

  it("перезаписывает существующий utm той же кампании", () => {
    const result = buildUtmUrl({
      url: "https://site.test/?utm_source=old",
      source: "new",
      medium: "email",
      campaign: "c1",
    });
    expect(new URL(result.url).searchParams.get("utm_source")).toBe("new");
  });

  it("требует url/source/medium/campaign и absolute http(s)", () => {
    expect(validationDetail(() => buildUtmUrl({ source: "a", medium: "b", campaign: "c" }))).toContain(
      "params.url",
    );
    expect(
      validationDetail(() => buildUtmUrl({ url: "/page", source: "a", medium: "b", campaign: "c" })),
    ).toContain("не абсолютный URL");
    expect(
      validationDetail(() =>
        buildUtmUrl({ url: "ftp://site.test/", source: "a", medium: "b", campaign: "c" }),
      ),
    ).toContain("http(s)");
    expect(
      validationDetail(() => buildUtmUrl({ url: "https://site.test/", source: "a", medium: "b" })),
    ).toContain("params.campaign");
  });
});

describe("buildSnippetPreview", () => {
  it("обрезает заголовок и описание по пиксельному порогу", () => {
    const longTitle = "Пластиковые окна в Москве ".repeat(10);
    const longDescription = "Монтаж окон под ключ с гарантией. ".repeat(20);
    const preview = buildSnippetPreview(
      { title: longTitle, description: longDescription, url: "https://site.test/okna" },
      "site.test",
      { titleMaxPx: 100, descriptionMaxPx: 200 },
      [],
    );

    expect(preview.titleTooLong).toBe(true);
    expect(preview.descriptionTooLong).toBe(true);
    expect(preview.titleTruncated).toBe(true);
    expect(preview.descriptionTruncated).toBe(true);
    expect(preview.title.endsWith("…")).toBe(true);
    expect(preview.titlePx).toBeGreaterThan(100);
    expect(preview.descriptionPx).toBeGreaterThan(200);
  });

  it("короткие строки не трогает", () => {
    const preview = buildSnippetPreview(
      { title: "Окна", description: "Монтаж за день", url: "https://site.test/" },
      "site.test",
      DEFAULT_GENERATOR_THRESHOLDS,
      [],
    );
    expect(preview.titleTruncated).toBe(false);
    expect(preview.descriptionTruncated).toBe(false);
    expect(preview.title).toBe("Окна");
  });

  it("без крошек строит их из pathname и объясняет это", () => {
    const notes: string[] = [];
    const preview = buildSnippetPreview(
      {
        title: "Окна",
        description: "Монтаж",
        url: "https://site.test/catalog/okna/",
      },
      "site.test",
      DEFAULT_GENERATOR_THRESHOLDS,
      notes,
    );

    expect(preview.breadcrumbs.map((crumb) => crumb.name)).toEqual([
      "site.test",
      "catalog",
      "okna",
    ]);
    expect(preview.breadcrumbs[1]?.url).toBe("https://site.test/catalog");
    expect(notes.some((note) => note.includes("имена взяты из pathname"))).toBe(true);
  });

  it("переданные крошки не переписывает", () => {
    const preview = buildSnippetPreview(
      {
        title: "Окна",
        description: "Монтаж",
        url: "https://site.test/catalog/okna/",
        breadcrumbs: [
          { name: "Главная", url: "https://site.test/" },
          { name: "Каталог", url: "https://site.test/catalog/" },
        ],
      },
      "site.test",
      DEFAULT_GENERATOR_THRESHOLDS,
      [],
    );
    expect(preview.breadcrumbs.map((crumb) => crumb.name)).toEqual(["Главная", "Каталог"]);
  });

  it("чужой домен и отсутствие обязательных params — validation", () => {
    expect(
      validationDetail(() =>
        buildSnippetPreview(
          { title: "A", description: "B", url: "https://other.test/" },
          "site.test",
          DEFAULT_GENERATOR_THRESHOLDS,
          [],
        ),
      ),
    ).toContain("вне домена");
    expect(
      validationDetail(() => buildSnippetPreview({ title: "A" }, "site.test", DEFAULT_GENERATOR_THRESHOLDS, [])),
    ).toContain("params.description");
  });
});

describe("runGenerator", () => {
  it("диспетчеризует все пять видов и возвращает output/preview", () => {
    const robots = runGenerator({
      kind: "robots",
      domain: "site.test",
      params: { disallow: ["/admin/"] },
    });
    expect(robots.output).toContain("Disallow: /admin/");
    expect(robots.preview).toBeNull();

    const sitemap = runGenerator({
      kind: "sitemap",
      domain: "site.test",
      params: { urls: ["https://site.test/"] },
    });
    expect(sitemap.output).toContain("<urlset");

    const jsonld = runGenerator({
      kind: "jsonld",
      domain: "site.test",
      params: { type: "WebSite", data: { name: "Site", url: "https://site.test/" } },
    });
    expect(jsonld.output).toContain('"@type": "WebSite"');

    const utm = runGenerator({
      kind: "utm",
      domain: "site.test",
      params: { url: "https://site.test/", source: "s", medium: "m", campaign: "c" },
    });
    expect(utm.output).toContain("utm_campaign=c");

    const snippet = runGenerator({
      kind: "snippet_preview",
      domain: "site.test",
      params: { title: "T", description: "D", url: "https://site.test/" },
    });
    expect(snippet.output).toBeNull();
    expect(snippet.preview?.title).toBe("T");
    expect(snippet.checkedAt).toBeTruthy();
  });

  it("isGeneratorKind отсекает неизвестные виды", () => {
    expect(isGeneratorKind("robots")).toBe(true);
    expect(isGeneratorKind("sitemap")).toBe(true);
    expect(isGeneratorKind("nope")).toBe(false);
    expect(isGeneratorKind(undefined)).toBe(false);
  });

  it("escapeXml закрывает все пять символов", () => {
    expect(escapeXml(`<&>"'`)).toBe("&lt;&amp;&gt;&quot;&apos;");
  });
});

describe("tool_run generators", () => {
  it("buildToolUnits передаёт kind/domain/params в payload", () => {
    const plan = buildToolUnits(
      "generators",
      { kind: "robots", domain: "site.test", params: { disallow: ["/x/"] } },
      { projectId: null },
    );
    expect(plan.units[0]?.payload).toMatchObject({
      toolId: "generators",
      kind: "robots",
      domain: "site.test",
      params: { disallow: ["/x/"] },
    });
  });

  it("пишет отчёт в manifest.generators", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "tool_run",
      payload: {
        toolId: "generators",
        kind: "snippet_preview",
        domain: "site.test",
        params: { title: "Окна", description: "Монтаж", url: "https://site.test/okna" },
      },
    });

    // createToolRunHandler инжектится через index.ts, здесь проверяем только диспетчер.
    const handler = createToolRunHandler(store);
    await handler.handle(ctx);

    const report = state.manifests.get(job.runId)?.generators as
      | { kind: string; preview: { title: string } | null; output: string | null }
      | undefined;
    expect(report?.kind).toBe("snippet_preview");
    expect(report?.preview?.title).toBe("Окна");
    expect(report?.output).toBeNull();
  });

  it("неизвестный kind и отсутствие domain — validation", async () => {
    const { store } = createMemoryStore();

    const badKind = createTestContext({
      kind: "tool_run",
      payload: { toolId: "generators", kind: "nope", domain: "site.test" },
    });
    await expect(createToolRunHandler(store).handle(badKind.ctx)).rejects.toMatchObject({
      code: "validation",
    });

    const noDomain = createTestContext({
      kind: "tool_run",
      payload: { toolId: "generators", kind: "robots" },
    });
    await expect(createToolRunHandler(store).handle(noDomain.ctx)).rejects.toMatchObject({
      code: "validation",
    });
  });

  it("snippet_preview берёт пороги из scoring_config", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "tool_run",
      payload: {
        toolId: "generators",
        kind: "snippet_preview",
        domain: "site.test",
        params: { title: "Очень длинный заголовок страницы", description: "Описание", url: "https://site.test/" },
      },
    });
    store.getActiveScoringConfig = async () => ({
      version: "test",
      thresholds: { titleMaxPx: 20, descriptionMaxPx: 990 },
      penalties: {},
    });

    await createToolRunHandler(store).handle(ctx);

    const report = state.manifests.get(job.runId)?.generators as
      | { preview: { titleMaxPx: number; titleTruncated: boolean } | null }
      | undefined;
    expect(report?.preview?.titleMaxPx).toBe(20);
    expect(report?.preview?.titleTruncated).toBe(true);
  });
});
