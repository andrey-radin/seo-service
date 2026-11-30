import { describe, expect, it } from "vitest";
import { buildQuickAuditInsights, type QuickAuditPage } from "./quick-audit-insights";

function page(url: string, overrides: Partial<QuickAuditPage> = {}): QuickAuditPage {
  return {
    url,
    status: 200,
    title: url,
    wordCount: 500,
    metaRobots: null,
    ...overrides,
  };
}

describe("buildQuickAuditInsights", () => {
  it("finds title near-duplicates and excludes noindex/error pages", () => {
    const result = buildQuickAuditInsights({
      pages: [
        page("https://site.test/a", { title: "SEO аудит сайта: полное руководство" }),
        page("https://site.test/b", { title: "SEO аудит сайта полное руководство" }),
        page("https://site.test/noindex", { title: "SEO аудит сайта полное руководство", metaRobots: "noindex" }),
        page("https://site.test/error", { title: "SEO аудит сайта полное руководство", status: 503 }),
      ],
      links: [],
      sitemap: { onlyInSitemapUrls: [], onlyInCrawlUrls: [] },
    });

    expect(result.nearDuplicates).toEqual([
      expect.objectContaining({ urls: ["https://site.test/a", "https://site.test/b"] }),
    ]);
    expect(result.nearDuplicates[0]!.titleSimilarity).toBeGreaterThanOrEqual(0.8);
  });

  it("computes orphans from incoming internal links and ignores self-links", () => {
    const result = buildQuickAuditInsights({
      pages: [page("https://site.test/"), page("https://site.test/a"), page("https://site.test/b")],
      links: [
        { src: "https://site.test/", dst: "https://site.test/a", internal: true },
        { src: "https://site.test/b", dst: "https://site.test/b", internal: true },
        { src: "https://site.test/", dst: "https://external.test/", internal: false },
      ],
      sitemap: { onlyInSitemapUrls: [], onlyInCrawlUrls: [] },
    });

    expect(result.orphans).toEqual(["https://site.test/", "https://site.test/b"]);
    expect(result.linkingSummary).toMatchObject({ pages: 3, internalLinks: 1, orphanCount: 2 });
  });

  it("preserves sitemap gap examples and returns honest empty notes", () => {
    const result = buildQuickAuditInsights({
      pages: [page("https://site.test/a")],
      links: [],
      sitemap: {
        onlyInSitemapUrls: ["https://site.test/missing"],
        onlyInCrawlUrls: ["https://site.test/a"],
      },
    });

    expect(result.sitemapGaps).toEqual({
      onlyInSitemap: ["https://site.test/missing"],
      onlyInCrawl: ["https://site.test/a"],
    });
    expect(buildQuickAuditInsights({ pages: [], links: [], sitemap: { onlyInSitemapUrls: [], onlyInCrawlUrls: [] } }))
      .toMatchObject({ nearDuplicates: [], orphans: [], notes: expect.arrayContaining([expect.stringContaining("нет данных")]) });
  });
});
