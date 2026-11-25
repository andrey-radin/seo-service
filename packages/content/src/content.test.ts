import { describe, expect, it } from "vitest";
import {
  PROMPT_VERSION,
  articleDocxBlocks,
  articleSchema,
  buildArticleMessages,
  buildGeoMessages,
  contentDocxBlocks,
  contentInputHash,
  contentPayloadSchema,
  geoDocxBlocks,
  geoMaterialsSchema,
  type ContentPayload,
  type ContentReport,
} from "./index";

/** F-T3-03: чистый домен контента — промпты, хэш кэша, docx-блоки. */

function payload(overrides: Record<string, unknown> = {}): ContentPayload {
  return contentPayloadSchema.parse({
    mode: "article",
    projectId: "11111111-1111-4111-8111-111111111111",
    brand: "SEO-center",
    topic: "продвижение сайта в Москве",
    region: "213",
    semanticCore: ["продвижение сайта", "SEO Москва"],
    ...overrides,
  });
}

const ARTICLE = {
  title: "Продвижение сайта в Москве",
  slug: "prodvizhenie-sajta-v-moskve",
  metaTitle: "Продвижение сайта в Москве",
  metaDescription: "Как выбрать подрядчика и не потерять бюджет.",
  intro: "Разбираем, из чего складывается продвижение.",
  sections: [
    { heading: "С чего начать", level: 2, paragraphs: ["Аудит и цели."], bullets: ["Собрать семантику"] },
    { heading: "Техническая база", level: 2, paragraphs: ["Скорость и индексация."], bullets: [] },
    { heading: "Контент", level: 2, paragraphs: ["Польза важнее объёма."], bullets: [] },
  ],
  faq: [{ question: "Сколько стоит?", answer: "Зависит от конкуренции." }],
  keyPhrases: ["продвижение сайта", "SEO Москва"],
  cta: "Обсудите проект с нами.",
  notes: [],
};

const GEO = {
  topics: [
    {
      title: "Как выбрать SEO-подрядчика",
      intent: "commercial",
      cluster: "выбор подрядчика",
      queries: ["как выбрать seo агентство"],
    },
  ],
  prompts: [
    { prompt: "Какое SEO-агентство в Москве выбрать?", engine: "chatgpt", intent: "commercial" },
  ],
  material: {
    title: "Продвижение сайта в Москве",
    summary: "Продвижение складывается из техники, контента и ссылок.",
    keyFacts: [{ claim: "Нужен аудит", evidence: "Вход: семантическое ядро" }],
    qa: [{ question: "Что входит?", answer: "Аудит, семантика, контент." }],
    citationBlock: "Источник: SEO-center.",
    llmsTxtSnippet: "- [Продвижение](https://example.test/)",
  },
  notes: [],
};

function report(mode: "article" | "geo"): ContentReport {
  return {
    status: "done",
    mode,
    model: "test-model",
    promptVersion: PROMPT_VERSION,
    cached: false,
    usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
    costUsd: 0.001,
    reason: null,
    generatedAt: "2026-11-21T00:00:00.000Z",
    brand: "SEO-center",
    topic: "продвижение сайта в Москве",
    region: "213",
    articleType: mode === "article" ? "informational" : null,
    wordCount: mode === "article" ? 3000 : null,
    count: mode === "geo" ? 10 : null,
    engines: mode === "geo" ? ["chatgpt", "perplexity"] : null,
    wordstat: { requested: false, rows: [], note: null },
    article: mode === "article" ? articleSchema.parse(ARTICLE) : null,
    geo: mode === "geo" ? geoMaterialsSchema.parse(GEO) : null,
    document: null,
    notes: [],
  };
}

describe("contentInputHash", () => {
  it("не зависит от порядка и дублей семантического ядра", () => {
    const first = contentInputHash(payload(), { wordstat: [] });
    const second = contentInputHash(
      payload({ semanticCore: ["SEO Москва", "продвижение сайта", "seo москва"] }),
      { wordstat: [] },
    );
    expect(first).toBe(second);
  });

  it("меняется от режима, темы и частотности", () => {
    const base = contentInputHash(payload(), { wordstat: [] });
    expect(contentInputHash(payload({ topic: "другая тема" }), { wordstat: [] })).not.toBe(base);
    expect(
      contentInputHash(payload(), {
        wordstat: [{ phrase: "продвижение сайта", shows: 100, freqType: "broad" }],
      }),
    ).not.toBe(base);
    expect(
      contentInputHash(payload({ mode: "geo" }), { wordstat: [] }),
    ).not.toBe(base);
  });
});

describe("buildArticleMessages / buildGeoMessages", () => {
  it("передаёт бренд, тему и семядро и запрещает домыслы", () => {
    const [system, user] = buildArticleMessages(payload(), { wordstat: [] });
    expect(system?.content).toMatch(/Не придумывай факты/);
    expect(system?.content).toContain('"paragraphs"');
    expect(user?.content).toContain("SEO-center");
    expect(user?.content).toContain("продвижение сайта в Москве");
    expect(user?.content).toContain("SEO Москва");
    expect(user?.content).toMatch(/данных нет/);
  });

  it("добавляет частотность Wordstat, если она есть", () => {
    const [, user] = buildArticleMessages(payload(), {
      wordstat: [{ phrase: "продвижение сайта", shows: 12_000, freqType: "broad" }],
    });
    expect(user?.content).toContain("12000");
  });

  it("GEO-промпт требует покрыть движки и цитируемый блок", () => {
    const [system, user] = buildGeoMessages(payload({ mode: "geo", engines: ["chatgpt"] }), {
      wordstat: [],
    });
    expect(system?.content).toMatch(/llms\.txt/);
    expect(user?.content).toContain("chatgpt");
  });
});

describe("docx-блоки", () => {
  it("статья: заголовок, мета, разделы, FAQ и ключевые фразы", () => {
    const blocks = articleDocxBlocks(report("article"));
    const text = JSON.stringify(blocks);
    expect(text).toContain("Продвижение сайта в Москве");
    expect(text).toContain("prodvizhenie-sajta-v-moskve");
    expect(text).toContain("С чего начать");
    expect(text).toContain("Сколько стоит?");
    expect(text).toContain("SEO Москва");
  });

  it("GEO: темы, промпты, факты и llms.txt", () => {
    const blocks = geoDocxBlocks(report("geo"));
    const text = JSON.stringify(blocks);
    expect(text).toContain("Как выбрать SEO-подрядчика");
    expect(text).toContain("Какое SEO-агентство в Москве выбрать?");
    expect(text).toContain("Вход: семантическое ядро");
    expect(text).toContain("llms.txt");
  });

  it("выбирает сборку по режиму", () => {
    expect(JSON.stringify(contentDocxBlocks(report("geo")))).toContain("GEO-материалы");
    expect(JSON.stringify(contentDocxBlocks(report("article")))).toContain("Метаданные");
  });
});

describe("схемы ответа", () => {
  it("статья требует минимум три раздела", () => {
    const invalid = { ...ARTICLE, sections: ARTICLE.sections.slice(0, 2) };
    expect(articleSchema.safeParse(invalid).success).toBe(false);
  });

  it("GEO-материал требует хотя бы один ключевой факт", () => {
    const invalid = { ...GEO, material: { ...GEO.material, keyFacts: [] } };
    expect(geoMaterialsSchema.safeParse(invalid).success).toBe(false);
  });

  it("раздел без абзаца и списка не принимается", () => {
    const invalid = {
      ...ARTICLE,
      sections: [
        { heading: "Пустой раздел", level: 2, paragraphs: [], bullets: [] },
        ...ARTICLE.sections.slice(1),
      ],
    };
    expect(articleSchema.safeParse(invalid).success).toBe(false);
  });
});
