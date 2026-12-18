import { describe, expect, it } from "vitest";
import type { ContentArticle } from "./contracts";
import { GEO_CITABILITY_VERSION, scoreGeoCitability } from "./geo-citability";

function paragraph(words: number): string {
  return Array.from({ length: words }, (_, index) => `слово${index}`).join(" ");
}

function article(overrides: Partial<ContentArticle> = {}): ContentArticle {
  return {
    title: "Как выбрать котёл",
    slug: "kak-vybrat-kotel",
    metaTitle: "Как выбрать газовый котёл для дома: гайд 2025",
    metaDescription:
      "Разбираем виды газовых котлов, мощность, энергоэффективность и реальные цены. Поможем выбрать котёл под площадь дома и бюджет.",
    intro: paragraph(60),
    sections: Array.from({ length: 5 }, (_, index) => ({
      heading: `Раздел ${index + 1}`,
      level: 2 as const,
      paragraphs: [paragraph(200)],
      bullets: index < 2 ? ["пункт один", "пункт два", "пункт три"] : [],
    })),
    faq: [
      { question: "Сколько стоит котёл?", answer: "Зависит от модели." },
      { question: "Какой мощности нужен?", answer: "По формуле." },
      { question: "Газ или электричество?", answer: "Зависит от сети." },
    ],
    keyPhrases: ["газовый котёл"],
    cta: null,
    notes: [],
    citations: [
      { claim: "КПД до 109%", sourceIds: ["s1"] },
      { claim: "Срок службы 15 лет", sourceIds: ["s1", "s2"] },
      { claim: "Монтаж за 3 дня", sourceIds: ["s2"] },
    ],
    ...overrides,
  };
}

describe("scoreGeoCitability", () => {
  it("даёт высокий балл хорошо структурированной статье", () => {
    const result = scoreGeoCitability(article(), { lastmod: "2025-01-15" });
    expect(result.score).toBeGreaterThanOrEqual(85);
    expect(result.hints).toHaveLength(0);
    expect(result.evaluatorVersion).toBe(GEO_CITABILITY_VERSION);
  });

  it("штрафует за короткий intro и отсутствие FAQ", () => {
    const weak = article({
      intro: "Коротко.",
      faq: [],
      sections: [
        { heading: "Один", level: 2, paragraphs: [paragraph(100)], bullets: [] },
        { heading: "Два", level: 2, paragraphs: [paragraph(100)], bullets: [] },
        { heading: "Три", level: 2, paragraphs: [paragraph(100)], bullets: [] },
      ],
      citations: [],
    });
    const result = scoreGeoCitability(weak, {});
    expect(result.score).toBeLessThan(60);
    expect(result.breakdown.intro_answer?.points).toBe(0);
    expect(result.breakdown.citable_blocks?.points).toBeLessThan(20);
    expect(result.hints.length).toBeGreaterThan(0);
  });

  it("учитывает lastmod и мета-длины", () => {
    const withMeta = scoreGeoCitability(article(), { lastmod: "2025-06-01" });
    const without = scoreGeoCitability(article(), {});
    expect(withMeta.breakdown.freshness?.points).toBe(10);
    expect(without.breakdown.freshness?.points).toBe(0);
    expect(withMeta.breakdown.meta?.points).toBe(10);
  });

  it("штрафует за слишком короткую и слишком длинную статью", () => {
    const tiny = article({
      intro: paragraph(40),
      sections: [
        { heading: "А", level: 2, paragraphs: [paragraph(50)], bullets: [] },
        { heading: "Б", level: 2, paragraphs: [paragraph(50)], bullets: [] },
        { heading: "В", level: 2, paragraphs: [paragraph(50)], bullets: [] },
      ],
      faq: [],
    });
    const result = scoreGeoCitability(tiny, { lastmod: "2025-01-01" });
    expect(result.breakdown.length?.points).toBe(0);
    expect(result.hints.some((hint) => hint.includes("короткая"))).toBe(true);
  });
});
