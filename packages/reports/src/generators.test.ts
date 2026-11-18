import { describe, expect, it } from "vitest";
import {
  buildRobots,
  buildSitemap,
  urlsFromCsv,
  normalizeUrlList,
  buildJsonLd,
  isIsoDate,
  xmlEscape,
  jsonLdTemplate,
} from "./generators";

/**
 * Порт донорских tests/generators.test.mjs (seo-center, SHA 459da797..).
 */

describe("buildRobots", () => {
  it("дефолт: User-agent * + обязательный Disallow: /*?", () => {
    const out = buildRobots();
    expect(out).toContain("User-agent: *");
    expect(out).toContain("Disallow: /*?");
  });

  it("allow/disallow/sitemap + отключение cleanParams", () => {
    const out = buildRobots({
      userAgent: "Googlebot",
      allow: ["/public/"],
      disallow: ["/private/"],
      sitemaps: ["https://example.com/sitemap.xml"],
      cleanParams: false,
    });
    expect(out).toContain("User-agent: Googlebot");
    expect(out).toContain("Allow: /public/");
    expect(out).toContain("Disallow: /private/");
    expect(out).toContain("Sitemap: https://example.com/sitemap.xml");
    expect(out).not.toContain("Disallow: /*?");
  });
});

describe("sitemap / urls", () => {
  it("buildSitemap нормализует, дедуплицирует, экранирует", () => {
    const out = buildSitemap(
      ["HTTPS://Example.com/a#frag", "https://example.com/a", "http://other.test/b"],
      { lastmod: "2026-01-31", changefreq: "weekly", priority: "0.8" },
    );
    expect(out).toContain("<loc>https://example.com/a</loc>");
    expect(out).toContain("<lastmod>2026-01-31</lastmod>");
    expect(out).toContain("<changefreq>weekly</changefreq>");
    expect(out).toContain("<priority>0.8</priority>");
    expect(out).toContain("<loc>http://other.test/b</loc>");
  });

  it("normalizeUrlList отбрасывает мусор и дубли", () => {
    expect(normalizeUrlList(["not a url", "https://a.io/x", "https://a.io/x#h"])).toEqual([
      "https://a.io/x",
    ]);
  });

  it("urlsFromCsv берёт первый столбец", () => {
    const csv = 'https://a.io/,title\nhttps://b.io/,"title b"\nnoturl\nhttps://b.io/\n';
    expect(urlsFromCsv(csv)).toEqual(["https://a.io/", "https://b.io/"]);
  });
});

describe("json-ld", () => {
  it("isIsoDate", () => {
    expect(isIsoDate("2026-01-31")).toBe(true);
    expect(isIsoDate("2026-01-31T10:00:00Z")).toBe(true);
    expect(isIsoDate("31.01.2026")).toBe(false);
  });

  it("buildJsonLd валидирует обязательные поля Article", () => {
    const res = buildJsonLd("Article", { headline: "Hi" });
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes("image"))).toBe(true);
  });

  it("buildJsonLd проходит для корректного BreadcrumbList", () => {
    const res = buildJsonLd("BreadcrumbList", {
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Главная", item: "https://a.io/" },
        { "@type": "ListItem", position: 2, name: "Тек." },
      ],
    });
    expect(res.ok).toBe(true);
  });

  it("buildJsonLd незаданный тип → ошибка", () => {
    const res = buildJsonLd("Unknown", {});
    expect(res.ok).toBe(false);
    expect(res.errors[0]).toContain("не из справочника");
  });

  it("template: Product имеет offers", () => {
    const t = jsonLdTemplate("Product");
    expect(t.offers).toBeDefined();
  });

  it("xmlEscape", () => {
    expect(xmlEscape(`a&b<c>"'`)).toBe("a&amp;b&lt;c&gt;&quot;&apos;");
  });
});
