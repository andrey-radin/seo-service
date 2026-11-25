import { describe, expect, it } from "vitest";
import { metaTagEditInputSchema, type MetaTagEditInput } from "./input";
import { META_TAG_PROMPT_VERSION, buildMetaTagMessages, metaTagInputHash } from "./prompts";
import { metaTagEditCsv, type MetaTagEditReport } from "./report";
import { metaTagEditSchema } from "./schema";

/** PH-01 волна 2: чистый домен рубрики метатегов — схема, промпт, кэш-ключ, CSV. */

function payload(overrides: Record<string, unknown> = {}): MetaTagEditInput {
  return metaTagEditInputSchema.parse({
    projectId: "11111111-1111-4111-8111-111111111111",
    brand: "SEO-center",
    region: "213",
    pages: [
      {
        url: "https://site.test/",
        title: "Старый title",
        description: "Старое описание",
        queries: ["продвижение сайта", "SEO Москва"],
      },
    ],
    ...overrides,
  });
}

const OUTPUT = {
  rows: [
    {
      url: "https://site.test/",
      newTitle: "Продвижение сайта в Москве | SEO-center",
      newDescription: "Продвижение сайта в Москве: аудит, семантика, техника. Закажите расчёт у «SEO-center».",
      keysUsed: ["продвижение сайта"],
      notes: [],
    },
  ],
  notes: [],
};

describe("metaTagEditInputSchema", () => {
  it("принимает страницу с кластером", () => {
    const parsed = payload();
    expect(parsed.pages).toHaveLength(1);
    expect(parsed.pages[0]!.queries).toEqual(["продвижение сайта", "SEO Москва"]);
  });

  it("требует хотя бы одну страницу и непустой кластер", () => {
    expect(metaTagEditInputSchema.safeParse({ ...payload(), pages: [] }).success).toBe(false);
    expect(
      metaTagEditInputSchema.safeParse({
        ...payload(),
        pages: [{ url: "https://site.test/", queries: [] }],
      }).success,
    ).toBe(false);
  });

  it("без title/description ставит честный null", () => {
    const parsed = metaTagEditInputSchema.parse({
      projectId: "11111111-1111-4111-8111-111111111111",
      brand: "SEO-center",
      pages: [{ url: "https://site.test/", queries: ["seo"] }],
    });
    expect(parsed.pages[0]!.title).toBeNull();
    expect(parsed.pages[0]!.description).toBeNull();
  });
});

describe("buildMetaTagMessages", () => {
  it("фиксирует правила донора: разделитель, длины, точка, без домыслов", () => {
    const [system, user] = buildMetaTagMessages(payload(), { wordstat: [] });
    expect(system?.content).toMatch(/50–70/);
    expect(system?.content).toMatch(/150–170/);
    expect(system?.content).toContain("|");
    expect(system?.content).toMatch(/Не придумывай запросы/);
    expect(user?.content).toContain("SEO-center");
    expect(user?.content).toContain("https://site.test/");
  });

  it("пустой wordstat — «данных нет», есть — показывает частоту", () => {
    const [, empty] = buildMetaTagMessages(payload(), { wordstat: [] });
    expect(empty?.content).toMatch(/данных нет/);
    const [, filled] = buildMetaTagMessages(payload(), {
      wordstat: [{ phrase: "продвижение сайта", shows: 12_000, freqType: "broad" }],
    });
    expect(filled?.content).toContain("12000");
  });
});

describe("metaTagInputHash", () => {
  it("стабилен и не зависит от порядка запросов в кластере", () => {
    const first = metaTagInputHash(payload(), { wordstat: [] });
    const second = metaTagInputHash(
      payload({
        pages: [
          {
            url: "https://site.test/",
            title: "Старый title",
            description: "Старое описание",
            queries: ["SEO Москва", "продвижение сайта", "seo москва"],
          },
        ],
      }),
      { wordstat: [] },
    );
    expect(first).toBe(second);
  });

  it("меняется от страниц и частотности", () => {
    const base = metaTagInputHash(payload(), { wordstat: [] });
    expect(
      metaTagInputHash(payload({ brand: "Другой бренд" }), { wordstat: [] }),
    ).not.toBe(base);
    expect(
      metaTagInputHash(payload(), {
        wordstat: [{ phrase: "продвижение сайта", shows: 100, freqType: "broad" }],
      }),
    ).not.toBe(base);
  });
});

describe("metaTagEditSchema", () => {
  it("принимает валидный ответ и отклоняет пустой", () => {
    expect(metaTagEditSchema.safeParse(OUTPUT).success).toBe(true);
    expect(metaTagEditSchema.safeParse({ rows: [], notes: [] }).success).toBe(false);
    expect(
      metaTagEditSchema.safeParse({ rows: [{ url: "https://site.test/", newTitle: "", newDescription: "x" }] })
        .success,
    ).toBe(false);
  });
});

describe("metaTagEditCsv", () => {
  it("пишет заголовок и строку таблицы", () => {
    const report: MetaTagEditReport = {
      status: "done",
      model: "test-model",
      promptVersion: META_TAG_PROMPT_VERSION,
      cached: false,
      usage: null,
      costUsd: null,
      reason: null,
      generatedAt: "2026-11-22T00:00:00.000Z",
      brand: "SEO-center",
      region: "213",
      pageCount: 1,
      wordstat: { requested: false, rows: [], note: null },
      rows: [
        {
          url: "https://site.test/",
          oldTitle: "Старый title",
          oldDescription: "Старое описание",
          newTitle: "Новый title",
          newDescription: "Новое описание.",
          changed: true,
          keysUsed: ["продвижение сайта"],
          notes: [],
        },
      ],
      notes: [],
    };
    const csv = metaTagEditCsv(report);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("url;current_title");
    expect(csv).toContain("https://site.test/");
    expect(csv).toContain("Новый title");
  });
});
