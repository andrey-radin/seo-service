import { describe, expect, it } from "vitest";
import { topicsInputSchema, type TopicsInput } from "./input";
import { TOPICS_PROMPT_VERSION, buildTopicsMessages, topicsInputHash } from "./prompts";
import { topicsCsv, type TopicsReport } from "./report";
import { topicsOutputSchema } from "./schema";

/** PH-01 волна 2: чистый домен рубрики тем — схема, промпт, кэш-ключ, CSV. */

function payload(overrides: Record<string, unknown> = {}): TopicsInput {
  return topicsInputSchema.parse({
    projectId: "11111111-1111-4111-8111-111111111111",
    brand: "SEO-center",
    topic: "продвижение сайта",
    region: "213",
    count: 2,
    semanticCore: ["продвижение сайта", "SEO Москва", "аудит сайта"],
    ...overrides,
  });
}

const OUTPUT = {
  topics: [
    {
      title: "Как выбрать SEO-подрядчика",
      intent: "commercial",
      h2: ["Критерии выбора", "Вопросы подрядчику"],
      keywords: ["продвижение сайта", "SEO Москва"],
      whyUnique: "Нет в списке исключённых тем.",
      notes: [],
    },
  ],
  notes: [],
};

describe("topicsInputSchema", () => {
  it("ставит дефолты: count=10, пустое ядро и пустые исключения", () => {
    const parsed = topicsInputSchema.parse({
      projectId: "11111111-1111-4111-8111-111111111111",
      brand: "SEO-center",
      topic: "продвижение сайта",
    });
    expect(parsed.count).toBe(10);
    expect(parsed.semanticCore).toEqual([]);
    expect(parsed.excludedTopics).toEqual([]);
    expect(parsed.region).toBe("213");
  });

  it("ограничивает count диапазоном 1–50", () => {
    expect(topicsInputSchema.safeParse({ ...payload(), count: 0 }).success).toBe(false);
    expect(topicsInputSchema.safeParse({ ...payload(), count: 51 }).success).toBe(false);
  });
});

describe("buildTopicsMessages", () => {
  it("фиксирует правила: уникальность, ключи из ядра, без выдуманных чисел", () => {
    const [system, user] = buildTopicsMessages(payload(), { wordstat: [] });
    expect(system?.content).toMatch(/Ровно count тем/);
    expect(system?.content).toMatch(/только из семантического ядра/);
    expect(system?.content).toMatch(/не называй чисел/);
    expect(user?.content).toContain("SEO-center");
    expect(user?.content).toContain("SEO Москва");
  });

  it("передаёт исключённые и конкурентные темы в недоверенном блоке", () => {
    const [, user] = buildTopicsMessages(
      payload({ excludedTopics: ["Старая тема"], competitorTopics: ["Тема конкурента"] }),
      { wordstat: [] },
    );
    expect(user?.content).toContain("Старая тема");
    expect(user?.content).toContain("Тема конкурента");
    expect(user?.content).toMatch(/данных нет/);
  });
});

describe("topicsInputHash", () => {
  it("не зависит от порядка и дублей семядра", () => {
    const first = topicsInputHash(payload(), { wordstat: [] });
    const second = topicsInputHash(
      payload({ semanticCore: ["аудит сайта", "продвижение сайта", "SEO Москва", "seo москва"] }),
      { wordstat: [] },
    );
    expect(first).toBe(second);
  });

  it("меняется от темы, исключений и частотности", () => {
    const base = topicsInputHash(payload(), { wordstat: [] });
    expect(topicsInputHash(payload({ topic: "другая ниша" }), { wordstat: [] })).not.toBe(base);
    expect(
      topicsInputHash(payload({ excludedTopics: ["Старая тема"] }), { wordstat: [] }),
    ).not.toBe(base);
    expect(
      topicsInputHash(payload(), {
        wordstat: [{ phrase: "продвижение сайта", shows: 1200, freqType: "broad" }],
      }),
    ).not.toBe(base);
  });
});

describe("topicsOutputSchema", () => {
  it("требует H2-структуру и ключи, отклоняет пустой ответ", () => {
    expect(topicsOutputSchema.safeParse(OUTPUT).success).toBe(true);
    expect(topicsOutputSchema.safeParse({ topics: [], notes: [] }).success).toBe(false);
    expect(
      topicsOutputSchema.safeParse({
        topics: [{ title: "Тема", h2: ["один"], keywords: ["ключ"], whyUnique: "x" }],
      }).success,
    ).toBe(false);
  });
});

describe("topicsCsv", () => {
  it("подставляет частоту только там, где она есть, и не выдумывает ноль", () => {
    const report: TopicsReport = {
      status: "done",
      model: "test-model",
      promptVersion: TOPICS_PROMPT_VERSION,
      cached: false,
      usage: null,
      costUsd: null,
      reason: null,
      generatedAt: "2026-11-22T00:00:00.000Z",
      brand: "SEO-center",
      topic: "продвижение сайта",
      region: "213",
      count: 1,
      semanticCore: ["продвижение сайта"],
      wordstat: { requested: true, rows: [], note: "нет данных" },
      topics: [
        {
          title: "Как выбрать SEO-подрядчика",
          intent: "commercial",
          h2: ["Критерии выбора", "Вопросы подрядчику"],
          keywords: [
            { phrase: "продвижение сайта", shows: 1200 },
            { phrase: "SEO Москва", shows: null },
          ],
          whyUnique: "Нет в списке исключённых.",
          notes: [],
        },
      ],
      notes: ["нет данных"],
    };
    const csv = topicsCsv(report);
    expect(csv).toContain("Название статьи;Структура;Запросы из сем ядра");
    expect(csv).toContain("продвижение сайта 1200");
    expect(csv).toContain("SEO Москва");
    expect(csv).not.toContain("SEO Москва 0");
  });
});
