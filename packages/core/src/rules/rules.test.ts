import { describe, expect, it } from "vitest";
import { extractPageFacts, approximatePixelWidth } from "../helpers/page";
import { RULES, RULES_BY_ID } from "./index";

const HTML = `<!doctype html>
<html lang="ru">
<head>
  <title>Купить котёл в Москве — цены, доставка и монтаж</title>
  <meta name="description" content="Котлы от производителя">
  <meta name="robots" content="index, follow">
  <link rel="canonical" href="https://example.ru/catalog/">
  <script type="application/ld+json">{"@type":"Product","name":"Котёл"}</script>
</head>
<body>
  <h1>Котлы</h1>
  <h1>Ещё один заголовок</h1>
  <img src="/a.jpg">
  <img src="/b.jpg" alt="котёл">
  <p>Текст страницы.</p>
</body>
</html>`;

const PAGE = extractPageFacts(HTML, "https://example.ru/catalog/");
const CTX = {
  crawlablePages: 1,
  thresholds: { titleMaxPx: 580, titleMinPx: 200, descriptionMaxPx: 990, descriptionMinPx: 400 },
};

describe("rule registry (§17.22)", () => {
  it("has unique ids and versioned metadata", () => {
    const ids = RULES.map((rule) => rule.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const rule of RULES) {
      expect(rule.implVersion).toMatch(/^\d+\.\d+\.\d+$/);
      expect(rule.severity).toMatch(/^(info|warning|critical)$/);
      expect(rule.impact).toBeGreaterThanOrEqual(1);
      expect(rule.impact).toBeLessThanOrEqual(10);
      expect(rule.effort).toBeGreaterThanOrEqual(1);
      expect(rule.effort).toBeLessThanOrEqual(10);
      expect(rule.deps.every((dep) => dep.startsWith("helpers/"))).toBe(true);
    }
  });

  it("keeps the registry sorted by id for deterministic manifests", () => {
    expect([...RULES].map((rule) => rule.id)).toEqual([...RULES.map((rule) => rule.id)].sort());
  });

  it("evaluates every rule without throwing", () => {
    for (const rule of RULES) {
      expect(() => rule.evaluate(PAGE, CTX)).not.toThrow();
    }
  });
});

describe("page extraction", () => {
  it("extracts head/meta/schema facts", () => {
    expect(PAGE.title).toBe("Купить котёл в Москве — цены, доставка и монтаж");
    expect(PAGE.description).toBe("Котлы от производителя");
    expect(PAGE.canonical).toBe("https://example.ru/catalog/");
    expect(PAGE.lang).toBe("ru");
    expect(PAGE.schemaTypes).toContain("Product");
    expect(PAGE.metaRobots).toBe("index, follow");
    // Product без offers попадает в schemaIssues (D: валидация обязательных).
    expect(PAGE.schemaIssues).toContain("Product: нет offers");
  });

  it("validates required schema.org properties (D)", () => {
    const complete = extractPageFacts(
      `<html><head><script type="application/ld+json">{"@type":"FAQPage","mainEntity":[{"@type":"Question","name":"Как?"}]}</script></head><body></body></html>`,
      "https://example.ru/faq/",
    );
    expect(complete.schemaIssues).toHaveLength(0);
    expect(complete.schemaTypes).toContain("FAQPage");

    const multiple = extractPageFacts(
      `<html><head><script type="application/ld+json">{"@type":"Article","headline":"Заголовок"}</script></head><body><div itemscope itemtype="https://schema.org/LocalBusiness"><span itemprop="name">Кофейня</span></div></body></html>`,
      "https://example.ru/article/",
    );
    expect(multiple.schemaIssues).toContain("Article: нет datePublished, author");
    // microdata itemtype тоже попадает в типы
    expect(multiple.schemaTypes).toContain("LocalBusiness");
  });

  it("extracts headings and images", () => {
    expect(PAGE.h1).toHaveLength(2);
    expect(PAGE.images).toHaveLength(2);
    expect(PAGE.images.filter((image) => !image.alt || !image.alt.trim())).toHaveLength(1);
  });

  it("marks invalid JSON-LD without throwing", () => {
    const broken = extractPageFacts(
      `<html><head><script type="application/ld+json">{oops}</script></head><body></body></html>`,
      "https://example.ru/",
    );
    expect(broken.schemaTypes).toContain("__invalid_jsonld__");
  });

  it("computes approximate pixel width monotonically", () => {
    expect(approximatePixelWidth("abc")).toBeLessThan(approximatePixelWidth("abcdef"));
    expect(approximatePixelWidth("")).toBe(0);
  });
});

describe("rule behaviour", () => {
  it("flags missing title and H1", () => {
    const bare = extractPageFacts("<html><body></body></html>", "https://example.ru/");
    expect(RULES_BY_ID.get("title_missing")!.evaluate(bare, CTX)).toHaveLength(1);
    expect(RULES_BY_ID.get("h1_missing")!.evaluate(bare, CTX)).toHaveLength(1);
  });

  it("flags multiple H1", () => {
    expect(RULES_BY_ID.get("h1_multiple")!.evaluate(PAGE, CTX)).toHaveLength(1);
  });

  it("flags noindex", () => {
    const noindex = { ...PAGE, metaRobots: "noindex, nofollow" };
    expect(RULES_BY_ID.get("noindex_present")!.evaluate(noindex, CTX)).toHaveLength(1);
  });

  it("matches only standalone noindex directives", () => {
    const rule = RULES_BY_ID.get("noindex_present")!;
    for (const metaRobots of ["x-noindex-test", "noindexing", "follow,notnoindex", "max-snippet:noindex"]) {
      expect(rule.evaluate({ ...PAGE, metaRobots }, CTX)).toHaveLength(0);
    }
    for (const metaRobots of ["noindex", "follow,NoIndex", "follow\tNOINDEX nofollow", "noindex,noindex"]) {
      expect(rule.evaluate({ ...PAGE, metaRobots }, CTX)).toHaveLength(1);
    }
  });

  it("flags HTTP status errors", () => {
    const failed = { ...PAGE, status: 500 };
    expect(RULES_BY_ID.get("http_status_error")!.evaluate(failed, CTX)).toHaveLength(1);
  });

  it("does not flag a healthy page for critical TDH rules", () => {
    expect(RULES_BY_ID.get("title_length")!.evaluate(PAGE, CTX)).toHaveLength(0);
    expect(RULES_BY_ID.get("description_missing")!.evaluate(PAGE, CTX)).toHaveLength(0);
    expect(RULES_BY_ID.get("canonical_missing")!.evaluate(PAGE, CTX)).toHaveLength(0);
  });
});
