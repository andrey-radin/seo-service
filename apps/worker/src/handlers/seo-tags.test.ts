import { describe, expect, it } from "vitest";
import type { FetchResult } from "@seo/crawler";
import type { fetchPage } from "@seo/crawler";
import {
  auditSeoTags,
  duplicateTags,
  generateTags,
  normalizedTagValue,
  renderTemplate,
  splitTemplate,
  uniqueUrls,
  type SeoTagRow,
} from "./seo-tags";

type Loader = typeof fetchPage;

function result(url: string, body: string, status = 200, contentType = "text/html"): FetchResult {
  return {
    url,
    finalUrl: url,
    status,
    ok: status >= 200 && status < 300,
    depth: 0,
    headers: {},
    contentType,
    charset: "utf-8",
    body,
    bytes: Buffer.byteLength(body),
    truncated: false,
    ttfbMs: 1,
    redirects: [],
  };
}

function htmlWith(title: string | null, description: string | null, h1: string | null): string {
  return (
    "<html lang=\"ru\"><head>" +
    (title !== null ? `<title>${title}</title>` : "") +
    (description !== null ? `<meta name="description" content="${description}">` : "") +
    "</head><body>" +
    (h1 !== null ? `<h1>${h1}</h1>` : "") +
    "<p>текст страницы про услуги</p></body></html>"
  );
}

function loaderFor(pages: Record<string, string | FetchResult>): Loader {
  return (async (url: string) => {
    const page = pages[url];
    if (page === undefined) throw new Error(`ECONNREFUSED ${url}`);
    return typeof page === "string" ? result(url, page) : page;
  }) as Loader;
}

function row(overrides: Partial<SeoTagRow> & { url: string }): SeoTagRow {
  return {
    finalUrl: overrides.url,
    status: 200,
    title: null,
    titlePx: null,
    description: null,
    descriptionPx: null,
    h1: [],
    h1Count: 0,
    issues: [],
    error: null,
    ...overrides,
  };
}

describe("uniqueUrls", () => {
  it("дедупит, убирает fragment и не пропускает не-http", () => {
    expect(
      uniqueUrls([
        "https://site.test/a#top",
        "https://site.test/a",
        "ftp://site.test/b",
        "не-url",
        "https://site.test/b",
      ]),
    ).toEqual(["https://site.test/a", "https://site.test/b"]);
  });

  it("уважает лимит списка", () => {
    expect(uniqueUrls(["https://site.test/1", "https://site.test/2"], 1)).toEqual([
      "https://site.test/1",
    ]);
  });
});

describe("duplicateTags", () => {
  it("находит дубли без учёта регистра и лишних пробелов", () => {
    const duplicates = duplicateTags([
      row({ url: "https://site.test/a", title: "Купить  окна", description: "Дёшево" }),
      row({ url: "https://site.test/b", title: "купить окна", description: "другое" }),
      row({ url: "https://site.test/c", title: "Монтаж" }),
    ]);

    expect(duplicates.titles).toEqual([
      { value: "Купить  окна", count: 2, urls: ["https://site.test/a", "https://site.test/b"] },
    ]);
    expect(duplicates.descriptions).toEqual([]);
  });

  it("пустые значения дублями не считаются", () => {
    const duplicates = duplicateTags([
      row({ url: "https://site.test/a" }),
      row({ url: "https://site.test/b" }),
    ]);
    expect(duplicates).toEqual({ titles: [], descriptions: [] });
  });
});

describe("normalizedTagValue", () => {
  it("схлопывает пробелы и приводит к нижнему регистру", () => {
    expect(normalizedTagValue("  Купить   ОКНА ")).toBe("купить окна");
    expect(normalizedTagValue(null)).toBeNull();
    expect(normalizedTagValue("   ")).toBeNull();
  });
});

describe("шаблон TDH", () => {
  it("делит шаблон на Title и Description по строкам", () => {
    expect(splitTemplate("{title} — купить\n{description}")).toEqual({
      title: "{title} — купить",
      description: "{description}",
    });
    expect(splitTemplate("\n\n {title} \n")).toEqual({ title: "{title}", description: null });
  });

  it("подставляет плейсхолдеры и схлопывает пробелы", () => {
    const rendered = renderTemplate("{h1} — {title} | {host}{path}", {
      ...row({ url: "https://site.test/docs/a?x=1", title: "Заголовок" }),
      h1: ["Услуга"],
    });
    expect(rendered).toBe("Услуга — Заголовок | site.test/docs/a");
  });

  it("неизвестный плейсхолдер остаётся как есть", () => {
    expect(renderTemplate("{unknown}", row({ url: "https://site.test/" }))).toBe("{unknown}");
  });
});

describe("generateTags", () => {
  const thresholds = {
    titleMinPx: 200,
    titleMaxPx: 580,
    descriptionMinPx: 400,
    descriptionMaxPx: 990,
  };

  it("без шаблона честно пишет, что нужен template (LLM — F4)", () => {
    const generation = generateTags([row({ url: "https://site.test/" })], null, thresholds);
    expect(generation.rows).toEqual([]);
    expect(generation.note).toContain("нужен template");
  });

  it("генерирует Title и Description из двух строк шаблона", () => {
    const source = row({
      url: "https://site.test/okna",
      title: "Пластиковые окна",
      description: "Описание исходной страницы",
      h1: ["Пластиковые окна"],
    });
    const generation = generateTags(
      [source],
      "{title} — заказать в Москве\n{description} Звоните ежедневно с 9 до 21 по телефону.",
      thresholds,
    );

    expect(generation.note).toBeNull();
    expect(generation.rows).toHaveLength(1);
    expect(generation.rows[0]?.title).toBe("Пластиковые окна — заказать в Москве");
    expect(generation.rows[0]?.description).toBe(
      "Описание исходной страницы Звоните ежедневно с 9 до 21 по телефону.",
    );
    expect(generation.rows[0]?.issues).toEqual([]);
  });

  it("помечает пустой H1 в шаблоне и выход за диапазон длины", () => {
    const generation = generateTags(
      [row({ url: "https://site.test/empty", title: "OK" })],
      "{h1}{title}",
      thresholds,
    );
    const issues = generation.rows[0]?.issues ?? [];
    expect(issues.some((issue) => issue.includes("нет H1"))).toBe(true);
    expect(issues.some((issue) => issue.includes("Title 20px вне диапазона"))).toBe(true);
  });

  it("пропускает страницы с ошибкой загрузки", () => {
    const generation = generateTags(
      [row({ url: "https://site.test/x", error: "ECONNREFUSED", status: null, title: null })],
      "{title}",
      thresholds,
    );
    expect(generation.rows).toEqual([]);
  });
});

describe("auditSeoTags", () => {
  const thresholds = { titleMinPx: 200, titleMaxPx: 580 };

  it("собирает таблицу, находит дубли и findings по правилам", async () => {
    const longTitle = "Очень длинный заголовок страницы который точно вылезает за пределы рекомендуемой ширины сниппета";
    const loader = loaderFor({
      "https://site.test/": htmlWith(longTitle, null, "Главная"),
      "https://site.test/a": htmlWith(longTitle, null, "Страница A"),
      "https://site.test/b": htmlWith("Без дубля", "Короткое описание", null),
    });

    const { report, findings } = await auditSeoTags(
      {
        urls: ["https://site.test/", "https://site.test/a", "https://site.test/b"],
        template: null,
        generate: false,
        thresholds,
      },
      { loader, timeoutMs: 1000 },
    );

    expect(report.urlCount).toBe(3);
    expect(report.checked).toBe(3);
    expect(report.failed).toBe(0);
    expect(report.rows[0]?.titlePx).toBeGreaterThan(580);
    expect(report.rows[2]?.h1Count).toBe(0);

    // Дубли в отчёте, а не выдуманным правилом.
    expect(report.duplicates.titles).toHaveLength(1);
    expect(report.duplicates.titles[0]?.count).toBe(2);

    const ruleIds = new Set(findings.map((finding) => finding.ruleId));
    expect(ruleIds.has("title_length")).toBe(true);
    expect(ruleIds.has("description_missing")).toBe(true);
    expect(ruleIds.has("h1_missing")).toBe(true);

    // Строка знает свои правила.
    expect(report.rows[2]?.issues).toContain("h1_missing");
    expect(report.rows[0]?.issues).toContain("title_length");
  });

  it("ошибка загрузки не роняет отчёт: failed + error у строки", async () => {
    const loader = loaderFor({
      "https://site.test/ok": htmlWith("Заголовок", null, "H1"),
      "https://site.test/dead": result("https://site.test/dead", "not found", 404, "text/plain"),
    });

    const { report, findings } = await auditSeoTags(
      {
        urls: ["https://site.test/ok", "https://site.test/dead", "https://site.test/refused"],
        template: null,
        generate: false,
        thresholds,
      },
      { loader, timeoutMs: 1000 },
    );

    expect(report.checked).toBe(1);
    expect(report.failed).toBe(2);
    const dead = report.rows.find((entry) => entry.url === "https://site.test/dead");
    const refused = report.rows.find((entry) => entry.url === "https://site.test/refused");
    expect(dead?.error).toContain("не HTML");
    expect(refused?.error).toContain("ECONNREFUSED");
    // findings по не-страницам нет, кроме http-статуса полученной страницы.
    expect(findings.every((finding) => finding.url === "https://site.test/ok")).toBe(true);
  });

  it("дубли дедуплицируются по URL до загрузки", async () => {
    const loader = loaderFor({
      "https://site.test/": htmlWith("Заголовок", null, "H1"),
    });
    const { report } = await auditSeoTags(
      {
        urls: ["https://site.test/#x", "https://site.test/"],
        template: null,
        generate: false,
        thresholds,
      },
      { loader, timeoutMs: 1000 },
    );
    expect(report.urlCount).toBe(1);
  });

  it("generate=true с шаблоном даёт строки генерации, без шаблона — note", async () => {
    const loader = loaderFor({
      "https://site.test/": htmlWith("Пластиковые окна", "Описание", "Окна"),
    });

    const withTemplate = await auditSeoTags(
      {
        urls: ["https://site.test/"],
        template: "{h1} — {title}",
        generate: true,
        thresholds,
      },
      { loader, timeoutMs: 1000 },
    );
    expect(withTemplate.report.generation.rows[0]?.title).toBe("Окна — Пластиковые окна");

    const withoutTemplate = await auditSeoTags(
      { urls: ["https://site.test/"], template: null, generate: true, thresholds },
      { loader, timeoutMs: 1000 },
    );
    expect(withoutTemplate.report.generation.rows).toEqual([]);
    expect(withoutTemplate.report.generation.note).toContain("template");
  });

  it("audits own pages separately and returns non-applying tag recommendations", async () => {
    const loader = loaderFor({
      "https://competitor.test/seo": htmlWith("SEO аудит и продвижение", "Подробное описание SEO аудита и продвижения сайта", "SEO аудит"),
      "https://site.test/own": htmlWith(null, null, null),
    });

    const { report } = await auditSeoTags(
      {
        urls: ["https://competitor.test/seo"],
        ownUrls: ["https://site.test/own"],
        template: null,
        generate: false,
        thresholds: { titleMinPx: 200, titleMaxPx: 580, descriptionMinPx: 400, descriptionMaxPx: 990 },
      },
      { loader, timeoutMs: 1000 },
    );

    expect(report.rows.map((entry) => entry.url)).toEqual(["https://competitor.test/seo"]);
    expect(report.ownRows.map((entry) => entry.url)).toEqual(["https://site.test/own"]);
    expect(report.recommendations).toEqual(expect.arrayContaining([
      expect.objectContaining({ url: "https://site.test/own", field: "title", severity: "critical" }),
      expect.objectContaining({ url: "https://site.test/own", field: "description", severity: "warning" }),
      expect.objectContaining({ url: "https://site.test/own", field: "h1", severity: "critical" }),
    ]));
    expect(report.recommendations.every((entry) => entry.suggested.length > 0)).toBe(true);
  });
});
