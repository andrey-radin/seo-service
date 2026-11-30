import { describe, expect, it } from "vitest";
import { contentArticleSchema, type ContentArticle, type ContentSource } from "./contracts";
import { evaluateContentGates, hasBlockingGateFailure, verifyArticleClaims, type ContentGateContext } from "./gates";

function source(overrides: Partial<ContentSource> = {}): ContentSource {
  return {
    id: "source-1",
    url: "https://example.test/research",
    title: "Исследование рынка",
    excerpt: "В исследовании указано, что рост составил 12%.",
    publishedAt: new Date().toISOString().slice(0, 10),
    checkedAt: new Date().toISOString(),
    ...overrides,
  };
}

function article(overrides: Partial<ContentArticle> = {}): ContentArticle {
  return contentArticleSchema.parse({
    title: "SEO в 2026 году",
    slug: "seo-v-2026",
    metaTitle: "SEO в 2026 году",
    metaDescription: "Разбираем SEO без выдуманных данных.",
    intro: "Объясняем тему на проверенных источниках.",
    sections: [
      { heading: "Динамика", level: 2, paragraphs: ["Рост составил 12%."], bullets: [] },
      { heading: "Практика", level: 2, paragraphs: ["Начните с аудита сайта."], bullets: [] },
      { heading: "Выводы", level: 2, paragraphs: ["Измеряйте результат."], bullets: [] },
    ],
    faq: [{ question: "С чего начать?", answer: "С аудита сайта." }],
    keyPhrases: ["SEO"],
    cta: "Обсудите проект.",
    notes: [],
    citations: [{ claim: "Рост составил 12%.", sourceIds: ["source-1"] }],
    ...overrides,
  });
}

function context(overrides: Partial<ContentGateContext> = {}): ContentGateContext {
  return {
    article: article(),
    sources: [source()],
    verifiedSourceIds: ["source-1"],
    targetWordCount: 1_000,
    ownershipConflicts: [],
    urlConflicts: [],
    duplicateMatches: [],
    assets: [],
    releaseReady: false,
    ...overrides,
  };
}

describe("content evidence gates", () => {
  it("пропускает числовой claim с точной цитатой на проверенный свежий source", () => {
    const result = verifyArticleClaims(article(), [source()], ["source-1"]);
    expect(result.claims).toContain("Рост составил 12%.");
    expect(result.unsupported).toEqual([]);
    expect(result.unknownSources).toEqual([]);
    expect(result.staleSources).toEqual([]);
    expect(hasBlockingGateFailure(evaluateContentGates(context()))).toBe(false);
  });

  it("блокирует числовой claim без цитаты", () => {
    const result = verifyArticleClaims(article({ citations: [] }), [source()], ["source-1"]);
    expect(result.unsupported).toContain("Рост составил 12%.");
    const gates = evaluateContentGates(context({ article: article({ citations: [] }) }));
    expect(gates.find((gate) => gate.gateId === "facts_evidence")?.status).toBe("fail");
    expect(hasBlockingGateFailure(gates)).toBe(true);
  });

  it("не принимает verified source, excerpt которого не подтверждает claim", () => {
    const contradictory = source({ excerpt: "В отчёте указан рост 7%, а не 12%." });
    const result = verifyArticleClaims(article(), [contradictory], ["source-1"]);
    expect(result.unknownSources).toEqual([]);
    expect(result.unsupported).toContain("Рост составил 12%.");
  });

  it("блокирует неизвестный и непроверенный source", () => {
    const unknown = verifyArticleClaims(
      article({ citations: [{ claim: "Рост составил 12%.", sourceIds: ["missing"] }] }),
      [source()],
      ["source-1"],
    );
    expect(unknown.unknownSources).toContain("missing");
    expect(unknown.unsupported).toContain("Рост составил 12%.");

    const unverified = verifyArticleClaims(article(), [source()], []);
    expect(unverified.unknownSources).toContain("source-1");
    expect(unverified.unsupported).toContain("Рост составил 12%.");
  });

  it("блокирует источник старше 365 дней", () => {
    const staleDate = new Date(Date.now() - 400 * 86_400_000).toISOString().slice(0, 10);
    const result = verifyArticleClaims(article(), [source({ publishedAt: staleDate })], ["source-1"]);
    expect(result.staleSources).toEqual(["source-1"]);
    expect(hasBlockingGateFailure(evaluateContentGates(context({ sources: [source({ publishedAt: staleDate })] })))).toBe(true);
  });

  it("warning и skip не блокируют релиз", () => {
    const gates = evaluateContentGates(context({
      article: article({ faq: [], cta: null }),
      releaseReady: false,
    }));
    expect(gates.find((gate) => gate.gateId === "geo_aeo")?.status).toBe("warn");
    expect(gates.find((gate) => gate.gateId === "release_preflight")?.status).toBe("skip");
    expect(hasBlockingGateFailure(gates)).toBe(false);
  });

  it("блокирует опасный HTML и найденный duplicate", () => {
    const dangerous = evaluateContentGates(context({
      article: article({ citations: [], sections: [
        { heading: "HTML", level: 2, paragraphs: ['<script>alert(1)</script>'], bullets: [] },
        { heading: "Текст", level: 2, paragraphs: ["Полезный текст."], bullets: [] },
        { heading: "Ещё", level: 2, paragraphs: ["Другой текст."], bullets: [] },
      ] }),
    }));
    expect(dangerous.find((gate) => gate.gateId === "body_hygiene")?.status).toBe("fail");

    const duplicate = evaluateContentGates(context({ duplicateMatches: [{
      candidateId: "old",
      url: "/old",
      titleSimilarity: 1,
      containment: 0.7,
      jaccard: 0.9,
      reasons: ["main_5gram_containment>=0.45"],
    }] }));
    expect(duplicate.find((gate) => gate.gateId === "duplicates")?.status).toBe("fail");
    expect(hasBlockingGateFailure(duplicate)).toBe(true);
  });

  it("блокирует релиз при подтверждённом конфликте каннибализации", () => {
    const gates = evaluateContentGates(context({
      cannibalizationConflicts: [{
        keywordId: "kw-1", phrase: "SEO", kind: "multi_target", severity: "critical",
        urls: ["/new", "/old"], dates: [], engine: null, region: null, device: null,
        detail: "на запрос назначено два target",
      }],
    }));
    expect(gates.find((gate) => gate.gateId === "duplicates")).toMatchObject({
      status: "fail",
      blocking: true,
      details: { cannibalizationConflicts: [expect.objectContaining({ kind: "multi_target" })] },
    });
  });

  it("передаёт reviewer план внутренних ссылок с донорами и анкорами", () => {
    const gates = evaluateContentGates(context({
      internalLinkPlan: {
        pageCount: 10,
        internalLinkCount: 20,
        recommendations: [{ from: "https://example.test/hub", to: "/new", anchor: "SEO", reason: "conflict_target", fromEquity: 0.2, toEquity: 0.01 }],
      },
    }));
    expect(gates.find((gate) => gate.gateId === "internal_links")?.details.internalLinkPlan)
      .toMatchObject({ recommendations: [expect.objectContaining({ anchor: "SEO" })] });
  });

  it("ownership и URL conflicts всегда блокирующие", () => {
    const gates = evaluateContentGates(context({ ownershipConflicts: ["other-item"], urlConflicts: ["/slug"] }));
    expect(gates.find((gate) => gate.gateId === "ownership")?.status).toBe("fail");
    expect(gates.find((gate) => gate.gateId === "url_uniqueness")?.status).toBe("fail");
    expect(hasBlockingGateFailure(gates)).toBe(true);
  });

  it("passes expertise gate only with author, role, lastmod and normative evidence", () => {
    const gates = evaluateContentGates(context({
      author: { name: "Анна Эксперт", role: "SEO-редактор" },
      lastmod: "2026-11-28",
      normativeSourceIds: ["source-1"],
    }));

    expect(gates.find((gate) => gate.gateId === "expertise_eeat")).toMatchObject({
      status: "pass",
      blocking: false,
      details: { missing: [] },
    });
  });

  it("warns about missing expertise signals without blocking publication", () => {
    const gates = evaluateContentGates(context());

    expect(gates.find((gate) => gate.gateId === "expertise_eeat")).toMatchObject({
      status: "warn",
      blocking: false,
      details: { missing: expect.arrayContaining(["author_name", "author_role", "lastmod", "normative_sources"]) },
    });
    expect(hasBlockingGateFailure(gates)).toBe(false);
  });
});
